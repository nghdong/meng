import type { PendingSummary } from '@meng/client';
import type { ByokChoice } from '@meng/client/extension';
import type { FundView, Me, ProviderId } from '@meng/domain';
import type { MascotPose } from '@meng/ui/components/mascot';

/** The vendors a person can hold a key for, in the order the page offers them: Gemini first, because it has a free tier. */
export const KEY_PROVIDERS = ['google', 'anthropic'] as const satisfies readonly ProviderId[];
export type KeyProvider = (typeof KEY_PROVIDERS)[number];
export const isKeyProvider = (value: unknown): value is KeyProvider => (KEY_PROVIDERS as readonly unknown[]).includes(value);

export const KEY_PAGES: Record<KeyProvider, string> = {
  google: 'https://aistudio.google.com/apikey',
  anthropic: 'https://console.anthropic.com/settings/keys',
};

/** A key the person saved, by the `id` of its `ByokChoice`, in the order Meng tries them. */
export interface SavedKey { id: string; provider: KeyProvider; key: string }
export const savedKeysOf = (byok: readonly ByokChoice[], held: Partial<Record<string, string>>): SavedKey[] =>
  byok.flatMap((choice) => {
    const key = held[choice.id];
    return isKeyProvider(choice.provider) && key !== undefined && key !== '' ? [{ id: choice.id, provider: choice.provider, key }] : [];
  });
/** The id of a new key: its provider's name while that is free, as a key saved when there was one per provider, else the first free numbered one. */
export const newKeyId = (provider: KeyProvider, taken: ReadonlySet<string>): string => {
  if (!taken.has(provider)) return provider;
  let n = 2;
  while (taken.has(`${provider}-${n}`)) n++;
  return `${provider}-${n}`;
};
/** The row, from 1, that already holds `draft` under another id than `id` (the key being edited), or null. A key saved twice would only be tried twice. */
export const duplicateRow = (keys: readonly SavedKey[], draft: string, id: string | null): number | null => {
  const at = keys.findIndex((one) => one.key === draft && one.id !== id);
  return at === -1 ? null : at + 1;
};

/** What the status card says, from the most urgent down: every key fails, an ended session, a key that fails while another one answers ('backup'),
 *  keys in use, then the free lookups. */
export type HeroKind = 'fault' | 'expired' | 'backup' | 'own' | 'none' | 'unknown' | 'out' | 'trial_out' | 'guest' | 'user';

/** `me`: null while it is not known, because the server did not answer or the session ended. */
export interface HeroInput {
  session: PendingSummary['session'];
  keys: ReadonlyArray<Pick<SavedKey, 'id' | 'provider'>>;
  /** The ids of the keys that fail. */
  faults: ReadonlySet<string>;
  me: Me | null;
}
export interface Hero {
  kind: HeroKind;
  /** The first key that fails, for 'fault' and 'backup': its provider and its row, from 1. */
  fault: KeyProvider | null;
  row: number | null;
  /** The fund the free tile shows. Null when the server keeps none for this person, or `me` is not known. */
  fund: FundView | null;
  left: number | null;
  pose: MascotPose;
}

const POSES: Record<HeroKind, MascotPose> = {
  fault: 'think', expired: 'think', backup: 'think', own: 'happy', none: 'normal', unknown: 'sleep', out: 'sleep', trial_out: 'sleep', guest: 'normal', user: 'happy',
};

export function heroOf({ session, keys, faults, me }: HeroInput): Hero {
  const owner = session === 'none' ? 'guest' : 'personal';
  const fund = me?.funds.find((one) => one.owner === owner) ?? null;
  const left = fund === null ? null : Math.max(0, fund.limit - fund.used);
  const at = keys.findIndex((key) => faults.has(key.id));
  const fault = keys[at]?.provider ?? null;
  const working = keys.some((key) => !faults.has(key.id));
  const kind: HeroKind = fault !== null && !working ? 'fault'
    : session === 'expired' ? 'expired'
    : fault !== null ? 'backup'
    : keys.length > 0 ? 'own'
    : me === null ? 'unknown'
    : fund === null ? 'none'
    : left === 0 ? (session === 'none' ? 'trial_out' : 'out')
    : session === 'none' ? 'guest' : 'user';
  return { kind, fault, row: at === -1 ? null : at + 1, fund, left, pose: POSES[kind] };
}

/**
 * Whether the status card shows the own-AI tile beside the free one. A newcomer with free lookups left sees only the free tile and a
 * one-line way in: the tile comes back once keys exist, or when the free lookups cannot serve them (used up, or none on this server).
 */
export const showsKeyTile = (hero: Hero, keys: readonly unknown[]): boolean =>
  keys.length > 0 || hero.kind === 'none' || hero.kind === 'out' || hero.kind === 'trial_out';

/** What a key of each vendor starts with, so a newcomer can tell they copied the right string. */
export const KEY_SHAPES: Record<KeyProvider, string> = { google: 'AIzaSy…', anthropic: 'sk-ant-…' };

/** The keys move as a list: `first` goes to the front, and the order of the others stays. */
export const moveFirst = <T>(keys: readonly T[], first: T): T[] => [first, ...keys.filter((key) => key !== first)];

/** Lookups on this device that have not reached the account yet. */
export const unsentOf = (summary: Pick<PendingSummary, 'drafts'>): number => summary.drafts.open + summary.drafts.ready;

export const maskOf = (key: string): string => `••••${key.slice(-4)}`;
