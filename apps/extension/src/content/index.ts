import type { LemmaForms, PageMarks } from '@meng/client';
import type { Capture, DictionaryEntry, PageRef } from '@meng/domain';
import { pageKeyOf } from '@meng/domain';
import { DEFAULT_LOCALE } from '@meng/ui/i18n';
import type { BackgroundNotice, ContentRequest, ExtensionPrefs, FrameStart, OcrLayers, PdfRequest, PdfSlice, PdfTab, PdfTabRequest, Relayed, Reply, ShortcutNotice } from '../protocol.ts';
import { EXTENSION_RELOADED } from '../protocol.ts';
import { pageAddress } from './address.ts';
import type { FrameMessage } from './frames.ts';
import { surfaceHost } from './host.ts';
import { ROOT, imageAt, moving } from './images.ts';
import type { Layers } from './layers.ts';
import { endListeners, ended, life, onEnd } from './life.ts';
import type { Surfaced } from './page.ts';
import { runSurface } from './page.ts';
import type { CardEvent } from './popup.ts';
import { createPacer } from './redraw.ts';
import { watchSecrets } from './secret-field.ts';
import { bringsText, movesSelection, pageShadowOf, selectedRange, textSurface } from './surface.ts';

/** Chrome cuts an old content script off when the extension is updated or reloaded: `chrome.runtime.id` goes away and every call throws "Extension context
 *  invalidated". The new version takes its place a moment later (`watchPage`). Until then its calls fail with `EXTENSION_RELOADED`, which the card turns into
 *  "reload the page". */
const alive = (): boolean => chrome.runtime?.id !== undefined;
const RELOADED = { code: EXTENSION_RELOADED, message: 'the extension was reloaded' };
const ask = async <T>(request: ContentRequest): Promise<T> => {
  if (!alive()) throw RELOADED;
  const reply = await (chrome.runtime.sendMessage(request) as Promise<Reply<T> | undefined>).catch((error: unknown) => {
    throw alive() ? error : RELOADED;
  });
  if (reply === undefined) throw new Error('the background did not answer');
  if (!reply.ok) throw reply.error;
  return reply.value;
};
let lastEdit: number | null = null;
const relay = (to: number | 'top' | 'all', message: FrameMessage): Promise<unknown> => ask({ type: 'relay', to, message });
/** The page of a frame Chrome does not show Meng the tab of: its own URL, or its parent's for an `about:blank` or `srcdoc` frame, whose base URL is its parent's. */
const ownPage = (): PageRef => ({ kind: 'web', url: /^(https?|file):/.test(location.href) ? pageAddress(location.href) : document.baseURI, title: document.title });

/** `layers.js` loads on the first Alt+M on an image, or on a page with a lookup made in an image: never on page load otherwise. Images are read in the top frame only. */
let layers: Layers | null = null;
let loading: Promise<Layers> | null = null;
let locale = DEFAULT_LOCALE;
let ocrTips = 0;
/** The closed shadow root that holds the text read in images, once `layers.js` made it. */
let layerRoot: ShadowRoot | null = null;
let layersChanged = (): void => {};
const loadLayers = (surface: ReturnType<typeof textSurface>): Promise<Layers> => (loading ??= (import(/* @vite-ignore */ chrome.runtime.getURL('layers.js')) as Promise<typeof import('./layers.ts')>).then((module) => {
  layers = module.createLayers({
    ask,
    locale: () => locale,
    tipsLeft: () => ocrTips,
    page: () => pageKeyOf(surface.pageRef()),
    adopt: (root) => { layerRoot = root; },
    changed: () => {
      surface.dirty();
      layersChanged();
    },
  });
  return layers;
}));
const inLayer = (range: Range): boolean => layerRoot !== null && range.startContainer.getRootNode() === layerRoot;

