import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ExplainPort } from '@meng/core';
import { runLookup } from '@meng/core';
import type { Capture, LookupEvent, MengError, Session } from '@meng/domain';
import type { ExplainEvent } from '@meng/prompt';
import type { Server } from './harness.ts';
import { USAGE, WORD_RAW, capture, change, contentOf, entry, guest, lifetime, openServer, personal, used, userOf, vaultFor } from './harness.ts';

function provider(server: Server, script: (signal: AbortSignal) => AsyncIterable<ExplainEvent>): { signals: AbortSignal[] } {
  const seen = { signals: [] as AbortSignal[] };
  const port: ExplainPort = ({ signal }) => {
    server.aiCalls++;
    seen.signals.push(signal);
    return script(signal);
  };
  server.deps.explain = port;
  return seen;
}
async function* answer(): AsyncIterable<ExplainEvent> {
  yield { type: 'section', key: 'meaning', label: 'Nghĩa', append: 'chạy' };
  yield { type: 'end', raw: WORD_RAW, contract: 'word@1', usage: USAGE, stop: 'complete' };
}
function untilAborted(signal: AbortSignal): AsyncIterable<ExplainEvent> {
  return (async function* () {
    yield { type: 'section', key: 'meaning', label: 'Nghĩa', append: 'ch' } as const;
    if (!signal.aborted) await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    yield { type: 'failed', code: 'provider_unavailable', sent: true } as const;
  })();
}
async function drain(server: Server, session: Session, source: Capture, signal = new AbortController().signal): Promise<LookupEvent[]> {
  const events: LookupEvent[] = [];
  for await (const event of runLookup(server.deps, session, source, { force: false, signal })) events.push(event);
  return events;
}
async function refusal(events: Promise<unknown>): Promise<MengError> {
  try {
    await events;
  } catch (error) {
    return error as MengError;
  }
  assert.fail('runLookup did not throw');
}

