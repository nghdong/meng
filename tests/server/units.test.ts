import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { StreamEnd } from '@meng/core';
import { chargesOf } from '@meng/core/billing';
import type { GuestId, QuotaKey, Timestamp } from '@meng/domain';
import {
  MODEL, QUOTA, T0, USAGE, WORD_RAW, answered, call, capture, close, entry, failed, funds, gate, guest, hold, lifetime, openServer, personal, pool, project, used,
} from './harness.ts';

const passage = (): ReturnType<typeof capture> =>
  capture('The dog ran home, and then it slept for a long time.', 'The dog ran home, and then it slept for a long time.');

describe('Test 6: units', () => {
  const sent: Array<[string, StreamEnd, 'completed' | 'aborted']> = [
    ['the provider answers', answered(), 'completed'],
    ['the provider refuses', { kind: 'end', event: { type: 'end', raw: '', contract: 'word@1', usage: { input: 9, output: 0, cacheRead: 0, cacheWrite: 0 }, stop: 'refused' } }, 'completed'],
    ['the answer is cut for length', { kind: 'end', event: { type: 'end', raw: WORD_RAW.slice(0, 20), contract: 'word@1', usage: { input: 9, output: 1024, cacheRead: 0, cacheWrite: 0 }, stop: 'max_tokens' } }, 'completed'],
    ['the provider fails after the request went out', failed(true, 'provider_refused'), 'aborted'],
    ['the client of a guest leaves mid-stream', failed(true, 'interrupted'), 'aborted'],
    ['the stream runs past the deadline', failed(true, 'provider_unavailable'), 'aborted'],
  ];
  for (const [what, end, outcome] of sent) {
    test(`a request that reached the provider keeps every unit when ${what}`, () => {
      const server = openServer({ quota: { ...QUOTA, guestLifetime: 10, projectPerMonth: 10 } });
      for (const session of [server.signUp('alice'), guest('g1')]) {
        const source = passage();
        const { outcome: done } = call(server, session, source, end);
        assert.ok(done !== null);
        const row = entry(server, source.id);
        assert.equal(row?.outcome, outcome);
        assert.equal(row?.units, QUOTA.weights.passage);
      }
      assert.equal(used(server, project()), 2 * QUOTA.weights.passage);
      assert.equal(used(server, pool()), QUOTA.weights.passage);
    });
  }

  test('a request that never reached the provider leaves no ledger row, refunds every counter it moved, and its id runs again', () => {
    const server = openServer();
    for (const session of [server.signUp('alice'), guest('g1')]) {
      const source = capture();
      const before = funds(server);
      const opened = gate(server, session, source);
      close(server, session, source, hold(opened), failed(false));
      assert.equal(entry(server, source.id), null);
      assert.deepEqual(Object.fromEntries(Object.entries(funds(server)).filter(([, value]) => value !== 0)), Object.fromEntries(Object.entries(before).filter(([, value]) => value !== 0)));
      assert.equal(gate(server, session, source).kind, session.principal.kind === 'user' ? 'settled' : 'reserved');
    }
    assert.equal(used(server, pool()), 1);
    assert.equal(used(server, project()), 1);
  });

  test('a passage that never reached the provider refunds all of its weight, so a guest counter returns to where it was', () => {
    const server = openServer({ quota: { ...QUOTA, guestLifetime: 10, anonymousPoolPerDay: 10, projectPerMonth: 10 } });
    const g1 = guest('g1');
    call(server, g1, capture());
    const before = funds(server);
    const source = passage();
    const opened = gate(server, g1, source);
    assert.equal(hold(opened).units, QUOTA.weights.passage);
    assert.equal(used(server, lifetime(g1)), 1 + QUOTA.weights.passage);
    close(server, g1, source, hold(opened), failed(false));
    assert.equal(entry(server, source.id), null);
    assert.equal(used(server, lifetime(g1)), 1);
    assert.deepEqual(funds(server), before);
  });

  test('a lookup that crosses UTC midnight refunds the day and the month it charged', () => {
    const server = openServer({ quota: { ...QUOTA, projectPerMonth: 100 } });
    const alice = server.signUp('alice');
    const lastSecond = Date.UTC(2026, 10, 30, 23, 59, 59) as Timestamp;
    server.now = lastSecond;
    const late = capture();
    const first = gate(server, alice, late);
    server.now = (lastSecond + 5_000) as Timestamp;
    const next = capture('next', 'Next day.');
    assert.equal(gate(server, alice, next).kind, 'reserved');
    server.now = (lastSecond + 6_000) as Timestamp;
    close(server, alice, late, hold(first), failed(false));
    assert.equal(used(server, personal(alice, '2026-11-30')), 0);
    assert.equal(used(server, personal(alice, '2026-12-01')), 1);
    assert.equal(used(server, project('2026-11')), 0);
    assert.equal(used(server, project('2026-12')), 1);
  });

  test('a guest repeating 200 lookups that the provider refuses leaves no row in the ledger or the counters', () => {
    const server = openServer();
    const ids = [];
    for (let i = 0; i < 200; i++) {
      const session = guest(`g${i % 20}`);
      const source = capture();
      ids.push(source.id);
      close(server, session, source, hold(gate(server, session, source)), failed(false));
    }
    assert.ok(ids.every((id) => entry(server, id) === null));
    assert.ok(Object.values(funds(server)).every((value) => value === 0));
    assert.equal(server.store.read.funds(guest('g0').principal, QUOTA, server.now)[0]?.used, 0);
    assert.equal(server.store.read.budget(QUOTA, server.now).used, 0);
  });

  test('closing twice refunds once and charges once', () => {
    const server = openServer();
    const g1 = guest('g1');
    const refunded = capture();
    const opened = gate(server, g1, refunded);
    close(server, g1, refunded, hold(opened), failed(false));
    close(server, g1, refunded, hold(opened), failed(false));
    assert.equal(used(server, lifetime(g1)), 0);
    const charged = capture();
    const second = gate(server, g1, charged);
    close(server, g1, charged, hold(second), answered());
    close(server, g1, charged, hold(second), failed(false));
    assert.equal(used(server, lifetime(g1)), 1);
    assert.equal(entry(server, charged.id)?.outcome, 'completed');
  });

  test('the closed row keeps the payer and the units of the hold, and takes the tokens and the server price of the answer', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const source = capture();
    call(server, alice, source, answered(WORD_RAW, 'word@1', { input: 100, output: 20, cacheRead: 3, cacheWrite: 4 }));
    const row = entry(server, source.id);
    assert.equal(row?.receipt.payer, 'personal_quota');
    assert.equal(row?.units, 1);
    assert.deepEqual(row?.receipt.usage, { input: 100, output: 20, cacheRead: 3, cacheWrite: 4 });
    assert.equal(row?.receipt.costMicroUsd, 200);
  });

  test('a ledger row with a payer this code does not know goes through the project counter only', () => {
    const receipt = { ...MODEL, usage: USAGE, costMicroUsd: 7 };
    assert.deepEqual(chargesOf({ principal: { kind: 'user', quota: 'q' as QuotaKey }, receipt: { ...receipt, payer: 'a_newer_payer' }, at: T0, units: 3 }), [{ key: project(), amount: 3 }]);
    assert.deepEqual(chargesOf({ principal: { kind: 'guest', guest: 'g' as GuestId }, receipt: { ...receipt, payer: 'byok' }, at: T0, units: 0 }), []);
  });
});
