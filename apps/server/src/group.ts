import type { Store, Tx } from '@meng/core';
import { changeGroup, createGroup, deleteGroup, groupErrors, groupInvite, groupStatus, joinGroup, leaveGroup, removeMember, renewInvite, turnGroup } from '@meng/core/group';
import type { GroupChange, GroupDraft, GroupInvite, GroupJoin, GroupStatus, MemberId, Timestamp, UserId } from '@meng/domain';
import type { ServerConfig } from './config.ts';

/** Every method that writes returns how things stand after it. */
export interface GroupRoutes {
  status(user: UserId): GroupStatus;
  create(user: UserId, draft: GroupDraft): GroupStatus;
  change(user: UserId, change: GroupChange): GroupStatus;
  renew(user: UserId): GroupStatus;
  remove(user: UserId, member: MemberId): GroupStatus;
  delete(user: UserId): GroupStatus;
  join(user: UserId, join: GroupJoin): GroupStatus;
  leave(user: UserId): GroupStatus;
  use(user: UserId, uses: boolean): GroupStatus;
  invite(code: string): GroupInvite;
}
export function groupRoutes(config: NonNullable<ServerConfig['held']>, store: Store, clock: { now(): Timestamp }): GroupRoutes {
  function status(user: UserId): GroupStatus {
    const account = store.read.account(user);
    if (account === null) throw groupErrors.unauthenticated;
    return groupStatus(store.read, account, config.mode === 'paused', clock.now());
  }
  const after = (user: UserId, work: (tx: Tx, now: Timestamp) => void): GroupStatus => {
    store.write((tx) => { work(tx, clock.now()); });
    return status(user);
  };
  return {
    status,
    create: (user, draft) => after(user, (tx, now) => createGroup(tx, user, draft, now)),
    change: (user, change) => after(user, (tx) => changeGroup(tx, user, change)),
    renew: (user) => after(user, (tx, now) => renewInvite(tx, user, now)),
    remove: (user, member) => after(user, (tx, now) => removeMember(tx, user, member, now)),
    delete: (user) => after(user, (tx) => deleteGroup(tx, user)),
    join: (user, join) => after(user, (tx, now) => joinGroup(tx, user, join, now)),
    leave: (user) => after(user, (tx) => leaveGroup(tx, user)),
    use: (user, uses) => after(user, (tx) => turnGroup(tx, user, uses)),
    invite: (code) => groupInvite(store.read, code, clock.now()),
  };
}
