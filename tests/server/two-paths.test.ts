import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { StreamEnd } from '@meng/core';
import { OTHER_MODEL } from '@meng/core/billing';
import type { Capture, Entity, LookupOutcome, Session } from '@meng/domain';
import { toImportEntity } from '@meng/domain';
import {
  MODEL, QUOTA, USAGE, answered, call, capture, change, close, contentOf, draft, entry, failed, funds, gate, guest, hold, lookupIn, openServer, personal, priceOf, used,
  userOf, vaultFor,
} from './harness.ts';
import type { Server } from './harness.ts';

const ends: Array<[string, StreamEnd]> = [['answered', answered()], ['failed after sending', failed(true)], ['never sent', failed(false)]];
const kinds = ['none', 'explained', 'reused'] as const;
const orders = ['draft, gate, close', 'gate, draft, close, draft', 'gate, close, draft'] as const;
const meaningOf = (entity: Entity | undefined): string | null =>
  (entity?.type === 'lookup' && entity.value.answer?.kind === 'word' ? entity.value.answer.meaning : null);

describe('Test 8: one id, two paths', () => {
  for (const order of orders) {
    for (const kind of kinds) {
      for (const [endName, end] of ends) {
        test(`${order}, a ${kind} draft, a stream ${endName}: an AI answer is never replaced by an empty record`, () => {
          const server = openServer();
          const alice = server.signUp('alice');
          const vault = vaultFor(server, alice);
          const source = capture();
          const push = () => vault.commitDrafts([draft(source, kind, { answer: { kind: 'word', contract: 'word@1', meaning: 'from the device', lemma: null, sections: [] } })]);
          let outcome: LookupOutcome | null = null;
          if (order === 'draft, gate, close') {
            assert.equal(push().verdicts[0]?.status, 'saved');
            outcome = call(server, alice, source, end).outcome;
            assert.equal(server.aiCalls, 0);
          } else {
            const opened = gate(server, alice, source);
            server.aiCalls++;
            if (order === 'gate, draft, close, draft') assert.equal(push().verdicts[0]?.status, 'in_progress');
            outcome = close(server, alice, source, hold(opened), end);
            assert.deepEqual(push().verdicts[0], { id: source.id, status: 'saved' });
          }
          const stored = lookupIn(contentOf(server, alice).entities, source.id);
          assert.ok(stored?.type === 'lookup');
          if (server.aiCalls === 1 && end.kind === 'end') {
            assert.equal(meaningOf(stored), 'chạy', `the AI answer must be the record: ${JSON.stringify(stored.value.answer)}`);
            assert.equal(stored.value.receipt?.payer, 'personal_quota');
            assert.ok(outcome?.kind === 'answered' && outcome.entities !== null);
          }
          if (server.aiCalls === 0) assert.equal(outcome, null);
          const charged = server.aiCalls === 1 && (end.kind === 'end' || end.sent);
          const byok = server.aiCalls === 0 && kind === 'explained';
          assert.equal(entry(server, source.id)?.receipt.payer ?? null, charged ? 'personal_quota' : byok ? 'byok' : null);
        });
      }
    }
  }

  test('receipt row 1: a draft whose id has a closed ledger row copies that row, payer included, even after a guest signs in', () => {
    const server = openServer();
    const source = capture();
    assert.equal(call(server, guest('g1'), source).gate.kind, 'reserved');
    const alice = server.signUp('alice');
    const pushed = vaultFor(server, alice).commitDrafts([draft(source, 'explained')]);
    const saved = lookupIn(pushed.entities, source.id);
    assert.ok(saved?.type === 'lookup');
    assert.deepEqual(saved.value.receipt, entry(server, source.id)?.receipt);
    assert.equal(saved.value.receipt?.payer, 'anonymous_pool');
    assert.equal(saved.value.receipt?.model, 'claude-haiku-5-5');
  });

  test('receipt row 2: an explained draft with no ledger row is byok, priced by the server, with one byok row of 0 units and no counter', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const source = capture();
    const pushed = vaultFor(server, alice).commitDrafts([draft(source, 'explained')]);
    const saved = lookupIn(pushed.entities, source.id);
    assert.ok(saved?.type === 'lookup');
    assert.deepEqual(saved.value.receipt, { payer: 'byok', provider: 'openai', model: 'gpt-x', usage: USAGE, costMicroUsd: priceOf({ usage: USAGE }) });
    assert.equal(meaningOf(saved), 'chạy', 'the server parses raw again and ignores what the device parsed');
    const row = entry(server, source.id);
    assert.deepEqual({ outcome: row?.outcome, units: row?.units, payer: row?.receipt.payer, contract: row?.contract }, { outcome: 'completed', units: 0, payer: 'byok', contract: 'word@1' });
    assert.deepEqual(row?.principal, { kind: 'user', quota: alice.principal.kind === 'user' ? alice.principal.quota : null });
    assert.deepEqual(funds(server), {});
  });

  test('receipt row 2: the byok row keeps the tokens of the draft and the server price, and the usage of the day reports them', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const source = capture();
    const usage = { input: 70, output: 9, cacheRead: 3, cacheWrite: 4 };
    const sent = draft(source, 'explained');
    assert.ok(sent.result.kind === 'explained');
    const pushed = vaultFor(server, alice).commitDrafts([{ ...sent, result: { ...sent.result, receipt: { ...sent.result.receipt, usage } } }]);
    assert.equal(pushed.verdicts[0]?.status, 'saved');
    const row = entry(server, source.id);
    assert.deepEqual(row?.receipt, { payer: 'byok', provider: 'openai', model: OTHER_MODEL, usage, costMicroUsd: priceOf({ usage }) });
    assert.deepEqual(server.store.read.usage('2026-11-22'), [{ payer: 'byok', model: OTHER_MODEL, lookups: 1, usage, costMicroUsd: priceOf({ usage }) }]);
  });

  test('receipt row 2: a model the server does not know goes into the byok row as other, and the lookup keeps the model of the draft', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const sources = [capture('ran', 'One.'), capture('walked', 'Two.'), capture('slept', 'Three.')];
    const models = ['gpt-x', 'made-up-model', MODEL.model];
    const pushed = vaultFor(server, alice).commitDrafts(sources.map((source, i) => draft(source, 'explained', { model: models[i] })));
    assert.deepEqual(pushed.verdicts.map((verdict) => verdict.status), ['saved', 'saved', 'saved']);
    for (const [i, source] of sources.entries()) {
      const saved = lookupIn(pushed.entities, source.id);
      assert.equal(saved?.type === 'lookup' ? saved.value.receipt?.model : null, models[i]);
    }
    assert.deepEqual(sources.map((source) => entry(server, source.id)?.receipt.model), [OTHER_MODEL, OTHER_MODEL, MODEL.model]);
    assert.deepEqual(server.store.read.usage('2026-11-22').map((row) => [row.payer, row.model, row.lookups]), [['byok', MODEL.model, 1], ['byok', OTHER_MODEL, 2]]);
  });

  test('receipt row 3: a reused or empty draft with no ledger row has no receipt and writes no ledger row', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const sources: Capture[] = [capture('ran', 'One.'), capture('walked', 'Two.')];
    const pushed = vaultFor(server, alice).commitDrafts([draft(sources[0] as Capture, 'reused'), draft(sources[1] as Capture, 'none')]);
    assert.deepEqual(pushed.verdicts.map((verdict) => verdict.status), ['saved', 'saved']);
    for (const source of sources) {
      const saved = lookupIn(pushed.entities, source.id);
      assert.ok(saved?.type === 'lookup' && saved.value.receipt === null);
      assert.equal(entry(server, source.id), null);
    }
  });

  test('an account deleted mid-stream saves nothing, and each ledger row still closes by its stream', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const answeredLookup = capture();
    const unsent = capture('walked', 'She walked.');
    const first = gate(server, alice, answeredLookup);
    const second = gate(server, alice, unsent);
    server.store.write((tx) => tx.accounts.deleteUser(userOf(alice)));
    const done = close(server, alice, answeredLookup, hold(first), answered());
    assert.ok(done.kind === 'answered' && done.entities === null);
    assert.equal(entry(server, answeredLookup.id)?.outcome, 'completed');
    const refunded = close(server, alice, unsent, hold(second), failed(false));
    assert.ok(refunded.kind === 'unanswered' && refunded.entities === null);
    assert.equal(entry(server, unsent.id), null);
    assert.equal(used(server, personal(alice)), 1);
    assert.equal(server.store.read.account(userOf(alice)), null);
  });
});

