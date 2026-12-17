import type { ClientLookupEvent, PageMarks } from '@meng/client';
import type { ContentRequest, ExtensionPrefs, PdfRequest, PdfSlice, PdfTab, PdfTabRequest, Reply } from '../protocol.ts';
import { EXTENSION_RELOADED } from '../protocol.ts';
import { DEFAULT_LOCALE } from '@meng/ui/i18n';
import { runSurface } from './page.ts';
import { createPacer } from './redraw.ts';
import type { Layers } from './layers.ts';
import { ROOT, imageAt } from './images.ts';
import { bringsText, textSurface } from './surface.ts';
import type { Capture } from '@meng/domain';
import { pageKeyOf } from '@meng/domain';
import type { OcrLayers, ShortcutNotice } from '../protocol.ts';

/** Chrome cuts an old content script off when the extension is updated or reloaded: `chrome.runtime.id` goes away and every call throws "Extension context
 *  invalidated". The script stays on the page until it reloads, so its calls fail with `EXTENSION_RELOADED`, which the card turns into "reload the page". */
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
let snapToWord = true;
let changed = (_records: MutationRecord[]): void => {};
/** The closed shadow root that holds the text read in images, once `layers.js` made it. */
let layerRoot: ShadowRoot | null = null;
let layersChanged = (): void => {};
const surface = textSurface(() => document.body, () => ({ kind: 'web', url: location.href, title: document.title }), {
  snapToWord: () => snapToWord,
  changed: (records) => changed(records),
  shadow: (element) => (layerRoot !== null && element.localName === ROOT ? layerRoot : null),
});

/** `layers.js` loads on the first Alt+M on an image, or on a page with a lookup made in an image: never on page load otherwise. */
let layers: Layers | null = null;
let loading: Promise<Layers> | null = null;
let locale = DEFAULT_LOCALE;
const loadLayers = (): Promise<Layers> => (loading ??= (import(/* @vite-ignore */ chrome.runtime.getURL('layers.js')) as Promise<typeof import('./layers.ts')>).then((module) => {
  layers = module.createLayers({
    ask,
    locale: () => locale,
    page: () => pageKeyOf(surface.pageRef()),
    index: () => surface.index(),
    adopt: (root) => { layerRoot = root; },
    changed: () => {
      surface.dirty();
      layersChanged();
    },
  });
  return layers;
}));
const inLayer = (range: Range): boolean => layerRoot !== null && range.startContainer.getRootNode() === layerRoot;
const top = window.top === window;

if (document.body !== null && document.contentType.startsWith('text/html')) {
  void runSurface({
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
        return image !== null && (layers?.fresh(image) ?? true) ? image : null;
      },
      scan: (image) => { void loadLayers().then((loaded) => loaded.scan(image), () => {}); },
      selected: () => layers?.selected() ?? null,
      kept: (lookupId, range) => { if (inLayer(range)) layers?.kept(lookupId, range); },
      off: () => layers?.off(),
      lookups: () => layers?.lookups() ?? [],
    } : undefined,
    regions: {
      all: () => {
        const index = surface.index();
        return [{ text: index.text, index }];
      },
      regionOf: () => 0,
      reveal: () => {},
    },
    owns: (range) => document.body.contains(range.commonAncestorContainer) || inLayer(range),
    top: window.top === window,
    tabId: null,
    where: 'popup',
    link: {
      marks: (page) => ask<PageMarks>({ type: 'page_marks', page }),
      prefs: async () => {
        const prefs = await ask<ExtensionPrefs>({ type: 'prefs' });
        snapToWord = prefs.snapToWord;
        locale = prefs.locale;
        return prefs;
      },
      listen: (listener) => chrome.runtime.onMessage.addListener((message, _sender, respond) => {
        const typed = message as { type?: string; prefs?: ExtensionPrefs };
        if (typed.type === 'prefs_changed' && typed.prefs !== undefined) {
          snapToWord = typed.prefs.snapToWord;
          locale = typed.prefs.locale;
        }
        const image = message as ShortcutNotice;
        if (top && image.type === 'ocr_image') {
          void loadLayers().then((loaded) => loaded.scan(image.frame === 0 ? image.src : ''), () => {});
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
        onEvent: (listener) => port.onMessage.addListener((event: ClientLookupEvent) => listener(event)),
        onClose: (listener) => port.onDisconnect.addListener(() => listener()),
        close: () => port.disconnect(),
      };
    },
    alive,
    request: (request) => ask(request),
  }).then((channel) => {
    let href = location.href;
    // The text of images where the user looked something up comes back over those images, once the page has its marks.
    const restore = (): void => {
      if (!top || !channel.hasMarks()) return;
      const page = pageKeyOf(surface.pageRef());
      ask<OcrLayers>({ type: 'ocr_layers', page }).then(async (kept) => {
        if (Object.keys(kept).length === 0 || pageKeyOf(surface.pageRef()) !== page) return;
        (await loadLayers()).restore(kept);
      }).catch(() => {});
    };
    requestIdleCallback(restore, { timeout: 3_000 });
    const moved = (): void => {
      if (location.href === href) return;
      href = location.href;
      layers?.clear();
      void channel.refresh().then(restore, () => {});
    };
    window.addEventListener('popstate', moved);
    setInterval(moved, 1000);
    const pacer = createPacer(() => channel.redraw(), () => document.hidden);
    layersChanged = () => { if (channel.hasMarks()) pacer.changed(); };
    changed = (records) => {
      if (!channel.hasMarks()) return;
      if (document.hidden || records.some((record) => !document.head?.contains(record.target) && bringsText(record))) pacer.changed();
    };
    document.addEventListener('visibilitychange', () => pacer.shown());
  }, () => {});
}

const base64Of = (bytes: Uint8Array): string => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};
// A tab that shows a PDF names its file, on the web or on this computer. Only a web file is read here: a content script's `fetch` fails on a `file://` URL, so the viewer reads that one itself.
if (document.contentType === 'application/pdf' && window.top === window && (location.protocol.startsWith('http') || location.protocol === 'file:')) {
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
