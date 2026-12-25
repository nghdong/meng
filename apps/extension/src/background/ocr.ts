import type { OcrRead, OcrTarget, ShortcutNotice } from '../protocol.ts';
import { INTENT_MS } from '../protocol.ts';
import type { Sender } from './hub.ts';

/** What the page said Alt+M would do, sent when the user pressed Alt. Chrome's shortcut takes the M, so the page never sees it, and the side panel opens only
 *  while Chrome still counts the shortcut as a user gesture: before the first `await` of `onCommand`. */
export interface Intent { tabId: number; frameId: number; page: boolean; panel: boolean; at: number }
/** A shortcut that came before its intent (Alt and M pressed together: the page's message is slower than Chrome's command) waits this long for it. */
export const LATE_MS = 400;
/** A picture of the tab must follow its own Alt+M or image menu click by less than this. */
export const GRANT_MS = 10_000;
/** How long a reader document that outlived the service worker may take to connect to the new one. */
export const CONNECT_MS = 2_000;
/** Each Alt+M and each image menu click allow one picture of that tab, taken soon after. */
export const granted = (grant: { tabId: number; at: number } | null, tabId: number, now: number): boolean =>
  grant !== null && grant.tabId === tabId && now - grant.at >= 0 && now - grant.at < GRANT_MS;
/** A double click on a word of an image (`click`) is a picture of its own, asked by the top frame of a web page, where text of images is read; Chrome still
 *  refuses it unless Alt+M or the image menu granted `activeTab` on that page. Anything else needs its own Alt+M or menu click (`granted`). */
export const mayCapture = (grant: { tabId: number; at: number } | null, sender: { tabId: number; frameId?: number | null; page: boolean }, click: boolean, now: number): boolean =>
  click ? sender.frameId === 0 && !sender.page : granted(grant, sender.tabId, now);
export const freshIntent = (intent: Intent | null, tabId: number, now: number): Intent | null =>
  intent !== null && intent.tabId === tabId && now - intent.at >= 0 && now - intent.at < INTENT_MS ? intent : null;

export interface OcrPort {
  intend(sender: Sender, panel: boolean): void;
  /** Takes a picture of the visible part of the sender's tab. Chrome allows it only with `activeTab`, which the Alt+M shortcut and the image menu grant until
   *  the tab moves to another page; Meng takes one picture for each of them, or for a double click on an image of the top frame (`click`), and only while the
   *  sender's tab is the one shown. */
  capture(sender: Sender, click?: boolean): Promise<void>;
  /** Reads the text of each target, and where it is light or dark, in the last picture of the sender's tab, on this device, in the offscreen document. */
  read(sender: Sender, width: number, targets: OcrTarget[]): Promise<OcrRead[]>;
}

interface OffscreenReply { id: number; read?: OcrRead[]; error?: string }

