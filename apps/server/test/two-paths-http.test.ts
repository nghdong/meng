import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Capture, Entity, LookupDraft, LookupId, LookupOutcome, PushDraftsResult, Rev, UserId } from '@meng/domain';
import { BATCH, buildRequest, decodeEvents, readResponse } from '@meng/wire';
import type { Lane } from './kit.ts';
import { answer, capture, guestToken, openLane, signIn } from './kit.ts';

const BASE = 'https://meng.test';
const USAGE = { input: 70, output: 9, cacheRead: 3, cacheWrite: 4 };
const kinds = ['none', 'explained', 'reused'] as const;
type Kind = (typeof kinds)[number];

function draftOf(source: Capture, kind: Kind): LookupDraft {
  switch (kind) {
    case 'explained': return {
      capture: source,
      result: {
        kind: 'explained', raw: 'Nghĩa: từ máy\nTừ gốc: run', contract: 'word@1', answer: { kind: 'unparsed', contract: 'word@1', raw: 'what the device parsed' },
        receipt: { payer: 'byok', provider: 'anthropic', model: 'claude-haiku-5-5', usage: USAGE, costMicroUsd: 1 },
      },
    };
    case 'reused': return { capture: source, result: { kind: 'reused', from: source.id, answer: { kind: 'word', contract: 'word@1', meaning: 'from the device', lemma: null, sections: [] } } };
    case 'none': return { capture: source, result: { kind: 'none', aiError: null } };
  }
}

async function pushDrafts(lane: Lane, token: string, drafts: LookupDraft[]): Promise<PushDraftsResult> {
  const { body } = buildRequest('POST /v1/drafts', BASE, { drafts });
  const response = await lane.send('POST', '/v1/drafts', { token, raw: body ?? '' });
  const read = readResponse('POST /v1/drafts', response.status, await response.text());
  assert.ok(read?.ok === true, `POST /v1/drafts answered ${response.status}: ${JSON.stringify(read)}`);
  return read.value;
}

async function openLookup(lane: Lane, token: string, source: Capture): Promise<{ done: () => Promise<LookupOutcome | null> }> {
  const { body } = buildRequest('POST /v1/lookups', BASE, { capture: source, force: false });
  const response = await lane.send('POST', '/v1/lookups', { token, raw: body ?? '' });
  assert.equal(response.status, 200, `POST /v1/lookups answered ${response.status}`);
  return {
    async done() {
      assert.ok(response.body !== null);
      let outcome: LookupOutcome | null = null;
      for await (const event of decodeEvents(response.body as AsyncIterable<Uint8Array>)) if (event.type === 'done') outcome = event.outcome;
      return outcome;
    },
  };
}

function holdProvider(lane: Lane): { entered: Promise<void>; release: () => void } {
  let enter = (): void => {};
  let release = (): void => {};
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  lane.script = async function* held() {
    enter();
    await released;
    yield* answer();
  };
  return { entered, release };
}

const vaultOf = (lane: Lane, user: string): Entity[] => lane.store.read.changedSince(user as UserId, 0 as Rev, BATCH.page).entities;
const lookupIn = (entities: Entity[], id: LookupId): Entity | undefined =>
  entities.find((entity) => (entity.type === 'lookup' || entity.type === 'lookup.erased') && entity.value.id === id);
const meaningOf = (entity: Entity | undefined): string | null =>
  (entity?.type === 'lookup' && entity.value.answer?.kind === 'word' ? entity.value.answer.meaning : null);
const ledgerRow = (lane: Lane, id: LookupId) => lane.store.write((tx) => tx.ledger.entry(id));