describe('Test 8: an erase wins on every path', () => {
  for (const [endName, end] of ends.slice(0, 2)) {
    test(`the user erases a lookup while its quota stream runs, a stream ${endName}: nothing is saved and the ledger row keeps its units`, () => {
      const server = openServer();
      const alice = server.signUp('alice');
      const source = capture();
      const opened = gate(server, alice, source);
      assert.equal(vaultFor(server, alice).append([change({ kind: 'lookup.erase', lookupId: source.id })]).results[0]?.status, 'applied');
      const outcome = close(server, alice, source, hold(opened), end);
      assert.deepEqual(outcome.kind === 'replayed' ? { by: outcome.by, types: outcome.entities.map((entity) => entity.type) } : outcome, { by: source.id, types: ['lookup.erased'] });
      assert.deepEqual(contentOf(server, alice).entities.map((entity) => entity.type), ['lookup.erased']);
      assert.deepEqual({ outcome: entry(server, source.id)?.outcome, units: entry(server, source.id)?.units }, { outcome: end.kind === 'end' ? 'completed' : 'aborted', units: 1 });
      assert.equal(used(server, personal(alice)), 1);
    });
  }

  test('a draft pushed after an erase of its id gets the tombstone back, writes no ledger row, and the gate replays the id', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const source = capture();
    vault.append([change({ kind: 'lookup.erase', lookupId: source.id })]);
    for (const kind of kinds) {
      const pushed = vault.commitDrafts([draft(source, kind)]);
      assert.deepEqual(pushed.verdicts, [{ id: source.id, status: 'saved' }]);
      assert.deepEqual(pushed.entities.map((entity) => entity.type), ['lookup.erased']);
    }
    assert.equal(entry(server, source.id), null);
    const opened = gate(server, alice, source);
    assert.ok(opened.kind === 'settled' && opened.outcome.kind === 'replayed' && opened.outcome.by === source.id);
    assert.deepEqual(contentOf(server, alice).entities.map((entity) => entity.type), ['lookup.erased']);
    assert.deepEqual(funds(server), {});
  });

  test('an import of a lookup whose id is a tombstone keeps the tombstone', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const source = capture();
    vault.commitDrafts([draft(source, 'reused')]);
    const exported = contentOf(server, alice).entities.map(toImportEntity).filter((entity) => entity !== null);
    vault.append([change({ kind: 'lookup.erase', lookupId: source.id })]);
    const before = contentOf(server, alice);
    const imported = vault.importEntities(exported);
    assert.equal(imported.added, 0);
    assert.deepEqual(lookupIn(imported.entities, source.id)?.type, 'lookup.erased');
    assert.deepEqual(contentOf(server, alice), before);
  });
});