/** `first`: what a frame below the top already got from `frame_start`, so its first draw asks the background nothing more. */
function start(self: number, page: () => PageRef, first: { marks: PageMarks | null; prefs: ExtensionPrefs } | null): Promise<Surfaced> {
  let snapToWord = first?.prefs.snapToWord ?? true;
  let changed = (_records: MutationRecord[]): void => {};
  let marks = first?.marks ?? null;
  let prefs = first?.prefs ?? null;
  const surface = textSurface(() => document.body, page, {
    snapToWord: () => snapToWord,
    changed: (records) => changed(records),
    shadow: (element) => (layerRoot !== null && element.localName === ROOT ? layerRoot : null),
  });
  const top = window.top === window;
  const host = surfaceHost();
  return runSurface({
    surface: {
      ...surface,
      captureSelection: (range): Capture | null => {
        const capture = surface.captureSelection(range);
        return capture !== null && layers !== null && inLayer(range) ? layers.patch(capture, range) : capture;
      },
    },
    images: top ? {
      at: (x, y) => {
        const image = imageAt(x, y);
        return image !== null && !moving(image) && (layers?.fresh(image) ?? true) ? image : null;
      },
      under: (x, y) => imageAt(x, y),
      scan: (image, at) => loadLayers(surface).then((loaded) => loaded.scan(image, at), () => false),
      press: (image, at) => { void loadLayers(surface).then((loaded) => loaded.press(image, at), () => {}); },
      dragged: (image) => { void loadLayers(surface).then((loaded) => loaded.dragged(image), () => {}); },
      selected: () => layers?.selected() ?? null,
      paint: (sets) => layers?.paint(sets),
      kept: (lookupId, range) => { if (inLayer(range)) layers?.kept(lookupId, range); },
      off: () => layers?.off() ?? false,
      lookups: () => layers?.lookups() ?? [],
      pictures: (x, y) => layers?.pictures(x, y) ?? [],
    } : undefined,
    regions: {
      *all() {
        const index = yield* surface.reading();
        return [{ text: index.text, index }];
      },
      regionOf: () => 0,
      reveal: () => {},
    },
    owns: (range) => document.body.contains(range.commonAncestorContainer) || inLayer(range) || pageShadowOf(range.commonAncestorContainer) !== null,
    top,
    tabId: null,
    where: 'popup',
    frames: { self, relay },
    lastEdit: () => lastEdit,
    link: {
      marks: (asked) => {
        const held = marks;
        marks = null;
        return held !== null && held.pageKey === pageKeyOf(asked) ? Promise.resolve(held) : ask<PageMarks>({ type: 'page_marks', page: asked, ...(top ? {} : { forms: true }) });
      },
      forms: (lemmas) => ask<LemmaForms[]>({ type: 'mark_forms', lemmas: [...lemmas] }),
      dictionary: (lookupId) => ask<Omit<DictionaryEntry, 'rev'> | null>({ type: 'mark_dictionary', lookupId }),
      prefs: async () => {
        const held = prefs;
        prefs = null;
        const loaded = held ?? await ask<ExtensionPrefs>({ type: 'prefs' });
        snapToWord = loaded.snapToWord;
        locale = loaded.locale;
        ocrTips = loaded.ocrTipsLeft;
        return loaded;
      },
      listen: (listener) => chrome.runtime.onMessage.addListener((message, _sender, respond) => {
        const typed = message as { type?: string; prefs?: ExtensionPrefs };
        if (typed.type === 'prefs_changed' && typed.prefs !== undefined) {
          snapToWord = typed.prefs.snapToWord;
          locale = typed.prefs.locale;
          ocrTips = typed.prefs.ocrTipsLeft;
        }
        const image = message as ShortcutNotice;
        if (top && image.type === 'ocr_image') {
          void loadLayers(surface).then((loaded) => loaded.scan(image.frame === 0 ? image.src : ''), () => {});
          return false;
        }
        return listener(message, respond);
      }),
      // After the extension reloads, an old content script can still redraw, but its `sendMessage` throws at call time.
      notify: async (notice) => {
        try {
          await chrome.runtime.sendMessage(notice);
        } catch {}
      },
    },
    connect: () => {
      if (!alive()) throw RELOADED;
      const port = chrome.runtime.connect({ name: 'lookup' });
      return {
        post: (message) => port.postMessage(message),
        onEvent: (listener) => port.onMessage.addListener((event: CardEvent) => listener(event)),
        onClose: (listener) => port.onDisconnect.addListener(() => listener()),
      };
    },
    alive,
    request: (request) => ask(request),
    onLookup: (anchor) => host.guest?.onLookup(anchor),
    onCardClosed: () => host.guest?.onCardClosed(),
    onFocus: (range) => host.guest?.onFocus(range),
  }).then((channel) => {
    host.surface = channel;
    const pacer = createPacer(() => channel.redraw(), () => document.hidden);
    layersChanged = () => { if (channel.hasMarks()) pacer.changed(); };
    changed = (records) => {
      if (!channel.hasMarks()) return;
      if (document.hidden || records.some((record) => !document.head?.contains(record.target) && bringsText(record))) pacer.changed();
    };
    document.addEventListener('visibilitychange', () => pacer.shown());
    if (top) {
      // The text of images where the user looked something up comes back over those images, once the page has its marks.
      const restore = (): void => {
        if (!channel.hasMarks()) return;
        const key = pageKeyOf(surface.pageRef());
        ask<OcrLayers>({ type: 'ocr_layers', page: key }).then(async (kept) => {
          if (Object.keys(kept).length === 0 || pageKeyOf(surface.pageRef()) !== key) return;
          (await loadLayers(surface)).restore(kept);
        }).catch(() => {});
      };
      requestIdleCallback(restore, { timeout: 3_000 });
      restoreLayers = restore;
    }
    return channel;
  });
}
/** Set by the top frame once it runs: brings back the text of images after the URL changes. */
let restoreLayers = (): void => {};