describe('Test 8 over HTTP: one id, two paths', () => {
  for (const kind of kinds) {
    test(`draft, then lookup, a ${kind} draft: the draft is saved, the stream replays it, and the AI is never called`, { timeout: 10_000 }, async () => {
      const lane = openLane();
      const alice = await signIn(lane, 'alice');
      const source = capture();
      assert.deepEqual((await pushDrafts(lane, alice.access, [draftOf(source, kind)])).verdicts, [{ id: source.id, status: 'saved' }]);
      const outcome = await (await openLookup(lane, alice.access, source)).done();
      assert.ok(outcome?.kind === 'replayed' && outcome.by === source.id, `done: ${JSON.stringify(outcome)}`);
      assert.equal(lane.calls, 0);
      assert.equal(lookupIn(vaultOf(lane, alice.user), source.id)?.type, 'lookup');
      assert.equal(ledgerRow(lane, source.id)?.receipt.payer ?? null, kind === 'explained' ? 'byok' : null);
    });

    test(`lookup gate open, a ${kind} draft gets in_progress, the lookup closes, the draft gets saved with the AI answer`, { timeout: 10_000 }, async () => {
      const lane = openLane();
      const alice = await signIn(lane, 'alice');
      const source = capture();
      const held = holdProvider(lane);
      try {
        const lookup = await openLookup(lane, alice.access, source);
        await held.entered;
        assert.deepEqual((await pushDrafts(lane, alice.access, [draftOf(source, kind)])).verdicts, [{ id: source.id, status: 'in_progress' }]);
        assert.equal(lookupIn(vaultOf(lane, alice.user), source.id), undefined, 'in_progress writes nothing');
        held.release();
        const outcome = await lookup.done();
        assert.ok(outcome?.kind === 'answered' && outcome.entities !== null, `done: ${JSON.stringify(outcome)}`);
        const pushed = await pushDrafts(lane, alice.access, [draftOf(source, kind)]);
        assert.deepEqual(pushed.verdicts, [{ id: source.id, status: 'saved' }]);
        assert.equal(meaningOf(lookupIn(pushed.entities, source.id)), 'chạy', 'the verdict carries the AI answer');
        const stored = lookupIn(vaultOf(lane, alice.user), source.id);
        assert.equal(meaningOf(stored), 'chạy', 'the AI answer must be the record');
        assert.equal(stored?.type === 'lookup' ? stored.value.receipt?.payer : null, 'personal_quota');
        assert.equal(lane.calls, 1);
        assert.deepEqual({ outcome: ledgerRow(lane, source.id)?.outcome, payer: ledgerRow(lane, source.id)?.receipt.payer }, { outcome: 'completed', payer: 'personal_quota' });
      } finally {
        held.release();
      }
    });

    test(`lookup done, then a ${kind} draft: the draft gets saved and the AI answer stays the record`, { timeout: 10_000 }, async () => {
      const lane = openLane();
      const alice = await signIn(lane, 'alice');
      const source = capture();
      const outcome = await (await openLookup(lane, alice.access, source)).done();
      assert.equal(outcome?.kind, 'answered');
      const pushed = await pushDrafts(lane, alice.access, [draftOf(source, kind)]);
      assert.deepEqual(pushed.verdicts, [{ id: source.id, status: 'saved' }]);
      const stored = lookupIn(vaultOf(lane, alice.user), source.id);
      assert.equal(meaningOf(stored), 'chạy');
      assert.equal(stored?.type === 'lookup' ? stored.value.receipt?.payer : null, 'personal_quota');
      assert.equal(lane.calls, 1);
    });
  }
});

