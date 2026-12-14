import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { QUOTA, call, capture, contentOf, funds, gate, openServer, personal, used, userOf } from './harness.ts';

describe('Test 9: quota follows the person', () => {
  test('deleting the account and signing in again with the same identity keeps the day counters', () => {
    const server = openServer();
    const first = server.signUp('alice');
    for (let i = 0; i < QUOTA.personalPerDay; i++) assert.equal(call(server, first, capture(`word${i}`, `Sentence ${i}.`)).gate.kind, 'reserved');
    const before = funds(server);
    server.store.write((tx) => tx.accounts.deleteUser(userOf(first)));
    assert.deepEqual(funds(server), before);

    const again = server.signUp('alice');
    assert.notEqual(userOf(again), userOf(first));
    assert.deepEqual(personal(again), personal(first));
    assert.deepEqual(contentOf(server, again).entities, []);
    const opened = gate(server, again, capture());
    assert.ok(opened.kind === 'settled' && opened.outcome.kind === 'unanswered' && opened.outcome.error.code === 'quota_exhausted', JSON.stringify(opened));
    assert.equal(used(server, personal(again)), QUOTA.personalPerDay);
    assert.equal(server.store.read.funds(again.principal, QUOTA, server.now)[0]?.used, QUOTA.personalPerDay);
  });
});
