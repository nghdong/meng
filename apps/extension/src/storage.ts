import type { ByokChoice, DevicePrefs, DeviceSecrets } from '@meng/client/extension';
import type { ProviderId, RemoteConfig } from '@meng/domain';
import { DEFAULT_LOCALE, localeOf } from '@meng/ui/i18n';
import type { PdfNote } from './pages/pdf/notes.ts';
import type { PdfFileState } from './pages/pdf/file-notes.ts';
import { fileKey, fileStateOf } from './pages/pdf/file-notes.ts';
import { inReadingOrder, notesKey, notesOf } from './pages/pdf/notes.ts';
import type { BarPrefs } from './pages/pdf/dot-bar.ts';
import { BAR_KEY, barPrefsOf } from './pages/pdf/dot-bar.ts';
import type { PdfView } from './pages/pdf/view.ts';
import type { PageScan, ScanIndex } from './pages/pdf/scan-text.ts';
import { SCAN_PREFIX, scanIndexKey, scanIndexOf, scanKey, scanOfStored, storedOf } from './pages/pdf/scan-text.ts';
import { viewKey, viewOf } from './pages/pdf/view.ts';
import type { LookupId, PageKey } from '@meng/domain';
import type { ErrorLogEntry, ExtensionPrefs, OcrLayers, OcrRead, OcrText, PopupTab, ReportOpening, VideoPrefs } from './protocol.ts';
import { DEFAULT_VIDEO_PREFS, dotChangesOf, videoPrefsOf } from './protocol.ts';
import type { Bounds } from './background/quick.ts';
import type { NewsState } from './news.ts';
import { newsOf } from './news.ts';
import type { PayerState } from './background/payer.ts';
import { payerStateOf } from './background/payer.ts';

export { DEFAULT_VIDEO_PREFS, videoPrefsOf };

export const KEYS = { extension: 'extensionPrefs', device: 'devicePrefs', byok: 'byokKey', byokKeys: 'byokKeys', byokRefused: 'byokRefused', config: 'remoteConfig', secrets: 'secrets', signInStep: 'signInStep', errorLog: 'errorLog', ocrPages: 'ocrPages', ocrSwept: 'ocrSwept', ocrForgotten: 'ocrForgotten', quickPlaces: 'quickPlaces', videoLines: 'videoLines', signingOut: 'signingOut', news: 'news', newsView: 'newsView', payer: 'payer', optionsCard: 'optionsCard' } as const;

/** The tooltip beside the bloomed M teaches the shortcut the first few times, then stays out of the way (Đông, 14/12/2026). */
export const M_TIPS = 5;
export const PDF_HINTS = 3;
/** The chim Lạc tells how to pick the words of an image during the first reads only: the page is the reader's (Đông, 18/12/2026). */
export const OCR_TIPS = 3;
export const DEFAULT_EXTENSION_PREFS: ExtensionPrefs = { snapToWord: true, hoverLookup: false, dot: {}, locale: DEFAULT_LOCALE, pinned: 'explanation', mTipsLeft: M_TIPS, pdfHintsLeft: PDF_HINTS, ocrTipsLeft: OCR_TIPS, video: DEFAULT_VIDEO_PREFS };
const POPUP_TABS: readonly unknown[] = ['explanation', 'translation', 'dictionary'] satisfies PopupTab[];
export const defaultDevicePrefs = (): DevicePrefs => ({ backendUrl: __MENG_BACKEND__, byok: [], aiForWords: true, reportUsage: true });
export const NO_SECRETS: DeviceSecrets = { origin: '', grant: null, guestToken: null };