/** The top frame starts at once, and tells the frames below it when its URL changes, since their lookups belong to its page. */
function startTop(): void {
  const started = start(0, ownPage, null);
  surfaceHost().begin = () => started;
  void started.then((channel) => {
    let href = location.href;
    const moved = (): void => {
      if (location.href === href) return;
      href = location.href;
      layers?.clear();
      void channel.refresh().then(() => restoreLayers(), () => {});
      if (document.querySelector('iframe, frame') !== null) void relay('all', { kind: 'page', page: ownPage() }).catch(() => {});
    };
    window.addEventListener('popstate', moved);
    const watch = setInterval(moved, 1000);
    onEnd(() => clearInterval(watch));
  }, () => {});
}

/** The longest a frame with marks waits for the page to be idle before it draws them. */
const FRAME_DRAW_WAIT_MS = 2000;
/**
 * A frame below the top asks the background once for the page of its tab, that page's marks and the prefs (`frame_start`). With no mark to draw it does
 * nothing more: no text index, no watching the page beyond `watchSecrets`, no other message, until the user selects text or presses Alt+M in it, or a lookup
 * marks its page.
 * With marks, it draws them once the page is idle (`FRAME_DRAW_WAIT_MS`).
 * Pages carry many frames (ads, players, widgets) and most are never read.
 */
