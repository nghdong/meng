import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Me, Timestamp } from '@meng/domain';
import { heroOf, moveFirst, showsKeyTile } from '../src/pages/options-state.ts';

const guest = (used: number): Me => ({ principal: { kind: 'guest' }, funds: [{ owner: 'guest', used, limit: 30, resetsAt: null }] });
const user = (used: number): Me => ({ principal: { kind: 'user', email: 'linh@example.test' }, funds: [{ owner: 'personal', used, limit: 1000, resetsAt: 1 as Timestamp }] });
const none = new Set<'google' | 'anthropic'>();

test('the status card says the most urgent thing: a refused key, an ended session, keys in use, then the free lookups left', () => {
  const kind = (input: Partial<Parameters<typeof heroOf>[0]>) => heroOf({ session: 'none', keys: [], faults: none, me: guest(12), ...input }).kind;
  assert.equal(kind({}), 'guest');
  assert.equal(kind({ me: guest(30) }), 'trial_out');
  assert.equal(kind({ session: 'active', me: user(37) }), 'user');
  assert.equal(kind({ session: 'active', me: user(1000) }), 'out');
  assert.equal(kind({ session: 'active', me: user(37), keys: ['google'] }), 'own');
  assert.equal(kind({ session: 'active', me: user(37), keys: ['google', 'anthropic'], faults: new Set(['anthropic']) }), 'fault');
  assert.equal(kind({ session: 'expired', me: null }), 'expired');
  assert.equal(kind({ session: 'expired', me: null, keys: ['google'], faults: new Set(['google']) }), 'fault');
  assert.equal(kind({ me: null }), 'unknown');
  assert.equal(kind({ me: { principal: { kind: 'guest' }, funds: [] } }), 'none', 'a server with no project quota keeps no fund');
});

test('the card counts from the fund of the person, never below zero, and the bird follows the state', () => {
  const hero = heroOf({ session: 'active', keys: [], faults: none, me: user(1003) });
  assert.deepEqual([hero.left, hero.fund?.owner, hero.pose], [0, 'personal', 'sleep']);
  assert.equal(heroOf({ session: 'none', keys: [], faults: none, me: guest(12) }).left, 18);
  assert.equal(heroOf({ session: 'active', keys: ['anthropic'], faults: new Set(['anthropic']), me: user(0) }).fault, 'anthropic');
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
  assert.equal(shows({ session: 'active', me: user(37), keys: ['google'] }), true);
});

test('"Move first" puts one key in front and keeps the order of the rest', () => {
  assert.deepEqual(moveFirst(['google', 'anthropic'], 'anthropic'), ['anthropic', 'google']);
  assert.deepEqual(moveFirst(['google', 'anthropic'], 'google'), ['google', 'anthropic']);
});
