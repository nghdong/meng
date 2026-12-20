import type { QuickWake } from '../protocol.ts';
import { readQuickPlaces, writeQuickPlace } from '../storage.ts';

/** The quick lookup window: small, like a search box, with room for a word card or a translated sentence. */
export const QUICK_SIZE = { width: 480, height: 560 } as const;
/** The smallest the reader may make it: the box and a word card still fit. */
export const QUICK_MIN = { width: 400, height: 480 } as const;
export interface Bounds { left: number; top: number; width: number; height: number }
/** One screen of the layout, as `chrome.system.display` gives it: the whole screen, and the part of it windows may use (no menu bar, no dock). */
export interface Screen { bounds: Bounds; workArea: Bounds }

/** A name for the way screens are plugged in and arranged right now: plugging in a screen, or laying them out again, is another layout with its own place. */
export const layoutKey = (screens: readonly Pick<Screen, 'bounds'>[]): string =>
  screens.map(({ bounds: { left, top, width, height } }) => `${left},${top},${width}x${height}`).sort().join('|');
const overlap = (a: Bounds, b: Bounds): number =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
/** The place kept for this layout, no smaller than `QUICK_MIN`, if most of it lies on one screen; null otherwise, as after a change of resolution, so the
 *  window opens over Chrome and the place kept waits for the screens to come back as they were. */
export function keptPlace(kept: Bounds | undefined, screens: readonly Screen[]): Bounds | null {
  if (kept === undefined) return null;
  const place = { left: kept.left, top: kept.top, width: Math.max(QUICK_MIN.width, kept.width), height: Math.max(QUICK_MIN.height, kept.height) };
  return screens.some(({ workArea }) => overlap(place, workArea) * 2 >= place.width * place.height) ? place : null;
}
/** The bounds of a window Chrome reports, when it is a normal window with all four. */
export function boundsOf(window: { left?: number; top?: number; width?: number; height?: number; state?: string }): Bounds | null {
  const { left, top, width, height, state } = window;
  if (state !== undefined && state !== 'normal') return null;
  return left === undefined || top === undefined || width === undefined || height === undefined ? null : { left, top, width, height };
}

/** Over the Chrome window used last, centred and a third of the way down, so the eye finds it where it already looks.
 *  Null when that window is unknown or minimized: Chrome then picks the place. */
export function quickPlace(last: Partial<Bounds> & { state?: string } | null): Bounds | null {
  if (last === null || last.state === 'minimized') return null;
  const { left, top, width, height } = last;
  if (left === undefined || top === undefined || width === undefined || height === undefined) return null;
  return {
    left: Math.round(left + (width - QUICK_SIZE.width) / 2), top: Math.round(top + Math.max(0, height - QUICK_SIZE.height) / 3),
    width: QUICK_SIZE.width, height: QUICK_SIZE.height,
  };
}

/** One quick window at a time: the command opens it, or brings the open one to the front and tells it to start over.
 *  `getContexts` finds it without the `tabs` permission. */
export async function openQuick(): Promise<void> {
  const url = chrome.runtime.getURL('quick.html');
  const [open] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] }).catch(() => []);
  if (open !== undefined && open.windowId !== -1) {
    await chrome.windows.update(open.windowId, { focused: true });
    chrome.runtime.sendMessage({ type: 'quick_wake' } satisfies QuickWake).catch(() => {});
    return;
  }
  const screens = await chrome.system.display.getInfo().catch(() => null);
  const kept = screens === null ? null : keptPlace((await readQuickPlaces())[layoutKey(screens)], screens);
  const place = kept ?? quickPlace(await chrome.windows.getLastFocused().catch(() => null));
  const window = { url, type: 'popup', focused: true, ...QUICK_SIZE } as const;
  settling = Date.now() + OPEN_SETTLE_MS;
  // Chrome refuses bounds that lie mostly off the screen, as a window dragged half out of view gives.
  if (place !== null && await chrome.windows.create({ ...window, ...place }).then(() => true, () => false)) return;
  await chrome.windows.create(window);
}

/** For a moment after the window opens, and after the screens change, a move is Chrome's or the system's, not the reader's: macOS and Windows carry a window
 *  off a screen that was unplugged. */
const OPEN_SETTLE_MS = 1000;
const LAYOUT_SETTLE_MS = 3000;
let settling = 0;
/** The reader moved or resized the quick window: its place is kept for the screen layout of the moment. A window made smaller than `QUICK_MIN` grows back
 *  to it, and that resize is kept in turn. Registered when the service worker starts, so a move wakes it. */
export function watchQuick(): void {
  chrome.system.display.onDisplayChanged.addListener(() => { settling = Date.now() + LAYOUT_SETTLE_MS; });
  chrome.windows.onBoundsChanged.addListener((moved) => {
    if (moved.type !== 'popup' || moved.id === undefined || Date.now() < settling) return;
    const bounds = boundsOf(moved);
    if (bounds === null) return;
    const id = moved.id;
    void (async () => {
      const [open] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [chrome.runtime.getURL('quick.html')] }).catch(() => []);
      if (open?.windowId !== id) return;
      if (bounds.width < QUICK_MIN.width || bounds.height < QUICK_MIN.height) {
        await chrome.windows.update(id, { width: Math.max(QUICK_MIN.width, bounds.width), height: Math.max(QUICK_MIN.height, bounds.height) });
        return;
      }
      const screens = await chrome.system.display.getInfo();
      await writeQuickPlace(layoutKey(screens), bounds);
    })().catch(() => {});
  });
}
