import type { GroupId, Open, Timestamp } from './model.ts';

/** In `api.features` of `GET /v1/config` where a person can share the key they keep at Meng. */
export const GROUP_FEATURE = 'groups';
/** `sizes` and `perDay`: what a lead may choose: the most members, and the most lookups of one member in a UTC day. The whole group may make `size` times
 *  `perDay` lookups in a day. `inviteMs`: how long an invite code works. `usualPerDay`: a member's usual day, for the estimate the webapp shows. */
export const GROUP = {
  sizes: [10, 30, 50], defaultSize: 30, perDay: [50, 100, 200], defaultPerDay: 100, nameLength: 40, inviteMs: 7 * 24 * 60 * 60_000, usualPerDay: 20,
} as const;
export const INVITE_CODE = /^[2-9A-HJKMNP-TV-Z]{5}-[2-9A-HJKMNP-TV-Z]{5}$/;

type Brand<T, B extends string> = T & { readonly __brand: B };
/** Names a member to the lead. It says nothing about the account. */
export type MemberId = Brand<string, 'MemberId'>;

/** 'resting': the lead's key is refused, at its cap, deleted, or stopped by the operator. The members then use Meng's own lookups. */
export type GroupState = 'ready' | 'paused' | 'resting';
/** `name`: what the member typed when they joined. `email`: masked. */
export interface GroupMember { id: MemberId; name: string; email: string | null; joinedAt: Timestamp; usedToday: number }
/** A group as its lead sees it: counts, and never a word or a sentence that a member looked up. `members` holds at most the largest of `GROUP.sizes`. */
export interface LedGroup {
  id: GroupId; name: string; lead: string; size: number; perDay: number; state: Open<GroupState>; pausedBy: Open<'owner' | 'operator'> | null;
  invite: { code: string; until: Timestamp }; members: GroupMember[]; usedToday: number; createdAt: Timestamp;
}
/** A group as a member sees it. `uses`: whether their lookups go on the group's key. `spentToday`: the whole group reached its lookups for today. */
export interface JoinedGroup {
  id: GroupId; name: string; lead: string; state: Open<GroupState>; uses: boolean; members: number; perDay: number; usedToday: number; spentToday: boolean; joinedAt: Timestamp;
}
/** One group per person: they lead it, or they are in it. `removed`: the group whose lead took them out, until they put the note away. */
export interface GroupStatus { led: LedGroup | null; joined: JoinedGroup | null; removed: Pick<JoinedGroup, 'name' | 'lead'> | null }
/** What anyone with the link sees. */
export interface GroupInvite { id: GroupId; name: string; lead: string; size: number; perDay: number; full: boolean }

/** `lead`: the name members see. */
export interface GroupDraft { name: string; lead: string; size: number; perDay: number }
export interface GroupChange { paused?: boolean; size?: number; perDay?: number }
/** `leave`: leaves the group this person is in now. */
export interface GroupJoin { code: string; name: string; leave: boolean }

/** A name on one line with no invisible characters, which could hide or turn around what the reader sees. Null when nothing is left, or too much. */
export function cleanName(text: string): string | null {
  const clean = text.normalize('NFC').replace(/\s+/gu, ' ').replace(/\p{C}/gu, '').replace(/(\p{M}{2})\p{M}+/gu, '$1').trim();
  return clean === '' || [...clean].length > GROUP.nameLength ? null : clean;
}
/** `minhanh@gmail.com` becomes `mi***@gmail.com`: enough for a lead to tell who it is among people they know. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return '***';
  const kept = [...email.slice(0, at)];
  return `${kept.slice(0, kept.length > 3 ? 2 : 1).join('')}***${email.slice(at)}`;
}