const read = async <T>(key: string): Promise<T | undefined> => (await chrome.storage.local.get(key))[key] as T | undefined;
/** A pinned tab this version does not know falls back to the default. Keys this version does not know are dropped, such as `underlineAll` from before only the looked-up place was underlined, and the UI style from before Meng had one look. */
export const extensionPrefsOf = (stored: Partial<ExtensionPrefs> | undefined): ExtensionPrefs => {
  const merged = { ...DEFAULT_EXTENSION_PREFS, ...stored };
  const pinned = merged.pinned === null || POPUP_TABS.includes(merged.pinned) ? merged.pinned : DEFAULT_EXTENSION_PREFS.pinned;
  const countOf = (value: number, most: number): number => (Number.isInteger(value) ? Math.min(Math.max(value, 0), most) : most);
  return { snapToWord: merged.snapToWord, hoverLookup: merged.hoverLookup === true, dot: dotChangesOf(merged.dot), locale: localeOf(merged.locale), pinned, mTipsLeft: countOf(merged.mTipsLeft, M_TIPS), pdfHintsLeft: countOf(merged.pdfHintsLeft, PDF_HINTS), ocrTipsLeft: countOf(merged.ocrTipsLeft, OCR_TIPS), video: videoPrefsOf(merged.video) };
};
export const readExtensionPrefs = async (): Promise<ExtensionPrefs> => extensionPrefsOf(await read<Partial<ExtensionPrefs>>(KEYS.extension));
export const writeExtensionPrefs = async (patch: Partial<ExtensionPrefs>): Promise<void> => {
  await chrome.storage.local.set({ [KEYS.extension]: { ...(await readExtensionPrefs()), ...patch } });
};
export const writeVideoPrefs = async (patch: Partial<VideoPrefs>): Promise<void> => {
  await writeExtensionPrefs({ video: videoPrefsOf({ ...(await readExtensionPrefs()).video, ...patch }) });
};
export const countMTip = async (): Promise<void> => {
  const { mTipsLeft } = await readExtensionPrefs();
  if (mTipsLeft > 0) await writeExtensionPrefs({ mTipsLeft: mTipsLeft - 1 });
};
export const countOcrTip = async (): Promise<void> => {
  const { ocrTipsLeft } = await readExtensionPrefs();
  if (ocrTipsLeft > 0) await writeExtensionPrefs({ ocrTipsLeft: ocrTipsLeft - 1 });
};
/** The most keys a person can hold, of any providers, tried in their order. */
export const BYOK_MAX = 5;
/**
 * Before Gemini, `byok` held one provider or null: read that as a list of zero or one. Before several keys per provider, a choice had no
 * `id`: its key is saved under its provider's name, so that name is its id. Repeated ids and entries past `BYOK_MAX` are dropped.
 */
export const byokOf = (stored: unknown): ByokChoice[] => {
  if (stored === null || stored === undefined) return [];
  const list = Array.isArray(stored) ? stored as unknown[] : [stored];
  const seen = new Set<string>();
  return list.flatMap((one): ByokChoice[] => {
    if (typeof one !== 'object' || one === null) return [];
    const { id, provider, model } = one as Partial<Record<keyof ByokChoice, unknown>>;
    if (typeof provider !== 'string') return [];
    const key = typeof id === 'string' && id !== '' ? id : provider;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ id: key, provider: provider as ProviderId, model: typeof model === 'string' ? model : null }];
  }).slice(0, BYOK_MAX);
};
export const readDevicePrefs = async (): Promise<DevicePrefs> => {
  const stored = await read<Partial<DevicePrefs>>(KEYS.device);
  return { ...defaultDevicePrefs(), ...stored, byok: byokOf(stored?.byok) };
};
export const writeDevicePrefs = async (patch: Partial<DevicePrefs>): Promise<void> => {
  await chrome.storage.local.set({ [KEYS.device]: { ...(await readDevicePrefs()), ...patch } });
};
/** The saved keys by the `id` of their `ByokChoice`. The key saved before Gemini, under `byokKey`, is the Anthropic key, whose id is `anthropic`. */
export const readByokKeys = async (): Promise<Partial<Record<string, string>>> => {
  const legacy = await read<string>(KEYS.byok);
  return { ...(legacy === undefined ? {} : { anthropic: legacy }), ...(await read<Partial<Record<string, string>>>(KEYS.byokKeys)) };
};
export const readByokKey = async (id: string): Promise<string | null> => (await readByokKeys())[id] ?? null;
export const writeByokKeys = async (keys: Partial<Record<string, string>>): Promise<void> => {
  await chrome.storage.local.set({ [KEYS.byokKeys]: keys });
  await chrome.storage.local.remove(KEYS.byok);
};
/** The ids of the saved keys a provider refused during a lookup. A key leaves the list once it answers a lookup, or is saved again or removed.
 *  The check of the options page does not clear it: a key can pass that check and still be refused on a lookup. */
