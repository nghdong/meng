import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BRING_MS, STEP_MS, type SignIn, pace } from '../src/pages/sign-in-state.ts';

const opening: SignIn = { kind: 'opening', since: 0, brought: 12 };
const google: SignIn = { kind: 'google', since: 0, brought: 12 };
const done: SignIn = { kind: 'done', email: 'linh@example.test', brought: 12 };

/** Plays `real` through `pace` from the moment the card shows `first`, and returns each kind the card shows with when it starts. */
const play = (first: SignIn, real: SignIn): [string, number][] => {
  const seen: [string, number][] = [[first.kind, 0]];
  let shown = first, since = 0;
  while (shown !== real) {
    const { next, wait } = pace(shown, since, real, since);
    since += wait;
    if (next.kind !== shown.kind) seen.push([next.kind, since]);
    shown = next;
  }
  return seen;
};

test('a sign-in that ends at once still shows every step, each long enough to read, before the greeting', () => {
  assert.deepEqual(play(opening, done), [['opening', 0], ['google', STEP_MS], ['connecting', 2 * STEP_MS], ['done', 2 * STEP_MS + BRING_MS]]);
});

test('a step that already lasted long enough moves on at once, and the step that brings words up keeps its count', () => {
  const late = pace(google, 0, done, 30_000);
  assert.equal(late.wait, 0);
  assert.deepEqual(late.next, { kind: 'connecting', since: 30_000, brought: 12 });
  assert.deepEqual(pace({ kind: 'connecting', since: 0, brought: 12 }, 0, done, 500), { next: done, wait: BRING_MS - 500 });
});

test('an error, a cancel, a fresh start or a change inside the same step shows at once', () => {
  const failed: SignIn = { kind: 'failed', code: 'sign_in_cancelled', extensionId: null };
  assert.deepEqual(pace(opening, 0, failed, 10), { next: failed, wait: 0 });
  assert.deepEqual(pace(google, 0, { kind: 'refused', email: null }, 10).wait, 0);
  assert.deepEqual(pace(done, 0, opening, 10), { next: opening, wait: 0 });
  assert.deepEqual(pace(opening, 0, { kind: 'idle' }, 10).wait, 0);
  const counted: SignIn = { ...opening, brought: 30 };
  assert.deepEqual(pace(opening, 0, counted, 10), { next: counted, wait: 0 });
});
