import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { runLookup } from '@meng/core';
import type { Capture, DraftResult, LookupEvent, Session } from '@meng/domain';
import { SAY_URL } from '@meng/domain';
import type { ExplainEvent } from '@meng/prompt';
import { BUSY, deposit, heldServer } from './held-kit.ts';
import type { Server } from './harness.ts';
import { QUOTA, USAGE, WORD_RAW, answered, call, capture, contentOf, entry, guest, lifetime, openServer, personal, used, vaultFor } from './harness.ts';

const SAID = 'Cách nói: honest\nPhiên âm: /ˈɒnɪst/\nNghĩa: thật thà\nKhi dùng: x\nCách nói: truthful\nNghĩa: nói thật\nLưu ý: y';
const typed = (text: string, shape: keyof typeof SAY_URL = 'phrase'): Capture =>
  ({ ...capture(text, '', { kind: 'web', url: SAY_URL[shape], title: 'Tra nhanh' }), anchor: null });
const lookups = (server: Server, session: Session) => contentOf(server, session).entities.filter((entity) => entity.type === 'lookup');
const words = (server: Server, session: Session) => contentOf(server, session).entities.filter((entity) => entity.type === 'word');

async function run(server: Server, session: Session, source: Capture, script: (signal: AbortSignal) => AsyncIterable<ExplainEvent>, signal = new AbortController().signal): Promise<LookupEvent[]> {
  server.deps.explain = (request) => { server.aiCalls++; return script(request.signal); };
  const events: LookupEvent[] = [];
  for await (const event of runLookup(server.deps, session, source, { force: false, save: false, signal })) events.push(event);
  return events;
}
async function* answer(): AsyncIterable<ExplainEvent> {
  yield { type: 'end', raw: WORD_RAW, contract: 'word@1', usage: USAGE, stop: 'complete' };
}
const outcomeOf = (events: LookupEvent[]) => {
  const done = events.at(-1);
  assert.ok(done?.type === 'done', JSON.stringify(done));
  return done.outcome;
};

describe('Test 57: how to say it in English', () => {
  test('a question is kept as a passage with its ways to say it, and brings no word', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const source = typed('thật thà');
    call(server, alice, source, answered(SAID, 'passage@2'));
    assert.deepEqual(words(server, alice), []);
    const [kept] = lookups(server, alice);
    assert.ok(kept?.type === 'lookup' && kept.value.mode === 'passage' && kept.value.answer?.kind === 'passage', JSON.stringify(kept));
    assert.equal(kept.value.answer.translation, 'honest');
    assert.equal(kept.value.answer.contract, 'passage@2');
    assert.equal(entry(server, source.id)?.contract, 'passage@2');
  });

  test('a few words weigh what a word weighs, a sentence what a passage weighs, and a long text on the page of a phrase is a sentence', () => {
    const server = openServer({ quota: { ...QUOTA, guestLifetime: 50, anonymousPoolPerDay: 50, projectPerMonth: 50 } });
    for (const [source, units, contract] of [
      [typed('thật thà'), QUOTA.weights.word, 'passage@2'],
      [typed('mình xin nghỉ', 'sentence'), QUOTA.weights.passage, 'passage@3'],
      [typed('thật '.repeat(100)), QUOTA.weights.passage, 'passage@3'],
    ] as const) {
      const visitor = guest(source.id);
      call(server, visitor, source, answered('Bản tiếng Anh: x', 'passage@3'));
      assert.equal(entry(server, source.id)?.units, units);
      assert.equal(entry(server, source.id)?.contract, contract);
    }
  });

  test('the same question again costs nothing, and the other reading of it is asked anew', () => {
    const server = openServer({ quota: { ...QUOTA, personalPerDay: 50, projectPerMonth: 50 } });
    const alice = server.signUp('alice');
    call(server, alice, typed('thật thà'), answered(SAID, 'passage@2'));
    assert.equal(call(server, alice, typed('Thật thà')).gate.kind, 'settled');
    assert.equal(call(server, alice, typed('thật thà', 'sentence'), answered('Bản tiếng Anh: Honest', 'passage@3')).gate.kind, 'reserved');
    assert.equal(lookups(server, alice).length, 2);
  });

  test('a question that got no answer, pushed from a device, is a passage and brings no word', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    vaultFor(server, alice).commitDrafts([{ capture: typed('thật thà'), result: { kind: 'none', aiError: 'offline' } }]);
    assert.deepEqual(words(server, alice), []);
    assert.equal(lookups(server, alice).length, 1);
  });
});

