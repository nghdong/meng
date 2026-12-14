import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BYOK_ROWS_PER_DAY } from '@meng/core/billing';
import type { Capture, Entity, Timestamp } from '@meng/domain';
import { LIMITS, entityBytes, newLookupId, toImportEntity } from '@meng/domain';
import { DAY_MS, T0, capture, change, contentOf, draft, entry, funds, gate, lookupIn, openServer, vaultFor, wordAnswer } from './harness.ts';

describe('Test 32: the caps of one account, server side', () => {
  test('a full vault refuses a draft and a quota lookup with vault_full, before any counter moves', () => {
    const vaultBytes = 600_000;
    const server = openServer({ vaultBytes });
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const big = wordAnswer('y'.repeat(20_000));
    let saved = 0;
    while (saved < 50 && vault.commitDrafts([draft(capture(`w${saved}`, `Sentence ${saved}.`), 'reused', { answer: big })]).verdicts[0]?.status === 'saved') saved++;
    assert.ok(saved >= 5 && saved < 50, `the vault took ${saved} lookups`);
    const one = capture('more', 'One more.');
    assert.deepEqual(vault.commitDrafts([draft(one, 'reused', { answer: big })]).verdicts, [{ id: one.id, status: 'rejected', code: 'vault_full' }]);

    const quota = capture('quota', 'A quota lookup.');
    const opened = gate(server, alice, quota);
    assert.ok(opened.kind === 'settled' && opened.outcome.kind === 'unanswered' && opened.outcome.error.code === 'vault_full' && opened.outcome.entities === null);
    assert.equal(entry(server, quota.id), null);
    assert.deepEqual(funds(server), {});

    const lookup = contentOf(server, alice).entities.find((entity) => entity.type === 'lookup');
    assert.ok(lookup !== undefined);
    const held = toImportEntity(lookup);
    assert.ok(held?.type === 'lookup');
    const before = contentOf(server, alice);
    const imported = vault.importEntities([{ type: 'lookup', value: { ...held.value, id: newLookupId(T0) } }]);
    assert.deepEqual({ added: imported.added, rejected: imported.rejected, entities: imported.entities }, { added: 0, rejected: [{ index: 0, code: 'vault_full' }], entities: [] });
    assert.deepEqual(contentOf(server, alice), before);
    assert.ok(before.bytes <= vaultBytes);
  });

  test('an erase always applies: on a full vault an erase of an unknown id lands, a create is then refused, and erasing a live lookup gives room back', () => {
    const vaultBytes = 120_000;
    const server = openServer({ vaultBytes });
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const big = wordAnswer('y'.repeat(20_000));
    const saved: Capture[] = [];
    let refused = false;
    while (!refused && saved.length < 50) {
      const source = capture(`w${saved.length}`, `Sentence ${saved.length}.`);
      refused = vault.commitDrafts([draft(source, 'reused', { answer: big })]).verdicts[0]?.status !== 'saved';
      if (!refused) saved.push(source);
    }
    assert.ok(refused, `the vault took ${saved.length} lookups`);
    let tombstones = 0;
    for (; tombstones < 1_000 && contentOf(server, alice).bytes <= vaultBytes; tombstones++) {
      assert.equal(vault.append([change({ kind: 'lookup.erase', lookupId: newLookupId(T0) })]).results[0]?.status, 'applied');
    }
    assert.ok(tombstones > 0 && contentOf(server, alice).bytes > vaultBytes, `${tombstones} tombstones`);
    const small = capture('tiny', 'Tiny.');
    assert.deepEqual(vault.commitDrafts([draft(small, 'none')]).verdicts, [{ id: small.id, status: 'rejected', code: 'vault_full' }]);

    const before = contentOf(server, alice);
    const tombstone = before.entities.find((entity) => entity.type === 'lookup.erased');
    assert.ok(tombstone?.type === 'lookup.erased');
    const again = change({ kind: 'lookup.erase', lookupId: tombstone.value.id });
    assert.deepEqual(vault.append([again]), { results: [{ id: again.id, status: 'applied' }], entities: [] });
    const after = contentOf(server, alice);
    assert.deepEqual(after.entities, before.entities, 'an erase of a tombstone changes no entity');
    assert.equal(after.bytes - before.bytes, entityBytes({ ...again, actor: alice.actor }), 'it adds only its log row');

    const live = saved[0];
    assert.ok(live !== undefined);
    assert.equal(vault.append([change({ kind: 'lookup.erase', lookupId: live.id })]).results[0]?.status, 'applied');
    assert.equal(lookupIn(contentOf(server, alice).entities, live.id)?.type, 'lookup.erased');
    assert.ok(contentOf(server, alice).bytes < vaultBytes);
    assert.equal(vault.commitDrafts([draft(small, 'none')]).verdicts[0]?.status, 'saved');
  });

  test('a loop that creates a lookup and erases it stops at vault_full and never passes the cap', () => {
    const vaultBytes = 15_000;
    const server = openServer({ vaultBytes });
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const answer = wordAnswer('y'.repeat(1_000));
    let rounds = 0;
    for (; rounds < 1_000; rounds++) {
      const source = capture(`w${rounds}`, `Sentence ${rounds}.`);
      if (vault.commitDrafts([draft(source, 'reused', { answer })]).verdicts[0]?.status === 'rejected') break;
      assert.ok(contentOf(server, alice).bytes <= vaultBytes);
      assert.equal(vault.append([change({ kind: 'lookup.erase', lookupId: source.id })]).results[0]?.status, 'applied');
      assert.ok(contentOf(server, alice).bytes <= vaultBytes);
    }
    assert.ok(rounds > 5 && rounds < 1_000, `the loop ran ${rounds} rounds`);
  });

  test('the raw text of an explained draft counts toward the cap, so BYOK drafts with a long raw stop at vault_full', () => {
    const vaultBytes = 200_000;
    const server = openServer({ vaultBytes });
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const raw = `${'ễ'.repeat(19_980)}\nNghĩa: chạy`;
    let saved = 0;
    for (; saved < 50; saved++) {
      const source = capture(`w${saved}`, `Sentence ${saved}.`);
      const [verdict] = vault.commitDrafts([draft(source, 'explained', { raw })]).verdicts;
      if (verdict?.status !== 'saved') {
        assert.deepEqual(verdict, { id: source.id, status: 'rejected', code: 'vault_full' });
        break;
      }
      assert.ok(contentOf(server, alice).bytes <= vaultBytes, `${saved + 1} drafts stay under the cap`);
    }
    assert.ok(saved >= 2 && saved * Buffer.byteLength(raw) <= vaultBytes, `the vault took ${saved} drafts of ${Buffer.byteLength(raw)} raw bytes each`);
  });

  test('the size counts raw through a save, an erase and an import', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const sizeOf = (entities: Entity[]): number => entities.reduce((sum, entity) => sum + entityBytes(entity), 0);
    const raw = `${'ễ'.repeat(5_000)}\nNghĩa: chạy\nTừ gốc: run`;
    const source = capture('ran', 'They ran home.');
    assert.equal(vault.commitDrafts([draft(source, 'explained', { raw })]).verdicts[0]?.status, 'saved');
    const saved = contentOf(server, alice);
    assert.equal(saved.bytes, sizeOf(saved.entities) + Buffer.byteLength(raw), 'a saved draft counts its raw');

    const erase = change({ kind: 'lookup.erase', lookupId: source.id });
    assert.equal(vault.append([erase]).results[0]?.status, 'applied');
    const erased = contentOf(server, alice);
    assert.equal(erased.bytes, sizeOf(erased.entities) + entityBytes({ ...erase, actor: alice.actor }), 'an erase gives back the raw');

    const lookup = saved.entities.find((entity) => entity.type === 'lookup');
    assert.ok(lookup !== undefined);
    const held = toImportEntity(lookup);
    assert.ok(held?.type === 'lookup');
    assert.equal(vault.importEntities([{ type: 'lookup', value: { ...held.value, id: newLookupId(T0) } }]).added, 1);
    const imported = contentOf(server, alice);
    assert.equal(imported.bytes, sizeOf(imported.entities) + entityBytes({ ...erase, actor: alice.actor }), 'an import carries no raw');
  });

  test('the gate refuses a quota lookup when the vault cannot hold the largest lookup a draft can carry, raw included', () => {
    const probe = openServer();
    const alice = probe.signUp('alice');
    const wide = (length: number): string => '\u0001'.repeat(length - 1) + 'a';
    const largest: Capture = {
      ...capture(wide(LIMITS.text), wide(LIMITS.sentence), { kind: 'web', url: wide(LIMITS.url), title: wide(LIMITS.title) }),
      context: { sentence: wide(LIMITS.sentence), paragraph: wide(LIMITS.paragraph), before: wide(LIMITS.neighbor), after: wide(LIMITS.neighbor) },
    };
    assert.equal(vaultFor(probe, alice).commitDrafts([draft(largest, 'explained', { raw: wide(LIMITS.raw) })]).verdicts[0]?.status, 'saved');
    const bytes = contentOf(probe, alice).bytes;
    probe.close();
    const server = openServer({ vaultBytes: bytes - 1 });
    const opened = gate(server, server.signUp('bob'), capture());
    assert.ok(opened.kind === 'settled' && opened.outcome.kind === 'unanswered' && opened.outcome.error.code === 'vault_full', `a vault of ${bytes - 1} bytes`);
    assert.deepEqual(funds(server), {});
  });

  test('the gate refuses a quota lookup when the vault cannot hold one of maximum length, even when a short draft still fits', () => {
    const probe = openServer();
    const alice = probe.signUp('alice');
    const bytes = contentOf(probe, alice).bytes;
    probe.close();
    const server = openServer({ vaultBytes: bytes + 20_000 });
    const bob = server.signUp('bob');
    const opened = gate(server, bob, capture());
    assert.ok(opened.kind === 'settled' && opened.outcome.kind === 'unanswered' && opened.outcome.error.code === 'vault_full');
    assert.equal(vaultFor(server, bob).commitDrafts([draft(capture(), 'none')]).verdicts[0]?.status, 'saved');
    assert.deepEqual(funds(server), {});
  });

  test(`one identity writes at most ${BYOK_ROWS_PER_DAY} byok rows a day, and the lookups past the cap are still saved with their receipt`, () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const sources = Array.from({ length: BYOK_ROWS_PER_DAY + 2 }, (_, i) => capture(`w${i}`, `Sentence ${i}.`));
    for (let i = 0; i < sources.length; i += 50) {
      const pushed = vault.commitDrafts(sources.slice(i, i + 50).map((source) => draft(source, 'explained')));
      assert.ok(pushed.verdicts.every((verdict) => verdict.status === 'saved'));
    }
    assert.equal(server.store.write((tx) => tx.ledger.byokRows(alice.principal, '2026-11-22')), BYOK_ROWS_PER_DAY);
    const past = sources.at(-1);
    assert.ok(past !== undefined);
    assert.equal(entry(server, past.id), null);
    const kept = contentOf(server, alice).entities.find((entity) => entity.type === 'lookup' && entity.value.id === past.id);
    assert.ok(kept?.type === 'lookup' && kept.value.receipt?.payer === 'byok');

    server.now = (T0 + DAY_MS) as Timestamp;
    const tomorrow = capture('tomorrow', 'Next day.');
    vault.commitDrafts([draft(tomorrow, 'explained')]);
    assert.equal(entry(server, tomorrow.id)?.receipt.payer, 'byok');
  });
});