export function createOcr(): OcrPort & { command(tabId: number): void; menu(tabId: number): void; connect(port: chrome.runtime.Port): void } {
  let intent: Intent | null = null;
  let grant: { tabId: number; at: number } | null = null;
  let early: { tabId: number; at: number } | null = null;
  const forward = (tabId: number, to: Intent): void => {
    if (!to.panel) grant = { tabId, at: Date.now() };
    const notice: ShortcutNotice = { type: 'alt_m', tabId };
    if (to.page) chrome.runtime.sendMessage(notice).catch(() => {});
    else chrome.tabs.sendMessage(tabId, notice, { frameId: to.frameId }).catch(() => {});
  };
  const shots = new Map<number, string>();
  let port: chrome.runtime.Port | null = null;
  let connected: Array<(port: chrome.runtime.Port) => void> = [];
  const waiting = new Map<number, { done: (read: OcrRead[]) => void; fail: (error: unknown) => void }>();
  let next = 0;
  let opening: Promise<chrome.runtime.Port> | null = null;

  const offscreen = (): Promise<chrome.runtime.Port> => {
    if (port !== null) return Promise.resolve(port);
    opening ??= (async () => {
      const ready = new Promise<chrome.runtime.Port>((resolve) => connected.push(resolve));
      const create = (): Promise<void> => chrome.offscreen.createDocument({ url: 'ocr.html', reasons: [chrome.offscreen.Reason.WORKERS], justification: 'Reads the text of images on this device, with Tesseract in a worker.' });
      if (!(await chrome.offscreen.hasDocument())) {
        await create();
        return ready;
      }
      // A reader left from before this service worker started connects again by itself; one that does not by now is stuck, and a new one takes its place.
      const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), CONNECT_MS));
      const found = await Promise.race([ready, late]);
      if (found !== null) return found;
      await chrome.offscreen.closeDocument().catch(() => {});
      await create();
      return ready;
    })().finally(() => { opening = null; });
    return opening;
  };
  const failAll = (error: unknown): void => {
    for (const { fail } of waiting.values()) fail(error);
    waiting.clear();
  };

  return {
    intend(sender, panel) {
      if (sender.tabId === null) return;
      intent = { tabId: sender.tabId, frameId: sender.frameId ?? 0, page: sender.page, panel, at: Date.now() };
      // The panel is already open and the top frame already asked; what is left is the part of a frame below it, unless that part was the panel.
      if (early !== null && early.tabId === sender.tabId && Date.now() - early.at < LATE_MS) {
        early = null;
        const late = intent;
        intent = null;
        if (!panel && late.frameId !== 0 && !late.page) forward(late.tabId, late);
      }
    },
    command(tabId) {
      const fresh = freshIntent(intent, tabId, Date.now());
      intent = null;
      // With no word from the page (a page Meng does not run on, the keyboard in the side panel, or the page's message still on its way), Alt+M opens the
      // side panel as it always did, and the top frame answers from where the pointer rests: it reads the image there or shows the images it can read.
      if (fresh === null || fresh.panel) chrome.sidePanel.open({ tabId }).catch(() => {});
      early = fresh === null ? { tabId, at: Date.now() } : null;
      if (fresh !== null) return forward(tabId, fresh);
      grant = { tabId, at: Date.now() };
      const notice: ShortcutNotice = { type: 'alt_m', tabId, blind: true };
      chrome.tabs.sendMessage(tabId, notice, { frameId: 0 }).catch(() => {});
    },
    menu(tabId) {
      grant = { tabId, at: Date.now() };
    },
    connect(given) {
      port = given;
      for (const resolve of connected) resolve(given);
      connected = [];
      given.onMessage.addListener((message: OffscreenReply | { type: 'idle' }) => {
        if ('type' in message) {
          if (waiting.size === 0) void chrome.offscreen.closeDocument().catch(() => {});
          return;
        }
        const one = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.read !== undefined) one?.done(message.read);
        else one?.fail({ code: 'ocr_failed', message: message.error ?? 'the text could not be read' });
      });
      given.onDisconnect.addListener(() => {
        if (port === given) port = null;
        failAll({ code: 'ocr_failed', message: 'the reader closed' });
      });
    },
    async capture(sender, click = false) {
      if (sender.tabId === null || sender.windowId === null) throw { code: 'ocr_blocked', message: 'no tab to capture' };
      shots.delete(sender.tabId);
      const allowed = mayCapture(grant, { tabId: sender.tabId, frameId: sender.frameId, page: sender.page }, click, Date.now());
      if (!click) grant = null;
      if (!allowed) throw { code: 'ocr_blocked', message: 'no Alt+M or image menu click for this picture' };
      // Chrome pictures the window's tab on show, which may not be the sender's.
      const tab = await chrome.tabs.get(sender.tabId).catch(() => null);
      if (tab === null || !tab.active || tab.windowId !== sender.windowId) throw { code: 'ocr_blocked', message: 'the tab is not the one shown' };
      const image = await chrome.tabs.captureVisibleTab(sender.windowId, { format: 'png' }).catch((error: unknown) => {
        throw { code: 'ocr_blocked', message: error instanceof Error ? error.message : String(error) };
      });
      shots.set(sender.tabId, image);
    },
    async read(sender, width, targets) {
      const image = sender.tabId === null ? undefined : shots.get(sender.tabId);
      if (sender.tabId !== null) shots.delete(sender.tabId);
      if (image === undefined) throw { code: 'ocr_blocked', message: 'no picture of the tab' };
      const reader = await offscreen();
      const id = ++next;
      return new Promise<OcrRead[]>((done, fail) => {
        waiting.set(id, { done, fail });
        reader.postMessage({ id, image, width, targets });
      });
    },
  };
}
