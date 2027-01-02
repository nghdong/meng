import type { GroupStatus, HeldKeyStatus, HeldKeyView, JoinedGroup } from '@meng/domain';
import { HELD_KEY } from '@meng/domain';
import type { MascotPose } from '@meng/ui/components/mascot';
import type { MessageKey } from '@meng/ui/i18n';
import type { Hero } from './options-state.ts';
import type { Kept } from './payers.tsx';

/** A server that keeps no keys has neither route. Its `api.features` is not asked: the stored config may be from before the server had them. */
const unlessMissing = (error: unknown): null => {
  if ((error as { code?: unknown } | null)?.code === 'not_found') return null;
  throw error;
};
/** Null when the server did not say: the page must not name Meng as the payer then. */
export const readKept = (ask: { held(): Promise<HeldKeyStatus>; group(): Promise<GroupStatus> }): Promise<Kept | null> =>
  Promise.all([ask.held().then(({ key }) => key).catch(unlessMissing), ask.group().catch(unlessMissing)]).then(([held, group]) => ({ held, group }), () => null);

/** What can pay for a lookup, in the order Meng uses it: the keys on this device, the account's own AI kept at Meng, the AI of its group, Meng's lookups. */
export type LaneId = 'device' | 'held' | 'group' | 'meng';
export type LaneState = 'use' | 'keep' | 'out' | 'paused' | 'resting' | 'capped' | 'off' | 'fix';
/** `open`: the lane that pays now, drawn with its number. The others are one row each. */
export interface Lane { id: LaneId; state: LaneState; open: boolean }

/** Why the account's own AI at Meng does not pay, as the status card tells it. `fix`: the button that opens the key on the web, when its owner can do something. */
export interface HeldStory { title: MessageKey; why: MessageKey; fix: MessageKey | null }
const TROUBLES: Readonly<Record<string, MessageKey>> = { no_credit: 'options.held.why.no_credit', key_rejected: 'options.held.why.key_rejected' };
export function heldStory(held: HeldKeyView): HeldStory | null {
  switch (held.state) {
    case 'ready': return null;
    case 'capped': return { title: 'options.held.capped', why: 'options.held.why.capped', fix: held.capMicroUsd < Math.max(...HELD_KEY.caps) ? 'options.held.raise' : null };
    case 'day_full': return { title: 'options.held.dayFull', why: 'options.held.why.dayFull', fix: null };
    case 'paused': return { title: 'options.held.paused', why: held.pausedBy === 'owner' ? 'options.held.why.paused' : 'options.held.why.operator', fix: 'options.held.resume' };
    case 'stopped': return { title: 'options.held.paused', why: 'options.held.why.stopped', fix: null };
    default: return { title: 'options.held.resting', why: Object.hasOwn(TROUBLES, held.trouble ?? '') ? TROUBLES[held.trouble!]! : 'options.held.why.other', fix: 'options.held.fix' };
  }
}
const heldLane = (held: HeldKeyView): LaneState =>
  held.state === 'ready' ? 'keep' : held.state === 'capped' ? 'capped' : held.state === 'day_full' ? 'out' : held.state === 'paused' || held.state === 'stopped' ? 'paused' : 'resting';
/** As the server reads a group for its member, and as the page "Nhóm" of the webapp says it. */
const groupLane = (joined: JoinedGroup): LaneState =>
  !joined.uses ? 'off' : joined.state === 'paused' ? 'paused' : joined.state !== 'ready' ? 'resting' : joined.spentToday || joined.usedToday >= joined.perDay ? 'out' : 'keep';

/** What the status card says over the lanes. 'hero': what it says to everyone (`heroOf`), for an account whose AI at Meng and group change nothing of it. */
export type PayersStory = 'hero' | 'device' | 'held' | 'held_first' | 'group' | 'group_for_held' | 'held_down' | 'group_out' | 'group_paused' | 'group_resting' | 'all_out' | 'held_all_out';
export interface Payers { lanes: Lane[]; story: PayersStory; pose: MascotPose; held: HeldStory | null }

/** The lanes of the status card, or null for a person with no AI at Meng and no group: their card stays as it is for everyone. */
export function payersOf({ hero, keys, held, group }: { hero: Hero; keys: readonly unknown[]; held: HeldKeyView | null; group: GroupStatus | null }): Payers | null {
  const joined = group?.joined ?? null;
  if ((held === null && joined === null && (group?.led ?? null) === null) || hero.kind === 'expired' || hero.kind === 'unknown') return null;
  const lanes: Lane[] = [
    ...(keys.length > 0 ? [{ id: 'device' as const, state: hero.kind === 'fault' ? 'fix' as const : 'keep' as const, open: false }] : []),
    ...(held === null ? [] : [{ id: 'held' as const, state: heldLane(held), open: false }]),
    ...(joined === null ? [] : [{ id: 'group' as const, state: groupLane(joined), open: false }]),
    ...(hero.fund === null ? [] : [{ id: 'meng' as const, state: hero.left === 0 ? 'out' as const : 'keep' as const, open: false }]),
  ];
  // The keys on this device go first and hand nothing on by themselves, so they stay open when they fail too.
  const paying = lanes.find((lane) => lane.id === 'device' || lane.state === 'keep') ?? null;
  if (paying !== null) {
    paying.open = true;
    if (paying.state === 'keep') paying.state = 'use';
  }
  const down = held === null ? null : heldStory(held);
  const said = (story: PayersStory, pose: MascotPose): Payers => ({ lanes, story, pose, held: down });
  switch (paying?.id) {
    case 'device': return hero.kind === 'own' && (held !== null || joined !== null) ? said('device', hero.pose) : said('hero', hero.pose);
    case 'held': return said(joined === null ? 'held' : 'held_first', 'happy');
    case 'group': return said(down === null ? 'group' : 'group_for_held', 'happy');
    case 'meng': {
      if (down !== null) return said('held_down', held!.state === 'resting' ? 'think' : 'normal');
      const state = lanes.find((lane) => lane.id === 'group')?.state;
      if (state === 'out') return said('group_out', 'happy');
      return state === 'paused' ? said('group_paused', 'normal') : state === 'resting' ? said('group_resting', 'normal') : said('hero', hero.pose);
    }
    case undefined: {
      if (hero.fund === null) return said('hero', hero.pose);
      if (down !== null) return said('held_all_out', 'sleep');
      return lanes.some((lane) => lane.id === 'group' && lane.state === 'out') ? said('all_out', 'sleep') : said('hero', hero.pose);
    }
  }
}
