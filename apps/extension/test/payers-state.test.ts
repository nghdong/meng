import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Me, Timestamp } from '@meng/domain';
import { heroOf } from '../src/pages/options-state.ts';
import type { LaneId, LaneState } from '../src/pages/payers-state.ts';
import { heldStory, payersOf, readKept } from '../src/pages/payers-state.ts';
import { HELD, JOINED, LED, groupOf } from './payers-kit.ts';

const user = (used: number): Me => ({ principal: { kind: 'user', email: 'linh@example.test' }, funds: [{ owner: 'personal', used, limit: 1000, resetsAt: 1 as Timestamp }] });
const KEY = { id: 'google', provider: 'google' } as const;
const SPENT = { ...JOINED, usedToday: 100 };
type Input = Partial<Omit<Parameters<typeof payersOf>[0], 'hero'>> & { used?: number; fault?: boolean; session?: 'active' | 'expired' };
const shown = ({ used = 38, fault = false, session = 'active', keys = [], held = null, group = null }: Input) => {
  const hero = heroOf({ session, keys: keys as (typeof KEY)[], faults: new Set(fault ? ['google'] : []), me: session === 'expired' ? null : user(used) });
  return payersOf({ hero, keys, held, group });
};
/** The lanes as 'id:state', the open one in capitals, then the story. */
const told = (input: Input): string[] => {
  const payers = shown(input);
  assert.ok(payers !== null);
  assert.ok(payers.lanes.filter((lane) => lane.open).length <= 1);
  return [...payers.lanes.map(({ id, state, open }: { id: LaneId; state: LaneState; open: boolean }) => (open ? `${id}:${state}`.toUpperCase() : `${id}:${state}`)), payers.story];
};

test('a person with no AI at Meng and no group sees the status card as before, and so does one whose session ended', () => {
  assert.equal(shown({}), null);
  assert.equal(shown({ group: groupOf({}) }), null);
  assert.equal(shown({ group: groupOf({ removed: { name: 'Lớp 11A2', lead: 'Chị Hà' } }) }), null);
  assert.equal(shown({ keys: [KEY], group: groupOf({}) }), null);
  assert.equal(shown({ held: HELD, session: 'expired' }), null);
});

test('the lane that pays now is open, in the order the server uses them: own AI at Meng, the group\'s, Meng\'s lookups', () => {
  assert.deepEqual(told({ held: HELD }), ['HELD:USE', 'meng:keep', 'held']);
  assert.deepEqual(told({ held: HELD, group: groupOf({ led: LED }) }), ['HELD:USE', 'meng:keep', 'held'], 'the group of a lead is no lane of its own');
  assert.deepEqual(told({ held: HELD, group: groupOf({ joined: JOINED }) }), ['HELD:USE', 'group:keep', 'meng:keep', 'held_first']);
  assert.deepEqual(told({ group: groupOf({ joined: JOINED }) }), ['GROUP:USE', 'meng:keep', 'group']);
});

test('a group that does not pay leaves Meng\'s lookups open and says why; one the member turned off says nothing', () => {
  assert.deepEqual(told({ group: groupOf({ joined: SPENT }) }), ['group:out', 'MENG:USE', 'group_out']);
  assert.deepEqual(told({ group: groupOf({ joined: { ...JOINED, spentToday: true } }) }), ['group:out', 'MENG:USE', 'group_out']);
  assert.deepEqual(told({ group: groupOf({ joined: { ...JOINED, state: 'paused' } }) }), ['group:paused', 'MENG:USE', 'group_paused']);
  assert.deepEqual(told({ group: groupOf({ joined: { ...JOINED, state: 'resting' } }) }), ['group:resting', 'MENG:USE', 'group_resting']);
  assert.deepEqual(told({ group: groupOf({ joined: { ...JOINED, state: 'a_state_of_a_newer_server' } }) }), ['group:resting', 'MENG:USE', 'group_resting']);
  assert.deepEqual(told({ group: groupOf({ joined: { ...JOINED, uses: false } }) }), ['group:off', 'MENG:USE', 'hero']);
});