describe('the server keeps what the device captured', () => {
  const rich = (): Capture => ({
    ...capture('Ran', 'Ran home, the dog did.', { kind: 'web', url: 'https://example.com/story?id=7', title: 'A story' }),
    context: { sentence: 'Ran home, the dog did.', paragraph: 'It was late. Ran home, the dog did.', before: 'It was late.', after: 'Then it slept.' },
  });
  const paths: Array<[string, (server: Server, session: Session, source: Capture) => void]> = [
    ['an explained draft', (server, session, source) => vaultFor(server, session).commitDrafts([draft(source, 'explained')])],
    ['a reused draft', (server, session, source) => vaultFor(server, session).commitDrafts([draft(source, 'reused')])],
    ['an empty draft', (server, session, source) => vaultFor(server, session).commitDrafts([draft(source, 'none')])],
    ['a quota lookup', (server, session, source) => call(server, session, source)],
    ['a quota lookup refused by its counter', (server, session, source) => {
      for (let i = 0; i < QUOTA.personalPerDay; i++) call(server, session, capture(`w${i}`, `Sentence ${i}.`));
      gate(server, session, source);
    }],
    ['an import', (server, session, source) => {
      const other = server.signUp('other');
      vaultFor(server, other).commitDrafts([draft(source, 'explained')]);
      const exported = contentOf(server, other).entities.map(toImportEntity).filter((entity) => entity !== null);
      vaultFor(server, session).importEntities(exported);
    }],
  ];
  for (const [name, path] of paths) {
    test(`${name} stores the word, sentence, paragraph, neighbors, title, URL and anchor as captured`, () => {
      const server = openServer();
      const alice = server.signUp('alice');
      const source = rich();
      path(server, alice, source);
      const stored = lookupIn(contentOf(server, alice).entities, source.id);
      assert.ok(stored?.type === 'lookup', name);
      const { text, context, page, anchor, capturedAt } = stored.value;
      assert.deepEqual({ text, context, page, anchor, capturedAt }, { text: source.text, context: source.context, page: source.page, anchor: source.anchor, capturedAt: source.capturedAt });
      if (name === 'an explained draft' || name === 'a quota lookup' || name === 'an import') assert.equal(meaningOf(stored), 'chạy');
    });
  }

  test('a passage answer is stored as a passage with its translation, on the quota path and the byok path', () => {
    const server = openServer({ quota: { ...QUOTA, projectPerMonth: 10, personalPerDay: 10 } });
    const alice = server.signUp('alice');
    const translation = 'Con chó chạy về nhà, rồi ngủ một giấc dài.';
    const passage = (n: number): Capture => capture(`The dog ran home, and then it slept, part ${n}.`, `The dog ran home, and then it slept, part ${n}.`);
    const quota = passage(1);
    call(server, alice, quota, answered(translation, 'passage@1'));
    const byok = passage(2);
    const sent = draft(byok, 'explained', { raw: translation });
    assert.ok(sent.result.kind === 'explained');
    vaultFor(server, alice).commitDrafts([{ ...sent, result: { ...sent.result, contract: 'passage@1', answer: { kind: 'unparsed', contract: 'passage@1', raw: translation } } }]);
    const { entities } = contentOf(server, alice);
    for (const source of [quota, byok]) {
      const stored = lookupIn(entities, source.id);
      assert.ok(stored?.type === 'lookup' && stored.value.mode === 'passage');
      assert.deepEqual(stored.value.answer, { kind: 'passage', contract: 'passage@1', translation, sections: [] });
    }
  });
});
