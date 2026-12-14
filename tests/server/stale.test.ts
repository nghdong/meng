import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { STALE_AFTER_MS, closeStale } from '@meng/core/billing';
import type { Timestamp } from '@meng/domain';
import { END_OF_TIME, QUOTA, T0, answered, capture, close, draft, entry, gate, guest, hold, lookupIn, openServer, personal, used, vaultFor } from './harness.ts';

describe('Test 7: rows left behind', () => {
  test('at startup every reserved row is closed aborted and keeps its units', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const sources = [capture(), capture('walked', 'She walked.')];
    for (const source of sources) assert.equal(gate(server, alice, source).kind, 'reserved');
    assert.equal(server.store.write((tx) => closeStale(tx.ledger, server.now)), 0);
    server.now = (T0 + 1) as Timestamp;
    assert.equal(server.store.write((tx) => closeStale(tx.ledger, server.now)), 2);
    for (const source of sources) {
      assert.equal(entry(server, source.id)?.outcome, 'aborted');
      assert.equal(entry(server, source.id)?.units, 1);
    }
    assert.equal(used(server, personal(alice)), 2);
  });

  test('more reserved rows than one page are closed page after page, and a newer row stays open', () => {
    const server = openServer({ quota: { ...QUOTA, guestLifetime: 10, anonymousPoolPerDay: 10_000, projectPerMonth: 10_000 } });
    const old = Array.from({ length: 1_200 }, (_, i) => capture(`w${i}`, `Sentence ${i}.`));
    for (const [i, source] of old.entries()) assert.equal(gate(server, guest(`g${i}`), source).kind, 'reserved');
    server.now = (T0 + STALE_AFTER_MS) as Timestamp;
    const fresh = capture('fresh', 'Fresh.');
    assert.equal(gate(server, guest('fresh'), fresh).kind, 'reserved');
    server.now = (T0 + 2 * STALE_AFTER_MS - 1) as Timestamp;

    const pages: number[] = [];
    const closed = server.store.write((tx) => closeStale({
      ...tx.ledger,
      reserved(olderThan) {
        const page = tx.ledger.reserved(olderThan);
        pages.push(page.length);
        return page;
      },
    }, (server.now - STALE_AFTER_MS) as Timestamp));
    assert.equal(closed, old.length);
    assert.deepEqual(pages, [500, 500, 200, 0]);
    assert.deepEqual(server.store.write((tx) => tx.ledger.reserved(END_OF_TIME).map((row) => row.lookupId)), [fresh.id]);
    for (const source of [old[0], old.at(-1)]) assert.equal(source === undefined ? null : entry(server, source.id)?.outcome, 'aborted');
  });

  test('while running, only a row older than STALE_AFTER_MS is closed, and its late answer is still saved', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const slow = capture();
    const opened = gate(server, alice, slow);
    server.now = (T0 + STALE_AFTER_MS - 1) as Timestamp;
    const retry = gate(server, alice, slow);
    assert.ok(retry.kind === 'refused' && retry.error.code === 'in_progress');
    assert.equal(vault.commitDrafts([draft(slow, 'none')]).verdicts[0]?.status, 'in_progress');
    assert.equal(entry(server, slow.id)?.outcome, 'reserved');

    server.now = (T0 + STALE_AFTER_MS + 1) as Timestamp;
    assert.equal(gate(server, guest('g1'), capture('other', 'Other.')).kind, 'reserved');
    assert.equal(entry(server, slow.id)?.outcome, 'aborted');
    assert.equal(entry(server, slow.id)?.units, 1);

    const done = close(server, alice, slow, hold(opened), answered());
    assert.ok(done.kind === 'answered');
    const saved = lookupIn(done.entities ?? [], slow.id);
    assert.ok(saved?.type === 'lookup' && saved.value.answer?.kind === 'word' && saved.value.answer.meaning === 'chạy', JSON.stringify(done));
    assert.equal(saved.value.receipt?.payer, 'personal_quota');
    assert.equal(entry(server, slow.id)?.outcome, 'aborted');
  });

  test('a draft push closes a stale row too, so the quota lookup it was waiting for stops blocking it', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const slow = capture();
    assert.equal(gate(server, alice, slow).kind, 'reserved');
    server.now = (T0 + STALE_AFTER_MS + 1) as Timestamp;
    assert.equal(vault.commitDrafts([draft(slow, 'none')]).verdicts[0]?.status, 'saved');
    assert.equal(entry(server, slow.id)?.outcome, 'aborted');
  });
});