test('an own AI that stopped says why, whoever pays instead', () => {
  const resting = { ...HELD, state: 'resting', trouble: 'no_credit' } as const;
  assert.deepEqual(told({ held: resting, group: groupOf({ led: LED }) }), ['held:resting', 'MENG:USE', 'held_down']);
  assert.deepEqual(told({ held: resting, group: groupOf({ joined: JOINED }) }), ['held:resting', 'GROUP:USE', 'meng:keep', 'group_for_held']);
  assert.deepEqual(told({ held: { ...HELD, state: 'capped' } }), ['held:capped', 'MENG:USE', 'held_down']);
  assert.deepEqual(told({ held: { ...HELD, state: 'day_full' } }), ['held:out', 'MENG:USE', 'held_down']);
  assert.deepEqual(told({ held: resting, used: 1000 }), ['held:resting', 'meng:out', 'held_all_out']);
});

test('nothing left anywhere opens no lane', () => {
  assert.deepEqual(told({ group: groupOf({ joined: SPENT }), used: 1000 }), ['group:out', 'meng:out', 'all_out']);
  assert.equal(shown({ group: groupOf({ joined: SPENT }), used: 1000 })?.pose, 'sleep');
});

test('a key on this device goes before all of them, and stays the open lane when it fails, because Meng asks before it goes on without it', () => {
  assert.deepEqual(told({ keys: [KEY], group: groupOf({ joined: JOINED }) }), ['DEVICE:USE', 'group:keep', 'meng:keep', 'device']);
  assert.deepEqual(told({ keys: [KEY], held: HELD }), ['DEVICE:USE', 'held:keep', 'meng:keep', 'device']);
  assert.deepEqual(told({ keys: [KEY], group: groupOf({ led: LED }) }), ['DEVICE:USE', 'meng:keep', 'hero'], 'a lead who deleted the key at Meng');
  assert.deepEqual(told({ keys: [KEY], fault: true, group: groupOf({ joined: JOINED }) }), ['DEVICE:FIX', 'group:keep', 'meng:keep', 'hero']);
});

test('the button to the web is there only when the owner can do something', () => {
  const fix = (held: Partial<typeof HELD>) => heldStory({ ...HELD, ...held })?.fix;
  assert.equal(fix({ state: 'resting', trouble: 'key_rejected' }), 'options.held.fix');
  assert.equal(fix({ state: 'capped' }), 'options.held.raise');
  assert.equal(fix({ state: 'capped', capMicroUsd: 20_000_000 }), null, 'already the highest limit');
  assert.equal(fix({ state: 'paused', pausedBy: 'owner' }), 'options.held.resume');
  assert.equal(fix({ state: 'day_full' }), null);
  assert.equal(fix({ state: 'stopped' }), null);
  assert.equal(heldStory(HELD), null);
  assert.equal(heldStory({ ...HELD, state: 'resting', trouble: 'toString' })?.why, 'options.held.why.other', 'a trouble of a newer server');
});

test('a server that keeps no keys holds neither, and one that fails to answer is not read as "no group"', async () => {
  const says = <T>(value: T) => async (): Promise<T> => value;
  const fails = (code: string) => async (): Promise<never> => { throw { code, message: '' }; };
  const held = says({ accepting: 'open', key: HELD, offers: [], backupDays: 14 });
  const group = says(groupOf({ joined: JOINED }));
  assert.deepEqual(await readKept({ held, group }), { held: HELD, group: groupOf({ joined: JOINED }) });
  assert.deepEqual(await readKept({ held: fails('not_found'), group: fails('not_found') }), { held: null, group: null });
  for (const code of ['offline', 'internal', 'rate_limited']) {
    assert.equal(await readKept({ held, group: fails(code) }), null, code);
    assert.equal(await readKept({ held: fails(code), group }), null, code);
  }
});
