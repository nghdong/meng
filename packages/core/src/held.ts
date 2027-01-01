import { randomUUID } from 'node:crypto';
import type {
  Capture, HeldKeyChange, HeldKeyCounts, HeldKeyState, HeldKeyView, HeldTrouble, LookupKeys, MengError, Open, ProviderId, QuotaKey, Timestamp, UserId,
} from '@meng/domain';
import { HELD_KEY } from '@meng/domain';
import type { ExplainEvent } from '@meng/prompt';
import type { Tx } from './store.ts';

/** An AI key its owner sent to Meng. `sealed` is the ciphertext, which only a `KeySealer` opens. It is no synced entity: deleting it removes the row.
 *  `id` changes with each key sent, so what a running lookup learns about a key never lands on the one that replaced it.
 *  `fingerprint`: a keyed hash of the key, by which the server knows a key it already holds without opening any. */
export interface HeldKey {
  id: string; user: UserId; provider: Open<ProviderId>; model: string; sealed: Uint8Array; fingerprint: string; hint: string; capMicroUsd: number;
  pausedBy: 'owner' | 'operator' | null; trouble: HeldTrouble | null; restUntil: Timestamp | null; createdAt: Timestamp;
}
/** One key per account. */
export interface HeldTx {
  key(user: UserId): HeldKey | null;
  /** The account that keeps the key of this fingerprint. */
  ownerOf(fingerprint: string): UserId | null;
  count(): number;
  put(key: HeldKey): void;
  change(id: string, to: Pick<HeldKey, 'pausedBy' | 'capMicroUsd' | 'trouble' | 'restUntil'>): void;
  delete(user: UserId): void;
  /** Pauses every key in use as the operator. Returns how many. */
  pauseAll(): number;
}
export interface HeldReads {
  heldKey(user: UserId): HeldKey | null;
  /** What the held key of `owner` spent in the UTC month of `now`. `today`: its lookups of that UTC day. */
  heldSpend(owner: QuotaKey, now: Timestamp): HeldSpend;
  heldKeyCounts(now: Timestamp): HeldKeyCounts;
  /** The owners by email, a page of at most `BATCH.page`. An account with no email has null. */
  heldKeyOwners(after: UserId | null, limit: number): Array<{ user: UserId; email: string | null; hint: string; pausedBy: HeldKey['pausedBy']; createdAt: Timestamp }>;
}

export interface HeldSpend { microUsd: number; lookups: number; today: number }

/** Encrypts a key for one owner and vendor. A ciphertext moved to another row does not open. */
export interface KeySealer {
  seal(secret: string, owner: SealedFor): Promise<Uint8Array>;
  open(sealed: Uint8Array, owner: SealedFor): Promise<string>;
}
export interface SealedFor { user: UserId; provider: Open<ProviderId> }

export type HeldExplainPort = (request: { key: HeldKey; capture: Capture; keys: LookupKeys; signal: AbortSignal; maxTokens?: number }) => AsyncIterable<ExplainEvent>;
/** `takes`: whether this instance still offers the vendor and model a key was sent for. */
export interface HeldLane { explain: HeldExplainPort; takes(key: Pick<HeldKey, 'provider' | 'model'>): boolean }

export const heldErrors = {
  full: { code: 'held_keys_full', message: 'this server holds as many keys as it may' },
  taken: { code: 'held_key_taken', message: 'another account already keeps this key here' },
  closed: { code: 'held_keys_closed', message: 'this server takes no new keys now' },
  rejected: { code: 'held_key_rejected', message: 'the AI provider does not take this key' },
  missing: { code: 'not_found', message: 'this account has no key at Meng' },
  unauthenticated: { code: 'unauthenticated', message: 'this account no longer exists' },
} as const satisfies Record<string, MengError>;

/** Replaces the account's key, if it had one. A key is held for one account only, so one key cannot fill the server's room by itself.
 *  The month's spend belongs to the account, so a new key does not start it again. */
export function depositHeldKey(tx: Tx, key: Pick<HeldKey, 'user' | 'provider' | 'model' | 'sealed' | 'fingerprint' | 'hint' | 'capMicroUsd'>, max: number, now: Timestamp): void {
  if (tx.accounts.account(key.user) === null) throw heldErrors.unauthenticated;
  const owner = tx.held.ownerOf(key.fingerprint);
  if (owner !== null && owner !== key.user) throw heldErrors.taken;
  if (tx.held.key(key.user) === null && tx.held.count() >= max) throw heldErrors.full;
  tx.held.put({ ...key, id: randomUUID(), pausedBy: null, trouble: null, restUntil: null, createdAt: now });
}
/** Turning a key on again also ends its rest, so the owner who just added money does not wait. */
export function changeHeldKey(tx: Tx, user: UserId, { paused, capMicroUsd }: HeldKeyChange): void {
  const key = tx.held.key(user);
  if (key === null) throw heldErrors.missing;
  const resumed = paused === false ? { pausedBy: null, trouble: null, restUntil: null } : {};
  tx.held.change(key.id, { ...key, ...(paused === true ? { pausedBy: key.pausedBy ?? 'owner' } : resumed), capMicroUsd: capMicroUsd ?? key.capMicroUsd });
}

export const isResting = (key: Pick<HeldKey, 'restUntil'>, now: Timestamp): boolean => key.restUntil !== null && key.restUntil > now;
export function heldKeyView(key: HeldKey, spent: HeldSpend, stopped: boolean, now: Timestamp): HeldKeyView {
  const state: HeldKeyState = stopped ? 'stopped' : key.pausedBy !== null ? 'paused' : key.trouble !== null ? 'resting'
    : spent.microUsd + HELD_KEY.holdMicroUsd > key.capMicroUsd ? 'capped' : spent.today >= HELD_KEY.lookupsPerDay ? 'day_full' : 'ready';
  return {
    provider: key.provider, model: key.model, hint: key.hint, createdAt: key.createdAt, state, pausedBy: key.pausedBy, trouble: key.trouble,
    restUntil: isResting(key, now) ? key.restUntil : null, capMicroUsd: key.capMicroUsd, spentMicroUsd: spent.microUsd, lookups: spent.lookups,
  };
}
