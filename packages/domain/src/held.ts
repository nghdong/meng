import type { Open, ProviderId, Timestamp } from './model.ts';

/** In `api.features` of `GET /v1/config` where the server keeps keys. */
export const HELD_KEY_FEATURE = 'held_key';

/** `caps`: the most Meng may spend with one held key in a UTC month, in micro USD, chosen by its owner. The amounts are Meng's own count, by the price table.
 *  `restMs`: how long a key the vendor refused stays unused. `lookupsPerDay`: rows one key may add to the ledger in a UTC day,
 *  more than the largest group makes.
 *  `lookupMicroUsd`: what a word lookup costs, for the estimates the webapp shows. `holdMicroUsd`: what a lookup counts for until its real cost is known, more
 *  than any lookup costs. */
export const HELD_KEY = {
  caps: [5_000_000, 10_000_000, 20_000_000], defaultCap: 10_000_000, restMs: 15 * 60_000, lookupsPerDay: 12_000, lookupMicroUsd: 600, holdMicroUsd: 4_000,
  secretLength: 256, hintLength: 4,
} as const;

/** Why a held key rests: the vendor said the key is wrong, or that its account has no money or limit left. */
export const HELD_TROUBLES = ['key_rejected', 'no_credit'] as const;
export type HeldTrouble = (typeof HELD_TROUBLES)[number];
/** 'ready': lookups use it. 'paused': see `pausedBy`. 'resting': the vendor refused it, and the first lookup after `restUntil` (null: the next one)
 *  tries it again. 'capped': the month's cap is reached.
 *  'day_full': it took `HELD_KEY.lookupsPerDay` lookups this UTC day. 'stopped': the operator stopped every held key. */
export type HeldKeyState = 'ready' | 'paused' | 'resting' | 'capped' | 'day_full' | 'stopped';
/** A key held at Meng as its owner sees it: never the key, only its last `HELD_KEY.hintLength` characters. The counts are of this UTC month. */
export interface HeldKeyView {
  provider: Open<ProviderId>; model: string; hint: string; createdAt: Timestamp; state: Open<HeldKeyState>; pausedBy: Open<'owner' | 'operator'> | null;
  trouble: Open<HeldTrouble> | null; restUntil: Timestamp | null; capMicroUsd: number; spentMicroUsd: number; lookups: number;
}
/** What is left of the month's cap, in micro USD, rounded down to the cent: a first lookup shows that it cost something. */
export const heldLeft = (held: Pick<HeldKeyView, 'capMicroUsd' | 'spentMicroUsd'>): number => Math.max(0, Math.floor((held.capMicroUsd - held.spentMicroUsd) / 10_000) * 10_000);
/** `accepting`: whether a key can be sent now. 'full': the instance holds as many keys as it may. 'closed': the operator takes no new ones.
 *  `offers`: the vendors and models a held key may use. `backupDays`: how long a backup keeps a deleted key, encrypted; null when the operator did not say. */
export interface HeldKeyStatus {
  accepting: Open<'open' | 'full' | 'closed'>; key: HeldKeyView | null; offers: Array<{ provider: Open<ProviderId>; models: string[] }>; backupDays: number | null;
}
/** `mine`: the sender says the key is theirs and has a spend limit at the vendor. */
export interface HeldKeyDeposit { provider: ProviderId; model: string; secret: string; capMicroUsd: number; mine: true }
export interface HeldKeyChange { paused?: boolean; capMicroUsd?: number }
/** `groups`: how many groups share a held key. */
export interface HeldKeyCounts { total: number; paused: number; resting: number; groups: number }

/** Why Meng does not ask the vendor about a text, or null. It names only the kinds Meng must never hold, wherever they stand in the text: an admin key opens
 *  the whole organization (`admin` from the Claude Console, `api01` from Claude Enterprise), and the tokens of a Claude subscription may not be used outside
 *  Anthropic's own apps. No prefix is required, because Anthropic adds kinds of keys: whether a key works is the vendor's answer (`ProviderAdapter.check`). */
export function heldSecretProblem(provider: ProviderId, secret: string): 'not_a_key' | 'wrong_kind' | null {
  switch (provider) {
    case 'anthropic':
      if (/sk-ant-(admin|api01|oat|ort|sid)/i.test(secret)) return 'wrong_kind';
      return /^[\x21-\x7e]{20,}$/.test(secret) && secret.length <= HELD_KEY.secretLength ? null : 'not_a_key';
    case 'google':
    case 'openai':
      return 'not_a_key';
  }
}