describe('Test 57: a lookup that is only shown', () => {
  test('it answers a signed-in user, takes its units and leaves the vault as it was', async () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const before = contentOf(server, alice);
    const source = capture();
    const outcome = outcomeOf(await run(server, alice, source, answer));
    assert.ok(outcome.kind === 'answered' && outcome.entities === null, JSON.stringify(outcome));
    assert.deepEqual(contentOf(server, alice), before);
    assert.equal(entry(server, source.id)?.outcome, 'completed');
    assert.equal(used(server, personal(alice)), QUOTA.weights.word);
  });

  test('a full vault does not stop it, and one nobody pays for leaves no lookup behind', async () => {
    const server = openServer({ quota: { ...QUOTA, personalPerDay: 1 }, vaultBytes: 0 });
    const alice = server.signUp('alice');
    assert.equal(outcomeOf(await run(server, alice, capture(), answer)).kind, 'answered');
    const outcome = outcomeOf(await run(server, alice, capture('dog'), answer));
    assert.ok(outcome.kind === 'unanswered' && outcome.error.code === 'quota_exhausted' && outcome.entities === null, JSON.stringify(outcome));
    assert.deepEqual(contentOf(server, alice).entities, []);
  });

  test('its id runs once, and a caller who leaves cancels the call, as a guest does', async () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const source = capture();
    await run(server, alice, source, answer);
    await assert.rejects(run(server, alice, source, answer), { code: 'already_processed' });
    const gone = new AbortController();
    gone.abort();
    let aborted = false;
    await run(server, alice, capture('dog'), async function* (signal) {
      aborted = signal.aborted;
      yield { type: 'failed', code: 'provider_unavailable', sent: true };
    }, gone.signal);
    assert.equal(aborted, true);
  });

  test('when the held key fails and the caller has left, nobody else pays, unless the vault keeps the answer', async () => {
    for (const save of [false, true]) {
      const server = heldServer();
      const alice = server.signUp('alice');
      deposit(server, alice);
      const gone = new AbortController();
      server.says = BUSY;
      server.during = () => gone.abort();
      const source = capture();
      const lookup = (async () => { for await (const _ of runLookup(server.deps, alice, source, { force: false, save, signal: gone.signal })); })();
      await (save ? lookup : assert.rejects(lookup, { code: 'provider_unavailable' }));
      assert.deepEqual(server.asked, save ? ['held Lm4q', 'pool'] : ['held Lm4q']);
      assert.equal(used(server, personal(alice)), save ? QUOTA.weights.word : 0);
    }
  });

  test('a deleted account gets nothing', async () => {
    const server = openServer();
    const alice = server.signUp('alice');
    server.store.write((tx) => { if (alice.principal.kind === 'user') tx.accounts.deleteUser(alice.principal.user); });
    await assert.rejects(run(server, alice, capture(), answer), { code: 'unauthenticated' });
    assert.equal(server.aiCalls, 0);
  });

  test('keeping the word later saves it under the same id, with the receipt of the ledger', async () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const source = capture();
    const outcome = outcomeOf(await run(server, alice, source, answer));
    assert.ok(outcome.kind === 'answered');
    const pushed = vaultFor(server, alice).commitDrafts([{ capture: source, result: outcome.explained satisfies DraftResult }]);
    assert.deepEqual(pushed.verdicts, [{ id: source.id, status: 'saved' }]);
    const [kept] = lookups(server, alice);
    assert.ok(kept?.type === 'lookup' && kept.value.receipt?.payer === 'personal_quota', JSON.stringify(kept));
    assert.equal(words(server, alice).length, 1);
    assert.equal(used(server, personal(alice)), QUOTA.weights.word);
  });

  test('a guest is answered the same with or without the field', async () => {
    const server = openServer();
    const visitor = guest('g1');
    const outcome = outcomeOf(await run(server, visitor, capture(), answer));
    assert.ok(outcome.kind === 'answered' && outcome.entities === null);
    assert.equal(used(server, lifetime(visitor)), 1);
  });
});