export const readRefusedKeys = async (): Promise<string[]> => {
  const held = await read<unknown>(KEYS.byokRefused);
  return Array.isArray(held) ? held.filter((one): one is string => typeof one === 'string') : [];
};
export const markKeyRefused = async (id: string): Promise<void> => {
  const held = await readRefusedKeys();
  if (!held.includes(id)) await chrome.storage.local.set({ [KEYS.byokRefused]: [...held, id] });
};
export const clearKeyRefused = async (id: string): Promise<void> => {
  const held = await readRefusedKeys();
  if (held.includes(id)) await chrome.storage.local.set({ [KEYS.byokRefused]: held.filter((one) => one !== id) });
};
/** How tall the status card of Options last was in a window `width` wide, so what stands under it stays where it is while the card waits for the server.
 *  `closed`: with the key form away. `open`: the part above the form, which hides a button and a line. Null: not seen yet at this width. */
export interface CardSize { width: number; closed: number | null; open: number | null }
export const readOptionsCard = async (): Promise<CardSize | null> => {
  const held = await read<Partial<CardSize>>(KEYS.optionsCard);
  const tall = (value: unknown): number | null => (typeof value === 'number' ? value : null);
  return typeof held?.width === 'number' ? { width: held.width, closed: tall(held.closed), open: tall(held.open) } : null;
};
export const writeOptionsCard = (size: CardSize): Promise<void> => chrome.storage.local.set({ [KEYS.optionsCard]: size });
export const readConfig = async (): Promise<RemoteConfig | null> => (await read<RemoteConfig>(KEYS.config)) ?? null;
export const readSecrets = async (): Promise<DeviceSecrets> => ({ ...NO_SECRETS, ...(await read<Partial<DeviceSecrets>>(KEYS.secrets)) });

/** PDF highlights and notes stay on this device, keyed by the file's fingerprint, until the reader saves them into the file itself (`pdf/save.ts`).
 *  They are not vault data: no sync, no export, and sign-out keeps them. */
export const readPdfNotes = async (fingerprint: string): Promise<PdfNote[]> => notesOf(await read<unknown>(notesKey(fingerprint)));
export const writePdfNotes = async (fingerprint: string, notes: readonly PdfNote[]): Promise<void> => {
  await chrome.storage.local.set({ [notesKey(fingerprint)]: [...notes].sort(inReadingOrder) });
};
/** Whether this device has saved notes into the file, so the next open reads them from the file before showing it. */
export const readPdfFile = async (fingerprint: string): Promise<PdfFileState | null> => fileStateOf(await read<unknown>(fileKey(fingerprint)));
export const writePdfFile = async (fingerprint: string, state: PdfFileState): Promise<void> => {
  await chrome.storage.local.set({ [fileKey(fingerprint)]: state });
};
/** What the highlight bar of Meng PDF remembers on this device (`BarPrefs`). */
export const readBarPrefs = async (): Promise<BarPrefs> => barPrefsOf(await read<unknown>(BAR_KEY));
export const writeBarPrefs = (prefs: BarPrefs): Promise<void> => chrome.storage.local.set({ [BAR_KEY]: prefs });
export const readPdfView = async (fingerprint: string): Promise<PdfView> => viewOf(await read<unknown>(viewKey(fingerprint)));
export const writePdfView = async (fingerprint: string, view: PdfView): Promise<void> => {
  await chrome.storage.local.set({ [viewKey(fingerprint)]: view });
};
/** The words Meng PDF read in the pictures of a file (a scan), page by page, under its fingerprint: on this device only, never synced nor sent. The reader
 *  erases them from the file menu, and sign-out erases them with the text read in images on the web (`forgetOcrLayers`). */
