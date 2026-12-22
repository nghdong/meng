import { randomInt, randomUUID } from 'node:crypto';
import type { FundKey, GroupChange, GroupDraft, GroupId, GroupInvite, GroupJoin, GroupState, GroupStatus, MemberId, MengError, QuotaKey, Timestamp, UserId } from '@meng/domain';
import { GROUP, cleanName, maskEmail } from '@meng/domain';
import type { Account } from './accounts.ts';
import { dayOf, groupFund, memberFund } from './billing.ts';
import type { HeldKey } from './held.ts';
import { heldKeyView } from './held.ts';
import type { Reads, Tx } from './store.ts';

/** People who look words up with the key their lead keeps at Meng. Like the key, it is no synced entity. */
export interface KeyGroup {
  id: GroupId; lead: UserId; name: string; leadName: string; size: number; perDay: number; pausedBy: 'owner' | 'operator' | null;
  code: string; codeUntil: Timestamp; createdAt: Timestamp;
}
/** `removedAt`: the lead took this person out. The row stays until they put the note away or join another group, and gives them nothing. */
export interface Membership { id: MemberId; user: UserId; group: GroupId; name: string; uses: boolean; joinedAt: Timestamp; removedAt: Timestamp | null }

interface GroupLookups {
  group(id: GroupId): KeyGroup | null;
  ledGroup(lead: UserId): KeyGroup | null;
  invitedGroup(code: string): KeyGroup | null;
  membership(user: UserId): Membership | null;
  /** Those removed are not counted. */
  memberCount(group: GroupId): number;
}
export interface GroupsTx extends GroupLookups {
  add(group: KeyGroup): void;
  change(id: GroupId, to: Pick<KeyGroup, 'size' | 'perDay' | 'pausedBy' | 'code' | 'codeUntil'>): void;
  delete(id: GroupId): void;
  /** Replaces the row of this person, in whatever group it was. */
  putMember(member: Membership): void;
  dropMember(user: UserId): void;
  /** The person behind a `MemberId`, only within this group. */
  memberById(group: GroupId, id: MemberId): Membership | null;
  /** By `QuotaKey`, so it stands after the lead deletes the group, or the account and signs in again. */
  block(lead: QuotaKey, group: GroupId): void;
  isBlocked(lead: QuotaKey): boolean;
  /** False when no block names this group. */
  unblock(group: GroupId): boolean;
}
export interface GroupReads extends GroupLookups {
  /** Oldest first, at most the largest of `GROUP.sizes`. */
  groupMembers(group: GroupId): Array<Membership & { email: string | null; quota: QuotaKey }>;
  used(key: FundKey): number;
  /** For the operator, a page of at most `BATCH.page`. */
  groups(after: GroupId | null, limit: number): Array<KeyGroup & { email: string | null; members: number }>;
  /** Groups that are gone while the block on their lead stands, a page of at most `BATCH.page`. */
  blockedGone(after: GroupId | null, limit: number): GroupId[];
}

const problem = (code: MengError['code'], message: string): MengError => ({ code, message });
export const groupErrors = {
  none: problem('not_found', 'this account leads no group'),
  notIn: problem('not_found', 'this account is in no group'),
  noMember: problem('not_found', 'no such member in this group'),
  noKey: problem('no_held_key', 'send a key to Meng first'),
  expired: problem('invite_expired', 'this invite does not work any more'),
  full: problem('group_full', 'the group has as many members as its lead allows'),
  leads: problem('leads_group', 'this account already leads a group'),
  blocked: problem('group_blocked', 'the operator stopped a group of this person'),
  elsewhere: problem('in_other_group', 'this account is already in a group'),
  unauthenticated: problem('unauthenticated', 'this account no longer exists'),
} as const;
const invalid = (message: string): MengError => problem('invalid_request', message);

