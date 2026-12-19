import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Me, Timestamp } from '@meng/domain';
import { duplicateRow, heroOf, moveFirst, newKeyId, savedKeysOf, showsKeyTile } from '../src/pages/options-state.ts';

const guest = (used: number): Me => ({ principal: { kind: 'guest' }, funds: [{ owner: 'guest', used, limit: 30, resetsAt: null }] });
const user = (used: number): Me => ({ principal: { kind: 'user', email: 'linh@example.test' }, funds: [{ owner: 'personal', used, limit: 1000, resetsAt: 1 as Timestamp }] });
const none = new Set<string>();
const G = { id: 'google', provider: 'google' } as const;
const A = { id: 'anthropic', provider: 'anthropic' } as const;

test('the status card says the most urgent thing: every key refused, an ended session, a refused key with a backup, keys in use, then the free lookups left', () => {
  const kind = (input: Partial<Parameters<typeof heroOf>[0]>) => heroOf({ session: 'none', keys: [], faults: none, me: guest(12), ...input }).kind;
  assert.equal(kind({}), 'guest');
  assert.equal(kind({ me: guest(30) }), 'trial_out');
  assert.equal(kind({ session: 'active', me: user(37) }), 'user');
  assert.equal(kind({ session: 'active', me: user(1000) }), 'out');
  assert.equal(kind({ session: 'active', me: user(37), keys: [G] }), 'own');
  assert.equal(kind({ session: 'active', me: user(37), keys: [G, A], faults: new Set(['anthropic']) }), 'backup', 'the other key still answers');
  assert.equal(kind({ session: 'active', me: user(37), keys: [G, A], faults: new Set(['google', 'anthropic']) }), 'fault');
  assert.equal(kind({ session: 'expired', me: null, keys: [G, A], faults: new Set(['google']) }), 'expired');
  assert.equal(kind({ session: 'expired', me: null }), 'expired');
  assert.equal(kind({ session: 'expired', me: null, keys: [G], faults: new Set(['google']) }), 'fault');
  assert.equal(kind({ me: null }), 'unknown');
  assert.equal(kind({ me: { principal: { kind: 'guest' }, funds: [] } }), 'none', 'a server with no project quota keeps no fund');
});

test('the card counts from the fund of the person, never below zero, and the bird follows the state', () => {
  const hero = heroOf({ session: 'active', keys: [], faults: none, me: user(1003) });
  assert.deepEqual([hero.left, hero.fund?.owner, hero.pose], [0, 'personal', 'sleep']);
  assert.equal(heroOf({ session: 'none', keys: [], faults: none, me: guest(12) }).left, 18);
  assert.equal(heroOf({ session: 'active', keys: [A], faults: new Set(['anthropic']), me: user(0) }).fault, 'anthropic');
  const backup = heroOf({ session: 'active', keys: [G, A], faults: new Set(['anthropic']), me: user(0) });
  assert.deepEqual([backup.fault, backup.row], ['anthropic', 2], 'the card names the row of the key that fails');
});

test('a newcomer with free lookups left sees no own-AI tile; it comes back with a key, or when the free lookups cannot serve', () => {
  const shows = (input: Partial<Parameters<typeof heroOf>[0]>) => {
    const full = { session: 'none' as const, keys: [], faults: none, me: guest(12), ...input };
    return showsKeyTile(heroOf(full), full.keys);
  };
  assert.equal(shows({}), false);
  assert.equal(shows({ session: 'active', me: user(37) }), false);
  assert.equal(shows({ session: 'expired', me: null }), false);
  assert.equal(shows({ me: null }), false);
  assert.equal(shows({ me: guest(30) }), true);
  assert.equal(shows({ session: 'active', me: user(1000) }), true);
  assert.equal(shows({ me: { principal: { kind: 'guest' }, funds: [] } }), true);
  assert.equal(shows({ session: 'active', me: user(37), keys: [G] }), true);
});

test('"Move first" puts one key in front and keeps the order of the rest', () => {
  assert.deepEqual(moveFirst(['google', 'anthropic'], 'anthropic'), ['anthropic', 'google']);
  assert.deepEqual(moveFirst(['google', 'anthropic'], 'google'), ['google', 'anthropic']);
});

test('saved keys follow the order of the choices, skip a choice with no key, and a new key of a held provider gets a numbered id', () => {
  const byok = [{ id: 'anthropic', provider: 'anthropic', model: null }, { id: 'google-2', provider: 'google', model: null }, { id: 'google', provider: 'google', model: null }] as const;
  assert.deepEqual(savedKeysOf(byok, { anthropic: 'sk-ant-1', 'google-2': 'AIza-2' }), [{ id: 'anthropic', provider: 'anthropic', key: 'sk-ant-1' }, { id: 'google-2', provider: 'google', key: 'AIza-2' }]);
  assert.equal(newKeyId('google', new Set()), 'google');
  assert.equal(newKeyId('google', new Set(['google', 'google-2'])), 'google-3');
});

test('a key already saved under another row is refused, and editing a key may keep its own value', () => {
  const keys = [{ id: 'google', provider: 'google', key: 'AIza-one' }, { id: 'anthropic', provider: 'anthropic', key: 'sk-ant-two' }] as const;
  assert.equal(duplicateRow(keys, 'sk-ant-two', null), 2);
  assert.equal(duplicateRow(keys, 'sk-ant-two', 'anthropic'), null);
  assert.equal(duplicateRow(keys, 'AIza-one', 'anthropic'), 1);
  assert.equal(duplicateRow(keys, 'AIza-three', null), null);
});
