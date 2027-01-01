import type { GroupId, GroupStatus, HeldKeyView, JoinedGroup, LedGroup, Timestamp } from '@meng/domain';

const at = (n: number): Timestamp => n as Timestamp;
/** Test data shared by the tests of who pays: an AI kept at Meng that works, and one class seen by its lead and by a member. */
export const HELD: HeldKeyView = { provider: 'anthropic', model: 'claude-haiku-5-5', hint: 'Lm4q', createdAt: at(1), state: 'ready', pausedBy: null, trouble: null, restUntil: null, capMicroUsd: 10_000_000, spentMicroUsd: 1_840_000, lookups: 58 };
export const JOINED: JoinedGroup = { id: 'g1' as GroupId, name: 'Lớp 11A2', lead: 'Chị Hà', state: 'ready', uses: true, members: 5, perDay: 100, usedToday: 37, spentToday: false, joinedAt: at(1) };
export const LED: LedGroup = { id: 'g1' as GroupId, name: 'Lớp 11A2', lead: 'Chị Hà', size: 30, perDay: 100, state: 'ready', pausedBy: null, invite: { code: 'c', until: at(2) }, members: [], usedToday: 58, createdAt: at(1) };
export const groupOf = (status: Partial<GroupStatus>): GroupStatus => ({ led: null, joined: null, removed: null, ...status });