async function startFrame(): Promise<void> {
  const told = await ask<FrameStart>({ type: 'frame_start' }).catch(() => null);
  if (told === null) return;
  let page = told.page;
  const pageOf = (): PageRef => page ?? ownPage();
  let running: Promise<Surfaced> | null = null;
  // Once running, the frame's own channel answers `alt_m`.
  let ready = false;
  const run = (): Promise<Surfaced> => (ended() ? Promise.reject(RELOADED) : running ??= start(told.frameId, pageOf, { marks: told.marks, prefs: told.prefs }).then((channel) => {
    ready = true;
    return channel;
  }));
  chrome.runtime.onMessage.addListener((message) => {
    const typed = message as { type?: unknown };
    if (typed.type === 'relay' && ((message as Relayed).message as FrameMessage | undefined)?.kind === 'page') {
      page = ((message as Relayed).message as Extract<FrameMessage, { kind: 'page' }>).page;
      if (running !== null) void running.then((channel) => channel.refresh()).catch(() => {});
    } else if (typed.type === 'alt_m' && !ready) {
      void run().then((channel) => { channel.lookUpNow(); }, () => {});
    } else if (typed.type === 'marks_changed' && running === null) {
      const { pages } = message as Extract<BackgroundNotice, { type: 'marks_changed' }>;
      if (pages === 'all' || pages.includes(pageKeyOf(pageOf()))) void run();
    }
    return false;
  });
  const selected = (): boolean => {
    const field = document.activeElement;
    if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.selectionStart !== null && field.selectionStart !== field.selectionEnd) return true;
    return selectedRange(document.getSelection()) !== null;
  };
  const stop = (): void => {
    window.removeEventListener('mouseup', mouseup, true);
    window.removeEventListener('keyup', keyup, true);
    window.removeEventListener('keydown', keydown, true);
  };
  surfaceHost().begin = () => {
    stop();
    return run();
  };
  const wake = (then: (channel: Surfaced) => void): void => {
    stop();
    void run().then(then, () => {});
  };
  const mouseup = (event: MouseEvent): void => {
    if (!event.isTrusted || event.button !== 0 || event.ctrlKey) return;
    const pointer = { x: event.clientX, y: event.clientY, under: event.composedPath()[0] };
    const clicks = event.detail;
    setTimeout(() => { if (selected()) wake((channel) => channel.offer(pointer, clicks)); }, 0);
  };
  const keyup = (event: KeyboardEvent): void => {
    if (event.isTrusted && movesSelection(event.key)) setTimeout(() => { if (selected()) wake((channel) => channel.offer()); }, 0);
  };
  // Chrome's Alt+M shortcut takes the M, so at Alt the frame tells the background that Alt+M would look its selection up (`alt_m` comes back). The M itself
  // only reaches the page when the user removed the shortcut.
  const keydown = (event: KeyboardEvent): void => {
    if (!event.isTrusted || event.ctrlKey || event.metaKey || event.repeat || !selected()) return;
    if (event.key === 'Alt' && !event.shiftKey) ask({ type: 'alt_intent', panel: false }).catch(() => {});
    else if (event.altKey && event.code === 'KeyM') {
      event.preventDefault();
      wake((channel) => { channel.lookUpNow(); });
    }
  };
  window.addEventListener('mouseup', mouseup, true);
  window.addEventListener('keyup', keyup, true);
  window.addEventListener('keydown', keydown, true);
  // A frame with marks to draw draws them once the page is idle: two dozen frames that drew at load held the page for over 100 ms in a row, before and
  // around the top frame's own underlines. A selection made before then starts it at once.
  if ((told.marks?.marks.length ?? 0) > 0) requestIdleCallback(() => wake(() => {}), { timeout: FRAME_DRAW_WAIT_MS });
}

function watchPage(): void {
  endListeners();
  // A newer version came to take over the page (`arrive` of the background). Only a script that Chrome cut off answers, so a page that makes the event up
  // moves nothing. This run goes at once and whole: what it had under way is in `Handover`.
  document.addEventListener('meng-arrive', (event) => {
    if (alive()) return;
    event.preventDefault();
    const { handing, over } = life();
    Object.assign(handing, surfaceHost().surface?.handing());
    over.abort();
    document.dispatchEvent(new CustomEvent('meng-left', { detail: JSON.stringify(handing) }));
  });
  if (document.body !== null && document.contentType.startsWith('text/html')) {
    watchSecrets();
    window.addEventListener('input', (event) => { if (event.isTrusted) lastEdit = Date.now(); }, true);
    if (window.top === window) startTop();
    else void startFrame();
  }
  if (document.contentType === 'application/pdf' && window.top === window && /^(?:http|file)/.test(location.protocol)) answerForPdf();
}

const base64Of = (bytes: Uint8Array): string => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};
/** A tab that shows a PDF names its file, on the web or on this computer. Only a web file is read here: a content script's `fetch` fails on a `file://` URL, so the viewer reads that one itself. */
function answerForPdf(): void {
  const web = location.protocol.startsWith('http');
  let file: Promise<Uint8Array> | null = null;
  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if ((message as Partial<PdfTabRequest>).type === 'pdf_tab') {
      respond({ url: location.href, title: decodeURIComponent(location.pathname.split('/').pop() || location.host) } satisfies PdfTab);
      return false;
    }
    if (!web) return false;
    const asked = message as Partial<PdfRequest>;
    if (asked.type !== 'pdf_bytes' || asked.url !== location.href || typeof asked.offset !== 'number' || typeof asked.length !== 'number') return false;
    const { offset, length } = asked;
    file ??= fetch(location.href, { cache: 'force-cache' }).then(async (response) => {
      if (!response.ok) throw new Error(String(response.status));
      return new Uint8Array(await response.arrayBuffer());
    });
    file.then((bytes) => respond({ size: bytes.length, base64: base64Of(bytes.subarray(offset, offset + length)) } satisfies PdfSlice), () => {
      file = null;
      respond(null);
    });
    return true;
  });
}

if (life().page !== true) {
  life().page = true;
  watchPage();
}
