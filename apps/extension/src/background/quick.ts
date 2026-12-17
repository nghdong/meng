import type { QuickWake } from '../protocol.ts';

/** The quick lookup window: small, like a search box, with room for a word card or a translated sentence. */
export const QUICK_SIZE = { width: 480, height: 560 } as const;
export interface Bounds { left: number; top: number; width: number; height: number }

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
  const place = quickPlace(await chrome.windows.getLastFocused().catch(() => null));
  const window = { url, type: 'popup', focused: true, ...QUICK_SIZE } as const;
  // Chrome refuses bounds that lie mostly off the screen, as a window dragged half out of view gives.
  if (place !== null && await chrome.windows.create({ ...window, ...place }).then(() => true, () => false)) return;
  await chrome.windows.create(window);
}