export const readPdfScans = async (fingerprint: string, pages: readonly number[]): Promise<Map<number, PageScan>> => {
  if (pages.length === 0) return new Map();
  const stored = await chrome.storage.local.get(pages.map((page) => scanKey(fingerprint, page)));
  return new Map(pages.flatMap((page) => {
    const scan = scanOfStored(stored[scanKey(fingerprint, page)]);
    return scan === null ? [] : [[page, scan] as const];
  }));
};
export const writePdfScan = async (fingerprint: string, pageIndex: number, scan: PageScan): Promise<void> => {
  await chrome.storage.local.set({ [scanKey(fingerprint, pageIndex)]: storedOf(scan) });
};
export const readScanIndex = async (fingerprint: string): Promise<ScanIndex> => scanIndexOf(await read<unknown>(scanIndexKey(fingerprint)));
export const writeScanIndex = async (fingerprint: string, index: ScanIndex): Promise<void> => {
  await chrome.storage.local.set({ [scanIndexKey(fingerprint)]: index });
};
/** Every key of a file's scans, a page saved but not listed in its index yet included. */
const isScanOf = (fingerprint: string, key: string): boolean => key === scanIndexKey(fingerprint) || key.startsWith(`${scanIndexKey(fingerprint)}:`);
export const forgetPdfScans = async (fingerprint: string): Promise<void> => {
  const all = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(all).filter((key) => isScanOf(fingerprint, key)));
};
/** Calls `listener` when what this device kept of a file's scans is erased elsewhere: from the file menu of another tab of the file, or at sign-out
 *  (`forgetOcrLayers`), which a viewer left open would otherwise not hear while it goes on reading and saving. */
export const onPdfScansForgotten = (fingerprint: string, listener: () => void): (() => void) => {
  const heard = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== 'local') return;
    if (changes[KEYS.ocrForgotten] !== undefined || Object.entries(changes).some(([key, change]) => change.newValue === undefined && isScanOf(fingerprint, key))) listener();
  };
  chrome.storage.onChanged.addListener(heard);
  return () => chrome.storage.onChanged.removeListener(heard);
};
/** The views of several files in one read, for the pages shown in "Gần đây". */
export const readPdfViews = async (fingerprints: readonly string[]): Promise<Map<string, PdfView>> => {
  if (fingerprints.length === 0) return new Map();
  const stored = await chrome.storage.local.get(fingerprints.map(viewKey));
  return new Map(fingerprints.map((fingerprint) => [fingerprint, viewOf(stored[viewKey(fingerprint)])]));
};

/** The device's error log feeds the report page's "recent errors". Only the background writes it (`log_error`), one entry at a time, so no write is lost. */
export const ERROR_LOG = { size: 20, ms: 24 * 3_600_000 } as const;
export const errorLogOf = (stored: unknown, now: number): ErrorLogEntry[] => (Array.isArray(stored) ? stored as unknown[] : [])
  .filter((one): one is ErrorLogEntry => typeof one === 'object' && one !== null && typeof (one as ErrorLogEntry).code === 'string'
    && typeof (one as ErrorLogEntry).at === 'number' && typeof (one as ErrorLogEntry).surface === 'string')
  .filter((one) => one.at <= now && now - one.at < ERROR_LOG.ms)
  .slice(-ERROR_LOG.size);
export const readErrorLog = async (now = Date.now()): Promise<ErrorLogEntry[]> => errorLogOf(await read<unknown>(KEYS.errorLog), now);
export const appendErrorLog = async (entry: ErrorLogEntry): Promise<void> => {
  await chrome.storage.local.set({ [KEYS.errorLog]: errorLogOf([...await readErrorLog(entry.at), entry], entry.at) });
};
/** An opening waits in `chrome.storage.session`, which content scripts cannot read, until the report page it names takes it.
 *  Taking removes it there, so openings do not pile up in the session quota. The page keeps its copy in its own `sessionStorage`, so a reload still finds it. */