describe('runLookup: gate, stream, close', () => {
  test('a guest gets sections then one done with the explained answer, and nothing is stored', async () => {
    const server = openServer();
    provider(server, answer);
    const visitor = guest('g1');
    const source = capture();
    const events = await drain(server, visitor, source);
    assert.deepEqual(events.map((event) => event.type), ['section', 'done']);
    const done = events.at(-1);
    assert.ok(done?.type === 'done' && done.outcome.kind === 'answered' && done.outcome.entities === null, JSON.stringify(done));
    assert.equal(done.outcome.explained.raw, WORD_RAW);
    assert.equal(entry(server, source.id)?.outcome, 'completed');
    assert.equal(used(server, lifetime(visitor)), 1);
  });

  test('a user gets the saved lookup in done', async () => {
    const server = openServer();
    provider(server, answer);
    const alice = server.signUp('alice');
    const source = capture();
    const done = (await drain(server, alice, source)).at(-1);
    assert.ok(done?.type === 'done' && done.outcome.kind === 'answered', JSON.stringify(done));
    assert.deepEqual(done.outcome.entities?.map((entity) => entity.type), ['word', 'lookup']);
    assert.ok(contentOf(server, alice).entities.some((entity) => entity.type === 'lookup' && entity.value.id === source.id));
  });

  test('a refused gate throws before the first event: in_progress while the same id streams', async () => {
    const server = openServer();
    let release: () => void = () => {};
    provider(server, async function* () {
      await new Promise<void>((resolve) => { release = resolve; });
      yield* answer();
    });
    const alice = server.signUp('alice');
    const source = capture();
    const first = drain(server, alice, source);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal((await refusal(drain(server, alice, source))).code, 'in_progress');
    release();
    assert.equal((await first).at(-1)?.type, 'done');
    assert.equal(server.aiCalls, 1);
  });

  test('an account deleted after authenticate gets unauthenticated from the gate, not a plain error', async () => {
    const server = openServer();
    provider(server, answer);
    const alice = server.signUp('alice');
    server.store.write((tx) => tx.accounts.deleteUser(userOf(alice)));
    assert.equal((await refusal(drain(server, alice, capture()))).code, 'unauthenticated');
    assert.equal(server.aiCalls, 0);
  });

  test('a guest who leaves mid-stream cancels the provider call, and the row closes aborted with full units', async () => {
    const server = openServer();
    provider(server, untilAborted);
    const visitor = guest('g2');
    const source = capture();
    const gone = new AbortController();
    const events = runLookup(server.deps, visitor, source, { force: false, signal: gone.signal })[Symbol.asyncIterator]();
    assert.equal((await events.next()).value?.type, 'section');
    gone.abort();
    const done = (await events.next()).value as LookupEvent;
    assert.ok(done.type === 'done' && done.outcome.kind === 'unanswered', JSON.stringify(done));
    assert.deepEqual({ outcome: entry(server, source.id)?.outcome, units: entry(server, source.id)?.units }, { outcome: 'aborted', units: 1 });
    assert.equal(used(server, lifetime(visitor)), 1);
  });

  test('a user who leaves mid-stream does not cancel the provider call: the answer is saved', async () => {
    const server = openServer();
    const seen = provider(server, answer);
    const alice = server.signUp('alice');
    const source = capture();
    const gone = new AbortController();
    gone.abort();
    const done = (await drain(server, alice, source, gone.signal)).at(-1);
    assert.ok(done?.type === 'done' && done.outcome.kind === 'answered' && done.outcome.entities !== null, JSON.stringify(done));
    assert.equal(seen.signals[0]?.aborted, false);
    assert.equal(entry(server, source.id)?.outcome, 'completed');
  });

  test('a caller that stops reading mid-stream still closes the row, aborted with full units', async () => {
    const server = openServer();
    provider(server, untilAborted);
    const alice = server.signUp('alice');
    const source = capture();
    const events = runLookup(server.deps, alice, source, { force: false, signal: new AbortController().signal })[Symbol.asyncIterator]();
    assert.equal((await events.next()).value?.type, 'section');
    await events.return?.();
    assert.deepEqual({ outcome: entry(server, source.id)?.outcome, units: entry(server, source.id)?.units }, { outcome: 'aborted', units: 1 });
    assert.equal(used(server, personal(alice)), 1);
  });

  test('a provider that never took the request releases the row and every counter', async () => {
    const server = openServer();
    provider(server, async function* () { yield { type: 'failed', code: 'provider_unavailable', sent: false } as const; });
    const visitor = guest('g3');
    const source = capture();
    const done = (await drain(server, visitor, source)).at(-1);
    assert.ok(done?.type === 'done' && done.outcome.kind === 'unanswered' && done.outcome.error.code === 'provider_unavailable', JSON.stringify(done));
    assert.equal(entry(server, source.id), null);
    assert.equal(used(server, lifetime(visitor)), 0);
  });

  for (const [what, failure] of [['refused', { code: 'key_rejected' }], ['out of credit', { code: 'provider_refused', spent: true }]] as const) {
    test(`Meng's own key ${what} is an AI that is not there, never a key or a text to change`, async () => {
      const server = openServer();
      provider(server, async function* () { yield { type: 'failed', sent: false, ...failure }; });
      const alice = server.signUp('alice');
      for (const session of [guest('g4'), alice]) {
        const source = capture();
        const done = (await drain(server, session, source)).at(-1);
        assert.ok(done?.type === 'done' && done.outcome.kind === 'unanswered', JSON.stringify(done));
        assert.equal(done.outcome.error.code, 'provider_unavailable');
        assert.equal(entry(server, source.id), null);
      }
      assert.deepEqual(contentOf(server, alice).entities.flatMap((entity) => (entity.type === 'lookup' ? [entity.value.aiError] : [])), ['provider_unavailable']);
    });
  }

  test('a text the AI refused is still the text that was refused', async () => {
    const server = openServer();
    provider(server, async function* () { yield { type: 'failed', code: 'provider_refused', sent: false } as const; });
    const done = (await drain(server, guest('g5'), capture())).at(-1);
    assert.ok(done?.type === 'done' && done.outcome.kind === 'unanswered' && done.outcome.error.code === 'provider_refused', JSON.stringify(done));
  });

  test('an erase while the stream runs: done replays the id with its tombstone and carries no answer', async () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const source = capture();
    provider(server, async function* () {
      yield { type: 'section', key: 'meaning', label: 'Nghĩa', append: 'chạy' } as const;
      vaultFor(server, alice).append([change({ kind: 'lookup.erase', lookupId: source.id })]);
      yield* answer();
    });
    const done = (await drain(server, alice, source)).at(-1);
    assert.ok(done?.type === 'done' && done.outcome.kind === 'replayed', JSON.stringify(done));
    assert.equal(done.outcome.by, source.id);
    assert.deepEqual(done.outcome.entities.map((entity) => entity.type), ['lookup.erased']);
    assert.ok(!JSON.stringify(done).includes('chạy'));
    assert.equal(entry(server, source.id)?.outcome, 'completed');
  });
});