describe('POST /v1/drafts verdicts over HTTP', () => {
  test('an empty draft for a place the vault already answered is replayed by the answered lookup, and nothing is written', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    const answered = capture();
    assert.equal((await (await openLookup(lane, alice.access, answered)).done())?.kind, 'answered');
    const empty = capture();
    const pushed = await pushDrafts(lane, alice.access, [draftOf(empty, 'none')]);
    assert.deepEqual(pushed.verdicts, [{ id: empty.id, status: 'replayed', by: answered.id }]);
    assert.equal(meaningOf(lookupIn(pushed.entities, answered.id)), 'chạy');
    assert.equal(lookupIn(vaultOf(lane, alice.user), empty.id), undefined);
    assert.equal(ledgerRow(lane, empty.id), null);
  });

  test('a draft with no room in the vault is rejected with vault_full and writes nothing', { timeout: 10_000 }, async () => {
    const lane = openLane({ MENG_VAULT_BYTES: '1' });
    const alice = await signIn(lane, 'alice');
    const sources = kinds.map((_, n) => capture(`word${n}`));
    const pushed = await pushDrafts(lane, alice.access, kinds.map((kind, n) => draftOf(sources[n] as Capture, kind)));
    assert.deepEqual(pushed.verdicts, sources.map((source) => ({ id: source.id, status: 'rejected', code: 'vault_full' })));
    assert.deepEqual(vaultOf(lane, alice.user), []);
    assert.equal(ledgerRow(lane, (sources[1] as Capture).id), null);
  });

  test('a new explained draft writes one byok ledger row of 0 units, and the lookup receipt says byok with the draft tokens', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    const source = capture();
    const pushed = await pushDrafts(lane, alice.access, [draftOf(source, 'explained')]);
    assert.deepEqual(pushed.verdicts, [{ id: source.id, status: 'saved' }]);
    const saved = lookupIn(pushed.entities, source.id);
    assert.ok(saved?.type === 'lookup' && saved.value.receipt !== null);
    const { payer, provider, model, usage } = saved.value.receipt;
    assert.deepEqual({ payer, provider, model, usage }, { payer: 'byok', provider: 'anthropic', model: 'claude-haiku-5-5', usage: USAGE });
    assert.equal(meaningOf(saved), 'từ máy', 'the server parses raw again and ignores what the device parsed');
    const row = ledgerRow(lane, source.id);
    assert.deepEqual({ outcome: row?.outcome, units: row?.units, payer: row?.receipt.payer, usage: row?.receipt.usage }, { outcome: 'completed', units: 0, payer: 'byok', usage: USAGE });
    assert.deepEqual(lane.store.read.usage('2026-11-22').map((day) => [day.payer, day.model, day.lookups]), [['byok', 'claude-haiku-5-5', 1]]);
    assert.equal(lane.calls, 0);
  });

  test('a guest quota lookup, then sign in and push an explained draft for that id: the lookup copies the closed ledger row, payer anonymous_pool', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const guest = await guestToken(lane);
    const source = capture();
    assert.equal((await (await openLookup(lane, guest, source)).done())?.kind, 'answered');
    const before = ledgerRow(lane, source.id);
    assert.equal(before?.receipt.payer, 'anonymous_pool');
    const alice = await signIn(lane, 'alice');
    const pushed = await pushDrafts(lane, alice.access, [draftOf(source, 'explained')]);
    assert.deepEqual(pushed.verdicts, [{ id: source.id, status: 'saved' }]);
    const saved = lookupIn(pushed.entities, source.id);
    assert.ok(saved?.type === 'lookup');
    assert.deepEqual(saved.value.receipt, before?.receipt);
    assert.deepEqual(ledgerRow(lane, source.id), before);
    assert.equal(lane.calls, 1);
  });

  test('a reused or empty draft with no ledger row is saved with no receipt and writes no ledger row', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    const sources = [capture('walked'), capture('slept')];
    const pushed = await pushDrafts(lane, alice.access, [draftOf(sources[0] as Capture, 'reused'), draftOf(sources[1] as Capture, 'none')]);
    assert.deepEqual(pushed.verdicts.map((verdict) => verdict.status), ['saved', 'saved']);
    for (const source of sources) {
      const saved = lookupIn(pushed.entities, source.id);
      assert.ok(saved?.type === 'lookup' && saved.value.receipt === null);
      assert.equal(ledgerRow(lane, source.id), null);
    }
  });

  test(`a signed-in user's draft for an id whose lookup is saved gets saved with that lookup, unchanged`, { timeout: 10_000 }, async () => {
    const lane = openLane();
    const alice = await signIn(lane, 'alice');
    const source = capture();
    await (await openLookup(lane, alice.access, source)).done();
    const before = lookupIn(vaultOf(lane, alice.user), source.id);
    for (const kind of kinds) {
      const pushed = await pushDrafts(lane, alice.access, [draftOf(source, kind)]);
      assert.deepEqual(pushed.verdicts, [{ id: source.id, status: 'saved' }]);
      assert.deepEqual(lookupIn(pushed.entities, source.id), before);
    }
    assert.deepEqual(lookupIn(vaultOf(lane, alice.user), source.id), before);
  });
});