export const openingKey = (id: string): string => `reportOpening:${id}`;
export const takeReportOpening = async (id: string): Promise<ReportOpening | null> => {
  const key = openingKey(id);
  const kept = sessionStorage.getItem(key);
  if (kept !== null) return JSON.parse(kept) as ReportOpening;
  const found = (await chrome.storage.session.get(key))[key] as ReportOpening | undefined;
  if (found === undefined) return null;
  sessionStorage.setItem(key, JSON.stringify(found));
  await chrome.storage.session.remove(key);
  return found;
};
export const putReportOpening = async (id: string, opening: ReportOpening): Promise<void> => {
  await chrome.storage.session.set({ [openingKey(id)]: opening });
};

/** The text Meng read in images stays on this device, under one key per page, for the images where the user looked something up: after a reload, the
 *  looked-up place is underlined again without reading the image again. It goes with the last of its lookups (`pruneOcrLayers`), with sign-out, after
 *  `OCR_DAYS` unused, and past `OCR_PAGES` pages, the least recently used first. A page keeps at most `OCR_LAYERS` images of `OCR_WORDS` words. */
export const OCR_PAGES = 200;
export const OCR_LAYERS = 16;
export const OCR_WORDS = 2_000;
export const OCR_DAYS = 90;
/** A lookup is kept with its image before it is saved: for this long it stays even though the page's marks do not hold it yet. */
export const OCR_GRACE_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
export const ocrKey = (page: PageKey): string => `ocr:${page}`;
export const ocrLayersOf = (stored: unknown): OcrLayers => (typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? stored as OcrLayers : {});
/** The first `OCR_WORDS` words of a text, its shape kept. */
export const cappedText = (text: OcrText): OcrText => {
  let left = OCR_WORDS;
  return text.map((lines) => lines.map((line) => {
    const words = line.words.slice(0, Math.max(0, left));
    left -= words.length;
    return { ...line, words };
  }).filter((line) => line.words.length > 0)).filter((lines) => lines.length > 0);
};
export const keepOcrLayer = (layers: OcrLayers, layer: string, lookupId: LookupId, { text, tones }: OcrRead, at: number): OcrLayers => {
  const next = { ...layers, [layer]: { lookups: [...new Set([...(layers[layer]?.lookups ?? []), lookupId])], text: cappedText(text), tones, at } };
  const kept = Object.entries(next).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0)).slice(0, OCR_LAYERS);
  return Object.fromEntries(kept);
};
/** The layers of a page with only the lookups that still exist (`alive`), save those kept a moment ago, and without the images left with none. */
export const pruneOcrLayers = (layers: OcrLayers, alive: ReadonlySet<LookupId>, now: number): OcrLayers => Object.fromEntries(
  Object.entries(layers)
    .map(([key, layer]) => [key, now - (layer.at ?? 0) < OCR_GRACE_MS ? layer : { ...layer, lookups: layer.lookups.filter((id) => alive.has(id)) }] as const)
    .filter(([, layer]) => layer.lookups.length > 0),
);
/** The pages to drop once `page` was used at `at`: the oldest beyond `OCR_PAGES`, and those unused for `OCR_DAYS`. */
export const ocrPagesAfter = (index: Record<string, number>, page: PageKey | null, at: number): { index: Record<string, number>; dropped: string[] } => {
  const sorted = Object.entries(page === null ? index : { ...index, [page]: at }).sort((a, b) => b[1] - a[1]);
  const kept = sorted.filter(([, used], place) => place < OCR_PAGES && at - used < OCR_DAYS * DAY_MS);
  return { index: Object.fromEntries(kept), dropped: sorted.filter((entry) => !kept.includes(entry)).map(([key]) => key) };
};
export const readOcrLayers = async (page: PageKey): Promise<OcrLayers> => ocrLayersOf(await read<unknown>(ocrKey(page)));
let ocrWriting: Promise<void> = Promise.resolve();
const ocrQueue = (work: () => Promise<void>): Promise<void> => (ocrWriting = ocrWriting.then(work).catch(() => {}));
export const writeOcrLayer = (page: PageKey, layer: string, lookupId: LookupId, given: OcrRead): Promise<void> => ocrQueue(async () => {
  const now = Date.now();
  const { index, dropped } = ocrPagesAfter((await read<Record<string, number>>(KEYS.ocrPages)) ?? {}, page, now);
  await chrome.storage.local.set({ [ocrKey(page)]: keepOcrLayer(await readOcrLayers(page), layer, lookupId, given, now), [KEYS.ocrPages]: index });
  if (dropped.length > 0) await chrome.storage.local.remove(dropped.map(ocrKey as (page: string) => string));
});
/** Drops, on the pages given or on every page kept, the lookups that no longer exist, and the pages unused for `OCR_DAYS`. `alive` throws when it cannot
 *  tell, and that page is left as it is. Every page is gone over at most once a day: the background starts often. */