const CODE_LETTERS = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const letters = (count: number): string => Array.from({ length: count }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
const newInvite = (now: Timestamp): Pick<KeyGroup, 'code' | 'codeUntil'> => ({ code: `${letters(5)}-${letters(5)}`, codeUntil: (now + GROUP.inviteMs) as Timestamp });

const nameOf = (text: string, field: string): string => {
  const clean = cleanName(text);
  if (clean === null) throw invalid(`${field}: expected a name of 1 to ${GROUP.nameLength} characters`);
  return clean;
};
const choice = (value: number, from: readonly number[], field: string): number => {
  if (!from.includes(value)) throw invalid(`${field}: not one of the choices`);
  return value;
};
const led = (tx: Tx, lead: UserId): KeyGroup => {
  const group = tx.groups.ledGroup(lead);
  if (group === null) throw groupErrors.none;
  return group;
};

export function createGroup(tx: Tx, lead: UserId, draft: GroupDraft, now: Timestamp): void {
  const group: KeyGroup = {
    id: randomUUID() as string as GroupId, lead, name: nameOf(draft.name, 'name'), leadName: nameOf(draft.lead, 'lead'), size: choice(draft.size, GROUP.sizes, 'size'),
    perDay: choice(draft.perDay, GROUP.perDay, 'perDay'), pausedBy: null, ...newInvite(now), createdAt: now,
  };
  const account = tx.accounts.account(lead);
  if (account === null) throw groupErrors.unauthenticated;
  if (tx.groups.ledGroup(lead) !== null) throw groupErrors.leads;
  if (tx.groups.isBlocked(account.quota)) throw groupErrors.blocked;
  const member = tx.groups.membership(lead);
  if (member !== null && member.removedAt === null) throw groupErrors.elsewhere;
  if (tx.held.key(lead) === null) throw groupErrors.noKey;
  tx.groups.dropMember(lead);
  tx.groups.add(group);
}
/** A smaller size keeps everyone who is in. It only closes the door. What the operator paused, the lead cannot start. */
export function changeGroup(tx: Tx, lead: UserId, { paused, size, perDay }: GroupChange): void {
  const group = led(tx, lead);
  tx.groups.change(group.id, {
    ...group, pausedBy: group.pausedBy === 'operator' || paused === undefined ? group.pausedBy : paused ? 'owner' : null,
    size: size === undefined ? group.size : choice(size, GROUP.sizes, 'size'), perDay: perDay === undefined ? group.perDay : choice(perDay, GROUP.perDay, 'perDay'),
  });
}
/** The old code stops at once. Those who are in stay in. */
export function renewInvite(tx: Tx, lead: UserId, now: Timestamp): void {
  const group = led(tx, lead);
  tx.groups.change(group.id, { ...group, ...newInvite(now) });
}
/** The invite changes too, or the person taken out could walk back in with it. */
export function removeMember(tx: Tx, lead: UserId, id: MemberId, now: Timestamp): void {
  const member = tx.groups.memberById(led(tx, lead).id, id);
  if (member === null || member.removedAt !== null) throw groupErrors.noMember;
  tx.groups.putMember({ ...member, removedAt: now });
  renewInvite(tx, lead, now);
}
/** For the operator, after a report: also keeps the lead from starting another group. False when there is no such group. */
export function stopGroup(tx: Tx, id: GroupId): boolean {
  const group = tx.groups.group(id);
  const lead = group === null ? null : tx.accounts.account(group.lead);
  if (group === null || lead === null) return false;
  tx.groups.change(id, { ...group, pausedBy: 'operator' });
  tx.groups.block(lead.quota, id);
  return true;
}
/** Works on a group that is gone too, to let its lead start another. False when nothing by this id was stopped. */
export function resumeGroup(tx: Tx, id: GroupId): boolean {
  const group = tx.groups.group(id);
  if (group?.pausedBy === 'operator') tx.groups.change(id, { ...group, pausedBy: null });
  return tx.groups.unblock(id);
}
export function deleteGroup(tx: Tx, lead: UserId): void {
  tx.groups.delete(led(tx, lead).id);
}

/** An invite to a group the operator paused does not work: the group may be the reason of a report. */
const opens = (group: KeyGroup | null, now: Timestamp): group is KeyGroup => group !== null && group.codeUntil > now && group.pausedBy !== 'operator';
export function joinGroup(tx: Tx, user: UserId, join: GroupJoin, now: Timestamp): void {
  const name = nameOf(join.name, 'name');
  if (tx.accounts.account(user) === null) throw groupErrors.unauthenticated;
  const group = tx.groups.invitedGroup(join.code);
  if (!opens(group, now)) throw groupErrors.expired;
  if (tx.groups.ledGroup(user) !== null) throw groupErrors.leads;
  const member = tx.groups.membership(user);
  if (member !== null && member.removedAt === null) {
    if (member.group === group.id) return;
    if (!join.leave) throw groupErrors.elsewhere;
  }
  if (tx.groups.memberCount(group.id) >= group.size) throw groupErrors.full;
  tx.groups.putMember({ id: randomUUID() as string as MemberId, user, group: group.id, name, uses: true, joinedAt: now, removedAt: null });
}
/** Also puts away the note of a person who was taken out. */
export function leaveGroup(tx: Tx, user: UserId): void {
  tx.groups.dropMember(user);
}
export function turnGroup(tx: Tx, user: UserId, uses: boolean): void {
  const member = tx.groups.membership(user);
  if (member === null || member.removedAt !== null) throw groupErrors.notIn;
  tx.groups.putMember({ ...member, uses });
}

export function groupInvite(read: Reads, code: string, now: Timestamp): GroupInvite {
  const group = read.invitedGroup(code);
  if (!opens(group, now)) throw groupErrors.expired;
  return { id: group.id, name: group.name, lead: group.leadName, size: group.size, perDay: group.perDay, full: read.memberCount(group.id) >= group.size };
}

/** `stopped`: the operator stopped every held key. */
export function groupStatus(read: Reads, account: Account, stopped: boolean, now: Timestamp): GroupStatus {
  const nothing: GroupStatus = { led: null, joined: null, removed: null };
  const day = dayOf(now);
  const usedBy = (group: KeyGroup): number => read.used({ owner: groupFund(group.id), period: day });
  const stateOf = (group: KeyGroup): GroupState => (group.pausedBy !== null ? 'paused' : keyWorks(read, read.heldKey(group.lead), group.lead, stopped, now) ? 'ready' : 'resting');

  const group = read.ledGroup(account.user);
  if (group !== null) {
    const members = read.groupMembers(group.id).map(({ id, name, email, joinedAt, quota }) => ({
      id, name, email: email === null ? null : maskEmail(email), joinedAt, usedToday: read.used({ owner: memberFund(group.id, quota), period: day }),
    }));
    return {
      ...nothing,
      led: {
        id: group.id, name: group.name, lead: group.leadName, size: group.size, perDay: group.perDay, state: stateOf(group), pausedBy: group.pausedBy,
        invite: { code: group.code, until: group.codeUntil }, members, usedToday: usedBy(group), createdAt: group.createdAt,
      },
    };
  }
  const member = read.membership(account.user);
  const joined = member === null ? null : read.group(member.group);
  if (member === null || joined === null) return nothing;
  if (member.removedAt !== null) return { ...nothing, removed: { name: joined.name, lead: joined.leadName } };
  return {
    ...nothing,
    joined: {
      id: joined.id, name: joined.name, lead: joined.leadName, state: stateOf(joined), uses: member.uses, members: read.memberCount(joined.id), perDay: joined.perDay,
      usedToday: read.used({ owner: memberFund(joined.id, account.quota), period: day }), spentToday: usedBy(joined) >= joined.size * joined.perDay, joinedAt: member.joinedAt,
    },
  };
}
function keyWorks(read: Reads, key: HeldKey | null, lead: UserId, stopped: boolean, now: Timestamp): boolean {
  const account = read.account(lead);
  return key !== null && account !== null && heldKeyView(key, read.heldSpend(account.quota, now), stopped, now).state === 'ready';
}
