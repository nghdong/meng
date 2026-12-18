import type { FeatureId } from '@meng/ui/whats-new';
import { FEATURES, OLDER, latestRelease, versionAbove } from '@meng/ui/whats-new';
import type { NewsLine } from './protocol.ts';

/** How Meng tells a reader what is new (the design approved by Đông, 18/12/2026). An update is silent: no tab, no notification, only a still red dot on the
 *  toolbar icon until the side panel opens once. The first `HINTS` lookups after it end with one line at the foot of the card, each naming one new thing the
 *  reader has not used; the side panel's bird says it at the foot of the list until "Có gì mới" is opened. A week after the last hint, a lookup may end with
 *  "Bạn có biết?" about one thing never used, at most once a week and once per thing. All of it stays on this device. */
export interface NewsState {
  /** The release whose features were last told, `null` before any. */
  release: string | null;
  /** That release's news was not opened yet: the dot on the side panel's ⋯, the "Mới" badge of its item, and the bird's line under the word list. */
  unseen: boolean;
  /** How many more lookups may end with a hint of the release. */
  hintsLeft: number;
  /** The dot on Meng's toolbar icon, until the side panel opens. Only a new release lights it, never a tip. */
  dot: boolean;
  /** When each thing was first used on this device. */
  used: Partial<Record<FeatureId, number>>;
  /** The things a "Bạn có biết?" was shown for. */
  tipped: FeatureId[];
  /** When Meng last spoke up, or was installed or updated: a tip waits `TIP_GAP_MS` after it. */
  quietSince: number;
}

export const HINTS = 3;
export const TIP_GAP_MS = 7 * 86_400_000;
export const NO_NEWS: NewsState = { release: null, unseen: false, hintsLeft: 0, dot: false, used: {}, tipped: [], quietSince: 0 };

const IDS = new Set<unknown>(Object.keys(FEATURES));
const isFeature = (value: unknown): value is FeatureId => IDS.has(value);

/** A stored state from any version: a field it lacks or cannot read takes its default, and a thing this version does not know is dropped. */
export function newsOf(stored: unknown): NewsState {
  const raw = (typeof stored === 'object' && stored !== null ? stored : {}) as Partial<Record<keyof NewsState, unknown>>;
  const count = (value: unknown, most: number): number => (typeof value === 'number' && Number.isInteger(value) ? Math.min(Math.max(value, 0), most) : 0);
  const used = typeof raw.used === 'object' && raw.used !== null
    ? Object.fromEntries(Object.entries(raw.used).filter(([id, at]) => isFeature(id) && typeof at === 'number')) as NewsState['used'] : {};
  return {
    release: typeof raw.release === 'string' ? raw.release : null,
    unseen: raw.unseen === true,
    hintsLeft: count(raw.hintsLeft, HINTS),
    dot: raw.dot === true,
    used,
    tipped: Array.isArray(raw.tipped) ? raw.tipped.filter(isFeature) : [],
    quietSince: typeof raw.quietSince === 'number' ? raw.quietSince : 0,
  };
}

/** Chrome installed or updated Meng. A fresh install is told nothing: everything is new to it, and the panel's "Có gì mới" is there when asked. An update to a
 *  version that brings a release the reader was not told about starts its hints and lights the dot. */
export function afterInstall(state: NewsState, reason: 'install' | 'update', now: number): NewsState {
  const latest = latestRelease().version;
  if (reason === 'install') return { ...state, release: latest, unseen: false, hintsLeft: 0, dot: false, quietSince: now };
  if (state.release !== null && !versionAbove(latest, state.release)) return state;
  return { ...state, release: latest, unseen: true, hintsLeft: HINTS, dot: true, quietSince: now };
}

/** The new things of the release the reader has not used, in the order the release lists them. */
export const untried = (state: NewsState): FeatureId[] => latestRelease().features.filter((id) => state.used[id] === undefined);

/** The line a lookup that just ended well may show, and the state once it shows. Nothing while the side panel is open in that window, where the bird already
 *  says it: one place speaks at a time. */
export function lineFor(state: NewsState, now: number, panelOpen: boolean): { line: NewsLine | null; state: NewsState } {
  if (panelOpen) return { line: null, state };
  if (state.unseen && state.hintsLeft > 0) {
    const all = latestRelease().features;
    const shown = HINTS - state.hintsLeft;
    const feature = all.map((_, i) => all[(shown + i) % all.length]!).find((id) => state.used[id] === undefined);
    if (feature === undefined) return { line: null, state: { ...state, hintsLeft: 0 } };
    return { line: { kind: 'new', feature }, state: { ...state, hintsLeft: state.hintsLeft - 1, quietSince: now } };
  }
  if (now - state.quietSince < TIP_GAP_MS) return { line: null, state };
  const feature = [...latestRelease().features, ...OLDER].find((id) => FEATURES[id].tip !== null && state.used[id] === undefined && !state.tipped.includes(id));
  if (feature === undefined) return { line: null, state };
  return { line: { kind: 'tip', feature }, state: { ...state, tipped: [...state.tipped, feature], quietSince: now } };
}

/** × on the card's line: the card stops hinting. The panel keeps "Có gì mới" in its menu. */
export const quiet = (state: NewsState, now: number): NewsState => ({ ...state, hintsLeft: 0, quietSince: now });
/** "Có gì mới" opened, or × on the bird's line in the panel: everything that waits on it goes quiet. */
export const seen = (state: NewsState, now: number): NewsState => ({ ...state, unseen: false, hintsLeft: 0, dot: false, quietSince: now });
/** The side panel opened: the toolbar dot has done its job. */
export const panelOpened = (state: NewsState): NewsState => (state.dot ? { ...state, dot: false } : state);
export const used = (state: NewsState, feature: FeatureId, now: number): NewsState =>
  (state.used[feature] !== undefined ? state : { ...state, used: { ...state.used, [feature]: now } });