export const pruneOcrPages = (pages: PageKey[] | 'all', alive: (page: PageKey) => Promise<LookupId[]>): Promise<void> => ocrQueue(async () => {
  const now = Date.now();
  if (pages === 'all') {
    if (now - ((await read<number>(KEYS.ocrSwept)) ?? 0) < DAY_MS) return;
    await chrome.storage.local.set({ [KEYS.ocrSwept]: now });
  }
  const stored = (await read<Record<string, number>>(KEYS.ocrPages)) ?? {};
  const { index, dropped } = ocrPagesAfter(stored, null, now);
  const gone = new Set(dropped);
  for (const page of (pages === 'all' ? Object.keys(index) : pages.filter((one) => one in index)) as PageKey[]) {
    let ids: LookupId[];
    try {
      ids = await alive(page);
    } catch {
      continue;
    }
    const before = await readOcrLayers(page);
    const after = pruneOcrLayers(before, new Set(ids), now);
    if (Object.keys(after).length === 0) gone.add(page);
    else if (Object.keys(after).length !== Object.keys(before).length || Object.entries(after).some(([key, layer]) => layer.lookups.length !== before[key]?.lookups.length)) {
      await chrome.storage.local.set({ [ocrKey(page)]: after });
    }
  }
  if (gone.size === 0) return;
  await chrome.storage.local.set({ [KEYS.ocrPages]: Object.fromEntries(Object.entries(stored).filter(([key]) => !gone.has(key))) });
  await chrome.storage.local.remove([...gone].map(ocrKey as (page: string) => string));
});
export const forgetOcrLayers = (): Promise<void> => ocrQueue(async () => {
  const all = await chrome.storage.local.get(null);
  await chrome.storage.local.remove([KEYS.ocrPages, ...Object.keys(all).filter((key) => key.startsWith('ocr:') || key.startsWith(SCAN_PREFIX))]);
  // Said even when nothing was kept: a Meng PDF tab still open may be about to save the first page it read (`onPdfScansForgotten`).
  await chrome.storage.local.set({ [KEYS.ocrForgotten]: Date.now() });
});

/** A sign-out that began, until the texts it erases are gone. */
export const readSigningOut = async (): Promise<boolean> => await read<unknown>(KEYS.signingOut) === true;
export const writeSigningOut = (on: boolean): Promise<void> => (on ? chrome.storage.local.set({ [KEYS.signingOut]: true }) : chrome.storage.local.remove(KEYS.signingOut));

/** The sentences of videos the AI translated when the reader asked, newest last: on this device only, never synced nor exported. Each cost lookups, so they
 *  are kept until `VIDEO_LINES` newer ones came, or sign-out. */
export const VIDEO_LINES = 1_000;
type VideoLine = [video: string, text: string, translation: string];
export const videoLinesOf = (stored: unknown): VideoLine[] => (Array.isArray(stored) ? stored as unknown[] : [])
  .filter((one): one is VideoLine => Array.isArray(one) && one.length === 3 && one.every((part) => typeof part === 'string')).slice(-VIDEO_LINES);
export const readTranslations = async (video: string): Promise<Record<string, string>> =>
  Object.fromEntries(videoLinesOf(await read<unknown>(KEYS.videoLines)).filter(([of]) => of === video).map(([, text, translation]) => [text, translation]));
let linesWriting: Promise<void> = Promise.resolve();
const inLine = (work: () => Promise<void>): Promise<void> => {
  const done = linesWriting.then(work);
  linesWriting = done.catch(() => {});
  return done;
};
export const keepTranslation = (video: string, text: string, translation: string): Promise<void> => inLine(async () => {
  const others = videoLinesOf(await read<unknown>(KEYS.videoLines)).filter(([of, one]) => of !== video || one !== text);
  await chrome.storage.local.set({ [KEYS.videoLines]: videoLinesOf([...others, [video, text, translation]]) });
});
export const forgetTranslations = (): Promise<void> => inLine(() => chrome.storage.local.remove(KEYS.videoLines));

/** Where the reader left the quick lookup window, by screen layout (`layoutKey`): kept on this device only, never synced nor exported. */
export type QuickPlaces = Record<string, Bounds>;
/** The most screen layouts remembered: a laptop taken to a few desks. The oldest goes first. */
export const QUICK_LAYOUTS = 8;
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
export const quickPlacesOf = (stored: unknown): QuickPlaces => {
  if (typeof stored !== 'object' || stored === null) return {};
  const places: QuickPlaces = {};
  for (const [key, value] of Object.entries(stored).slice(-QUICK_LAYOUTS)) {
    const { left, top, width, height } = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<keyof Bounds, unknown>>;
    if (whole(left) && whole(top) && whole(width) && whole(height) && width > 0 && height > 0) places[key] = { left, top, width, height };
  }
  return places;
};
export const readQuickPlaces = async (): Promise<QuickPlaces> => quickPlacesOf(await read<unknown>(KEYS.quickPlaces));
/** The place of one layout goes last, so the layouts used least recently are the ones dropped past `QUICK_LAYOUTS`. */
export const writeQuickPlace = async (layout: string, bounds: Bounds): Promise<void> => {
  const { [layout]: _old, ...others } = await readQuickPlaces();
  await chrome.storage.local.set({ [KEYS.quickPlaces]: quickPlacesOf({ ...others, [layout]: bounds }) });
};
export const forgetQuickPlaces = (): Promise<void> => chrome.storage.local.remove(KEYS.quickPlaces);
/** What Meng told the reader is new (`news.ts`). Only the background writes it, one change at a time, so a hint counted in one tab is not lost to another. */
export const readNews = async (): Promise<NewsState> => newsOf(await read<unknown>(KEYS.news));
let newsWriting: Promise<unknown> = Promise.resolve();
export const changeNews = (change: (state: NewsState, now: number) => NewsState): Promise<NewsState> => {
  const run = newsWriting.then(async () => {
    const before = await readNews();
    const after = change(before, Date.now());
    if (after !== before) await chrome.storage.local.set({ [KEYS.news]: after });
    return after;
  });
  newsWriting = run.catch(() => {});
  return run;
};
/** "Xem" on the card opens the side panel on "Có gì mới". A panel that opens within `NEWS_VIEW_MS` of the click starts there; one already open hears `show_news`. */
export const NEWS_VIEW_MS = 10_000;
export const askNewsView = async (): Promise<void> => { await chrome.storage.session.set({ [KEYS.newsView]: Date.now() }); };
export const takeNewsView = async (now = Date.now()): Promise<boolean> => {
  const at = (await chrome.storage.session.get(KEYS.newsView))[KEYS.newsView] as number | undefined;
  if (at === undefined) return false;
  await chrome.storage.session.remove(KEYS.newsView);
  return now - at < NEWS_VIEW_MS;
};
/** Who paid for the last lookup of the account signed in, and how its own AI and its group stood then (`background/payer.ts`). Only the background writes it. */
export const readPayer = async (): Promise<PayerState | null> => payerStateOf(await read<unknown>(KEYS.payer));
export const writePayer = (state: PayerState | null): Promise<void> => (state === null ? chrome.storage.local.remove(KEYS.payer) : chrome.storage.local.set({ [KEYS.payer]: state }));
