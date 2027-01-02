import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { IconProvider } from '@meng/ui/components/icon-provider';
import type { PageMarks } from '@meng/client';
import { Button } from '@meng/ui/components/button';
import { IconButton } from '@meng/ui/components/icon-button';
import type { Translate } from '@meng/ui/i18n';
import { errorText } from '@meng/ui/i18n';
import { X } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';
import type { Surfaced } from '../content/page.ts';
import { runSurface } from '../content/page.ts';
import type { CardEvent } from '../content/popup.ts';
import { endRect } from '../content/popup.ts';
import { movesSelection, onSelection } from '../content/surface.ts';
import type { ContentRequest, ErrorLogEntry, PdfRequest, PdfSlice, PdfTab, PdfTabRequest, Reply } from '../protocol.ts';
import type { RecentFiles, RecentSource } from '@meng/store-idb';
import { openRecentFiles } from '@meng/store-idb';
import {
  forgetPdfScans, onPdfScansForgotten, readExtensionPrefs, readPdfFile, readPdfNotes, readPdfScans, readPdfView, readPdfViews, readScanIndex, writePdfFile, writePdfNotes, writePdfScan,
  writePdfView, writeScanIndex,
} from '../storage.ts';
import { codeOf, logError, openReport, startPage, usePrefs, useTranslate } from './call.ts';
import type { Menu, Notice, OpenWays, SaveState, ScanWay } from './pdf/chrome.tsx';
import { Dock, DropCover, EmptyScreen, LoadScreen, PasswordForm, StatusPill } from './pdf/chrome.tsx';
import { DOCK, onGreyArea, scrollRun, scrollStep } from './pdf/dock.ts';
import type { Engine, FindResult, PaneId } from './pdf/engine.ts';
import { createEngine } from './pdf/engine.ts';
import type { NoteColor, PdfNote } from './pdf/notes.ts';
import { joinNotes, notesKey, notesOf } from './pdf/notes.ts';
import type { History, StepKind } from './pdf/history.ts';
import { changesOf, emptyHistory, focusOf, historyKey, record, redo, undo } from './pdf/history.ts';
import { spanFits } from './pdf/across.ts';
import type { Place } from './pdf/place.ts';
import { besideNote, peekPlace } from './pdf/place.ts';
import type { Pictures } from './pdf/images.ts';
import { pictureAt } from './pdf/images.ts';
import type { ScanRun, ScanState } from './pdf/scan-run.ts';
import { startScanRun } from './pdf/scan-run.ts';
import type { Scanner } from './pdf/scanner.ts';
import { createScanner } from './pdf/scanner.ts';
import { guessWord } from './pdf/guess.ts';
import { scanRead, scanWordAt } from './pdf/scan-layer.ts';
import { OPEN_CANCELLED } from './pdf/open-error.ts';
import { urlsOf } from './pdf/url.ts';
import type { FileNote, SaveGuard } from './pdf/file-notes.ts';
import { knownHere, sameBytes, sameNote, signatureOf, signedToEnd } from './pdf/file-notes.ts';
import { fingerprintOf, guardOf, headless, placeNotes, readNotes, rewrite, scanFile } from './pdf/save.ts';
import type { Spot } from './pdf/notes-ui.tsx';
import { HighlightTools, NoteCard, NotePeek, SelectionHint, SelectionToolbar, lightNote, noteAt, noteKeeper, overlaps, paintNotes, spanOf, toolbarSpot } from './pdf/notes-ui.tsx';
import type { Chapter } from './pdf/outline.ts';
import { chapterAt, chaptersOf } from './pdf/outline.ts';
import type { Recent } from './pdf/recent.ts';
import { recentId } from './pdf/recent.ts';
import { Sidebar } from './pdf/sidebar.tsx';
import { clampRatio } from './pdf/view.ts';
import { extensionSettingsUrl, fileSwitchLabel } from './file-access.ts';
import { pickedOf, takePicked, viewerFileOf } from './reader-link.ts';
import './styles.css';
import './viewer.css';

/** The file comes from disk, or from a tab that has it open (Constraint 19). */
let snapToWord = true;
const ask = async <T,>(message: unknown): Promise<T> => {
  const reply = await chrome.runtime.sendMessage(message) as Reply<T> | undefined;
  if (reply === undefined) throw new Error('the background did not answer');
  if (!reply.ok) throw reply.error;
  return reply.value;
};
/** The reader's own cards (the highlight strip and the note editor) and Meng's lookup card take turns: one shows at a time. */
type Cards = { busy(): boolean; onLookup(): void };
type PictureHost = { on(at: { x: number; y: number }): boolean; altM(at: { x: number; y: number }): void };
const start = async (engine: Engine, cards: Cards, pictures: PictureHost): Promise<Surfaced> => {
  snapToWord = (await readExtensionPrefs()).snapToWord;
  chrome.storage.onChanged.addListener(() => { void readExtensionPrefs().then((prefs) => { snapToWord = prefs.snapToWord; }); });
  const tab = await chrome.tabs.getCurrent();
  return runSurface({
    surface: engine.surface,
    regions: engine.regions,
    owns: engine.owns,
    top: true,
    tabId: tab?.id ?? null,
    where: 'pdf',
    link: {
      marks: (page) => ask<PageMarks>({ type: 'call', method: 'pageMarks', args: [page] }),
      prefs: readExtensionPrefs,
      listen: (listener) => chrome.runtime.onMessage.addListener((message, _sender, respond) => listener(message, respond)),
      notify: (notice) => { chrome.runtime.sendMessage(notice).catch(() => {}); },
    },
    connect: () => {
      const port = chrome.runtime.connect({ name: 'lookup' });
      return {
        post: (message) => port.postMessage(message),
        onEvent: (listener) => port.onMessage.addListener((event: CardEvent) => listener(event)),
        onClose: (listener) => port.onDisconnect.addListener(() => listener()),
      };
    },
    alive: () => chrome.runtime?.id !== undefined,
    request: (request) => ask(request),
    busy: cards.busy,
    onLookup: cards.onLookup,
    pictures,
    scanAt: (range) => {
      const found = scanRead(range);
      return found === null ? null : { ...found, guess: () => (found.unsure ? guessWord(found.read, engine.vocabulary()) : null) };
    },
  });
};

/** A long file takes a while to fetch, and Meng reads the text of every page to find lookups on pages not yet rendered, so the viewer says what it is doing. */
type Progress =
  | { step: 'fetching'; loaded: number; total: number }
  | { step: 'linking' }
  | { step: 'opening' }
  | { step: 'reading'; done: number; total: number };
type Report = (progress: Progress) => void;

const SLICE = 4 * 1024 * 1024;
const tabIds = async (): Promise<number[]> => (await chrome.tabs.query({})).flatMap((tab) => (tab.id === undefined ? [] : [tab.id]));
const sliceOf = (tabId: number, url: string, offset: number): Promise<PdfSlice | null> => {
  const request: PdfRequest = { type: 'pdf_bytes', url, offset, length: SLICE };
  return (chrome.tabs.sendMessage(tabId, request, { frameId: 0 }) as Promise<PdfSlice | null | undefined>).then((slice) => slice ?? null, () => null);
};
async function readTab(tabId: number, url: string, first: PdfSlice, report: Report): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(first.size);
  let slice: PdfSlice | null = first;
  for (let offset = 0; offset < bytes.length; offset += SLICE) {
    report({ step: 'fetching', loaded: offset, total: bytes.length });
    if (offset > 0) slice = await sliceOf(tabId, url, offset);
    if (slice === null) throw { code: 'viewer_tab_closed' };
    bytes.set(Uint8Array.from(atob(slice.base64), (char) => char.charCodeAt(0)), offset);
  }
  return bytes.buffer;
}
async function fromTab(url: string, report: Report): Promise<ArrayBuffer | null> {
  const firsts = await Promise.all((await tabIds()).map(async (tabId) => ({ tabId, slice: await sliceOf(tabId, url, 0) })));
  const found = firsts.find((one) => one.slice !== null);
  return found === undefined ? null : readTab(found.tabId, url, found.slice!, report);
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const LINK = { poll: 400, settle: 2500, limit: 30_000 };
/** A file from "Gần đây" that no tab has open: the viewer opens its URL in a background tab, reads the file from that tab as from any other (`PdfRequest`), then closes the tab.
 *  A link that expired or leads to a sign-in page loads a page that is not a PDF, so its tab never answers `PdfTabRequest`. */
async function fromNewTab(url: string, report: Report): Promise<ArrayBuffer> {
  report({ step: 'linking' });
  const tab = await chrome.tabs.create({ url, active: false });
  const tabId = tab.id;
  if (tabId === undefined) throw { code: 'viewer_link_gone' };
  try {
    const started = Date.now();
    let loadedAt: number | null = null;
    while (Date.now() - started < LINK.limit) {
      await pause(LINK.poll);
      const now = await chrome.tabs.get(tabId).catch(() => null);
      if (now === null) throw { code: 'viewer_link_gone' };
      const request: PdfTabRequest = { type: 'pdf_tab' };
      const shown = await (chrome.tabs.sendMessage(tabId, request, { frameId: 0 }) as Promise<PdfTab | undefined>).catch(() => undefined);
      if (shown !== undefined && typeof shown.url === 'string') {
        const first = await sliceOf(tabId, shown.url, 0);
        if (first === null) throw { code: 'viewer_link_gone' };
        return await readTab(tabId, shown.url, first, report);
      }
      if (now.status === 'complete') loadedAt ??= Date.now();
      if (loadedAt !== null && Date.now() - loadedAt > LINK.settle) break;
    }
    throw { code: 'viewer_link_gone' };
  } finally {
    void chrome.tabs.remove(tabId).catch(() => {});
  }
}
async function pdfTabs(): Promise<PdfTab[]> {
  const request: PdfTabRequest = { type: 'pdf_tab' };
  const answers = await Promise.all((await tabIds()).map((tabId) => (chrome.tabs.sendMessage(tabId, request, { frameId: 0 }) as Promise<PdfTab | undefined>).catch(() => undefined)));
  const seen = new Set<string>();
  return answers.filter((one): one is PdfTab => one !== undefined && typeof one.url === 'string' && !seen.has(one.url) && seen.add(one.url) !== undefined);
}


const MB = 1024 * 1024;
const mb = (bytes: number): string => (bytes / MB).toFixed(1);
const progressShare = (progress: Progress): number | null => {
  switch (progress.step) {
    case 'fetching':
      return progress.total === 0 ? 0 : progress.loaded / progress.total;
    case 'linking':
    case 'opening':
      return null;
    case 'reading':
      return progress.total === 0 ? 0 : progress.done / progress.total;
  }
};
const progressText = (t: Translate, progress: Progress): string => {
  switch (progress.step) {
    case 'fetching':
      return t('viewer.fetching', { loaded: mb(progress.loaded), total: mb(progress.total) });
    case 'linking':
      return t('viewer.openingLink');
    case 'opening':
      return t('viewer.opening');
    case 'reading':
      return t('viewer.reading', { done: progress.done, total: progress.total });
  }
};

type Handle = FileSystemFileHandle;
/** The file as it is on disk (`original`, which a save rewrites) and Meng's highlights found in it (`inFile`, null before they are looked for).
 *  `data` is what the viewer shows: the file without Meng's highlights once they are found, since Meng draws them itself. */
type Kept = { original: Uint8Array; inFile: FileNote[] | null };
type Loaded = { data: ArrayBuffer; url: string | null; title: string; source: RecentSource<Handle> | null; kept?: Kept };
type Load = () => Promise<Loaded>;
const nameOf = (target: URL): string => decodeURIComponent(target.pathname.split('/').pop() || target.host);
const parsed = (url: string): URL | null => { try { return new URL(url); } catch { return null; } };
/** `url` may be typed without its scheme (`urlsOf`): each way of reading it is looked for in the open tabs. `reopen`: when no tab has it open, the viewer
 *  opens it in a tab of its own (`fromNewTab`), as for a file from "Gần đây" or a URL pasted, instead of asking the user to. */
const fromUrl = (url: string, report: Report, reopen = false): Load => async () => {
  const targets = urlsOf(url).flatMap((one) => parsed(one) ?? []);
  const first = targets[0];
  if (first?.protocol === 'file:') return fromPath(first, report);
  if (first === undefined || (first.protocol !== 'https:' && first.protocol !== 'http:')) throw { code: 'viewer_http_only' };
  const web = (target: URL, data: ArrayBuffer): Loaded => ({ data, url: target.href, title: nameOf(target), source: { kind: 'web', url: target.href } });
  for (const target of targets) {
    if (target.protocol !== 'https:' && target.protocol !== 'http:') continue;
    const data = await fromTab(target.href, report);
    if (data !== null) return web(target, data);
  }
  if (!reopen) throw { code: 'viewer_no_tab' };
  return web(first, await fromNewTab(first.href, report));
};
const isPdf = (file: File): boolean => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
const hasFiles = (event: { dataTransfer: DataTransfer }): boolean => event.dataTransfer.types.includes('Files');
const typingIn = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement);
/** How long a short note shows, and the line that Meng finished reading a page or the file. */
const INFO_MS = 3_500;
const SCANNED_MS = 6_000;
/** How long the line after a delete stays, unless the pointer rests on it or the reader does something else. Undo stays as long as the tab. */
const DELETED_MS = 4_000;
/** The sizes the note card, the highlight toolbar and the preview are placed for (`besideNote`, `peekPlace`), and how far past the highlight's end they reach. */
const CARD = { width: 300, height: 170, reach: 100 };
const TOOLS = { width: 236, height: 38, reach: 'start' as const };
const PEEK = { width: 240, height: 70, rest: 300 };
const undoKeys = (): string => (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘Z' : 'Ctrl+Z');
/** What the reader asked of a picture Meng had not read yet (a double click picks the word, Alt+M looks it up), done once its page is read. */
type ScanWait = { pageIndex: number; x: number; y: number; then: 'pick' | 'lookup' | null };
/** A line on a page Meng read: done (the first page read in this file), or nothing came out of it, said once per page. Or the whole file is read. */
type ScanNote = { kind: 'done' | 'unreadable'; pageIndex: number } | { kind: 'finished'; unreadable: number[] };
/** A file on this computer that Chrome showed at a `file://` URL. Chrome lets an extension page read such a URL once "Allow access to file URLs" is on,
 *  the same switch that lets the content script tell the side panel about the tab. The file is read again each time, never copied.
 *  The document opens with no URL, as a picked file does, so a lookup in it carries no path on disk to the server; only "Gần đây", on the device, keeps the URL. */
async function fromPath(target: URL, report: Report): Promise<Loaded> {
  if (!await chrome.extension.isAllowedFileSchemeAccess()) throw { code: 'viewer_file_access' };
  report({ step: 'opening' });
  const response = await fetch(target.href).catch(() => null);
  if (response === null || !response.ok) throw { code: 'viewer_file_gone' };
  return { data: await response.arrayBuffer(), url: null, title: nameOf(target), source: { kind: 'path', url: target.href } };
}
/** A file on this computer, through the handle Chrome gave when it was picked or dropped. The file is read again each time, never copied. */
const fromHandle = (handle: Handle, ask: boolean): Load => async () => {
  let state = await handle.queryPermission({ mode: 'read' });
  if (state !== 'granted' && ask) state = await handle.requestPermission({ mode: 'read' });
  if (state !== 'granted') throw { code: 'viewer_file_denied' };
  const picked = await handle.getFile().catch(() => { throw { code: 'viewer_file_gone' }; });
  return { data: await picked.arrayBuffer(), url: null, title: picked.name, source: { kind: 'local', handle } };
};
let recentFiles: Promise<RecentFiles<Handle>> | null = null;
const recentStore = (): Promise<RecentFiles<Handle>> => (recentFiles ??= openRecentFiles<Handle>());
/** A file this device saved notes into: Meng's highlights are read and taken out before it shows, so they are not drawn twice and the page does not
 *  open a second time. Any other file shows at once and is read for them after (`readFile`). */
async function stripKnown(original: Uint8Array): Promise<{ kept: Kept; data: ArrayBuffer } | null> {
  try {
    const fingerprint = await fingerprintOf(original);
    if (fingerprint === null || await readPdfFile(fingerprint) === null) return null;
    const scanned = await scanFile(original);
    if (scanned === null) return null;
    const shown = scanned.notes.length === 0 ? original.slice() : await rewrite(original, scanned.notes, []);
    return { kept: { original, inFile: scanned.notes }, data: shown.buffer as ArrayBuffer };
  } catch {
    return null;
  }
}

type Scale = { value: string; percent: number };
const AUTO: Scale = { value: 'auto', percent: 100 };

function Viewer() {
  const prefs = usePrefs();
  const t = useTranslate(prefs);
  const container = useRef<HTMLDivElement>(null);
  const second = useRef<HTMLDivElement>(null);
  const panesBox = useRef<HTMLDivElement>(null);
  const reading = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const engineRef = useRef<Promise<Engine> | null>(null);
  const channel = useRef<Promise<Surfaced> | null>(null);
  /** A report from the reader carries its last lookup, which the user may attach as "Chỗ bạn vừa tra". */
  const reportFromPdf = async (error: ErrorLogEntry | null) => {
    const spot = await (channel.current ?? Promise.resolve(null)).then((one) => one?.lastLookup() ?? null, () => null);
    openReport({ from: 'pdf', kind: 'bug', error, spot, url: spot?.url ?? null, lookup: null });
  };
  const [engine, setEngine] = useState<Engine | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  /** A file open in Meng PDF counts as trying it: "Có gì mới" marks it tried and no tip names it again. */
  useEffect(() => { if (pdf !== null) chrome.runtime.sendMessage({ type: 'news_used', feature: 'pdf' } satisfies ContentRequest).catch(() => {}); }, [pdf]);
  const [title, setTitle] = useState('');
  /** A file locked with a password waits for the reader to type it. */
  /** Counts opens, so an open that a newer one replaced says nothing. */
  const opens = useRef(0);
  const asking = useRef<((typed: string | null) => void) | null>(null);
  const [locked, setLocked] = useState<{ name: string; wrong: boolean; answer: (typed: string | null) => void } | null>(null);
  const [error, setError] = useState<{ title?: string; text: string; retry: Load | null; actions: Array<{ label: string; run: () => void }>; actionsFor?: (code: string) => Array<{ label: string; run: () => void }> } | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [page, setPage] = useState(1);
  const pageNow = useRef(1);
  pageNow.current = page;
  const [scale, setScale] = useState<Scale>(AUTO);
  const [sidebar, setSidebar] = useState(false);
  const [chapters, setChapters] = useState<Chapter[] | null>(null);
  const [finding, setFinding] = useState(false);
  const [findFocus, setFindFocus] = useState(0);
  const [found, setFound] = useState<FindResult | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [menu, setMenu] = useState<Menu>(null);
  const [dragging, setDragging] = useState(false);
  /** Counts the elements a dragged file entered and has not left, so moving over a child does not hide the drop frame. */
  const drags = useRef(0);
  const [split, setSplit] = useState(false);
  const [ratio, setRatio] = useState(0.5);
  const [activePane, setActivePane] = useState<PaneId>(0);
  const [tabs, setTabs] = useState<PdfTab[] | null>(null);
  const [recent, setRecent] = useState<Recent[] | null>(null);
  const [recentAt, setRecentAt] = useState(0);
  /** What each pane shows, so the dock can show the active pane's page and zoom, and each pane head its own page. */
  const panes = useRef<{ page: number; scale: Scale }[]>([{ page: 1, scale: AUTO }, { page: 1, scale: AUTO }]);
  const [panePages, setPanePages] = useState<[number, number]>([1, 1]);
  const secondStart = useRef(1);
  const [notes, setNotes] = useState<PdfNote[]>([]);
  const [toolbar, setToolbar] = useState<{ spot: Spot; quote: NonNullable<ReturnType<Engine['quote']>>; range: Range } | null>(null);
  /** The note card of a highlight, open from its bubble or the toolbar; `editing`: it opens to write. */
  const [editing, setEditing] = useState<{ id: string; place: Place; editing: boolean } | null>(null);
  /** A highlight clicked on the page: the toolbar under it (color, Ghi chú, Tra, delete). */
  const [picked, setPicked] = useState<{ id: string; place: Place } | null>(null);
  /** The note whose bubble the pointer rests on: its first lines show over the bubble. */
  const [glance, setGlance] = useState<{ id: string; place: Place } | null>(null);
  /** A selection over more than two pages, which neither a highlight nor a lookup takes: a line says so where the strip would be. */
  const [cross, setCross] = useState<Spot | null>(null);
  /** The line after a delete ("Hoàn tác ⌘Z"), until it fades, the reader does something else, or undoes. */
  const [deleted, setDeleted] = useState<{ withNote: boolean } | null>(null);
  const deletedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** What an undo or a redo just did, said for a moment in a small dark line. `key` starts it again for the next one. */
  const [quiet, setQuiet] = useState<{ text: string; key: number } | null>(null);
  const quietTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Each open file's steps, for Cmd/Ctrl+Z, kept in this tab only. */
  const histories = useRef(new Map<string, History>());
  /** A round of writing in the note card, from where its text began, so it becomes one step when it ends. */
  const writing = useRef<{ id: string; text: string } | null>(null);
  /** A highlight an undo or a redo touched, to show and flash once its page is drawn. */
  const pendingFlash = useRef<{ id: string; pageIndex: number } | null>(null);
  const ringed = useRef<string | null>(null);
  /** A short line on why a key did nothing (Ctrl+S on a file that takes no notes). */
  const [info, setInfo] = useState<string | null>(null);
  const infoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** What the viewer has learnt of each page's pictures, so Alt+M can answer at once. */
  const pictures = useRef(new Map<number, Pictures>());
  /** Meng reading the words in the file's pictures, on this device (`startScanRun`), and where that stands. One reader serves every file of the tab. */
  const scanner = useRef<Scanner | null>(null);
  const scanRun = useRef<ScanRun | null>(null);
  /** Stops listening for the scans of the open file being erased elsewhere (`onPdfScansForgotten`). */
  const unheard = useRef<(() => void) | null>(null);
  const [scan, setScan] = useState<ScanState | null>(null);
  const [scanWait, setScanWait] = useState<ScanWait | null>(null);
  const [scanNote, setScanNote] = useState<ScanNote | null>(null);
  /** The pages whose "nothing came out" line was said, and whether the "done" line was, in this file. */
  const scanTold = useRef<{ pages: Set<number>; done: boolean; finished: boolean }>({ pages: new Set(), done: false, finished: false });
  /** "Hiện chữ mờ": the words Meng is not sure it read right get a dotted line. */
  const [unsureShown, setUnsureShown] = useState(false);
  const busy = useRef(false);
  busy.current = toolbar !== null || picked !== null || editing !== null;
  const cards = useRef<Cards>({
    busy: () => busy.current,
    onLookup: () => {
      setToolbar(null);
      setPicked(null);
      setEditing(null);
      setGlance(null);
    },
  });
  const live = useRef<{ engine: Engine | null; notes: PdfNote[]; fingerprint: string | null; pages: number; recentId: string | null }>({ engine: null, notes: [], fingerprint: null, pages: 0, recentId: null });
  live.current.notes = notes;
  const ranges = useRef(new Map<string, Range[]>());
  /** The file being read, for saving the notes into it. `locked`: a password opened it, and Meng does not write such a file. `guard`: why it is not
   *  written in place, null until the file has been read for it. */
  const held = useRef<{ kept: Kept; source: RecentSource<Handle> | null; title: string; locked: boolean; guard: SaveGuard | null; fingerprint: string | null; open: number } | null>(null);
  const [guard, setGuard] = useState<SaveGuard | null>(null);
  /** The notes the file itself holds, as `signatureOf` writes them; null until the file has been read for them. */
  const [inFile, setInFile] = useState<string | null>(null);
  const [saving, setSaving] = useState<'idle' | 'saving' | { saved: string }>('idle');
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** A highlight to open in the editor once its page has rendered: one just made, or one picked in the sidebar. */
  const pendingOpen = useRef<{ id: string; focus: boolean; scroll: boolean } | null>(null);

  // ---- The dock: shown, collapsed to the page number, and what holds it open (DOCK in pdf/dock.ts). ----
  const [dockShown, setDockShown] = useState(true);
  const [dockHover, setDockHover] = useState(false);
  const peek = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpUntil = useRef(0);
  const reveal = useCallback((ms?: number) => {
    if (peek.current !== null) clearTimeout(peek.current);
    peek.current = ms === undefined ? null : setTimeout(() => {
      peek.current = null;
      setDockShown(false);
    }, ms);
    setDockShown(true);
  }, []);
  const conceal = useCallback(() => {
    if (peek.current !== null) clearTimeout(peek.current);
    peek.current = null;
    setDockShown(false);
  }, []);
  /** A jump moves the page without the reader scrolling: the scrolls it causes do not hide or show the dock. */
  const jump = useCallback(() => { jumpUntil.current = Date.now() + DOCK.jumpQuiet; }, []);
  const dockOpen = pdf === null || dockShown || dockHover || menu !== null || finding;

  /** The pane the reader acts in, whose copy of a highlight its card and toolbar stand by. */
  const activeBox = (): HTMLElement | null => (live.current.engine?.active() === 1 ? second.current : container.current);
  /** The first and last lines of a highlight in the active pane, as drawn now. */
  const linesOf = (id: string): { first: DOMRect; last: DOMRect } | null => {
    const list = ranges.current.get(id) ?? [];
    const box = activeBox();
    const mine = list.filter((range) => box?.contains(range.startContainer) === true);
    const rects = (mine.length > 0 ? mine : list).flatMap((range) => [...range.getClientRects()]).filter((rect) => rect.width > 0 && rect.height > 0);
    return rects.length === 0 ? null : { first: rects[0]!, last: rects[rects.length - 1]! };
  };
  const view = () => ({ width: window.innerWidth, height: window.innerHeight });
  /** The note card of a highlight, under its last line or over its first, never on it. */
  const openCard = useCallback((id: string, write: boolean) => {
    const lines = linesOf(id);
    if (lines === null) return;
    setPicked(null);
    setGlance(null);
    setToolbar(null);
    setEditing({ id, place: besideNote(lines.first, lines.last, CARD, view(), CARD.reach), editing: write });
  }, []);
  /** A highlight clicked on the page: the toolbar under it. */
  const openTools = useCallback((id: string) => {
    const lines = linesOf(id);
    if (lines === null) return;
    setEditing(null);
    setGlance(null);
    setPicked({ id, place: besideNote(lines.first, lines.last, TOOLS, view(), TOOLS.reach) });
  }, []);
  /** The preview waits until the pointer rests on a bubble (`PEEK.rest`), so a pointer crossing a page full of notes makes nothing flicker. Focus shows it at once. */
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bubbleHooks = useRef({
    open: (id: string) => {
      if (peekTimer.current !== null) clearTimeout(peekTimer.current);
      openCard(id, false);
    },
    hover: (id: string, bubble: HTMLElement | null, by: 'pointer' | 'focus') => {
      if (peekTimer.current !== null) clearTimeout(peekTimer.current);
      peekTimer.current = null;
      if (bubble === null) return setGlance((now) => (now?.id === id ? null : now));
      const show = () => {
        peekTimer.current = null;
        const note = live.current.notes.find((one) => one.id === id);
        const lines = linesOf(id);
        if (note === undefined || lines === null || busy.current || !bubble.isConnected) return;
        setGlance({ id, place: peekPlace(bubble.getBoundingClientRect(), lines.first, lines.last, PEEK, view()) });
      };
      if (by === 'focus') show();
      else peekTimer.current = setTimeout(show, PEEK.rest);
    },
  });
  useEffect(() => () => { if (peekTimer.current !== null) clearTimeout(peekTimer.current); }, []);
  const noteLabel = useRef('');
  noteLabel.current = t('viewer.openNote');
  const keeper = useRef<ReturnType<typeof noteKeeper> | null>(null);
  useEffect(() => {
    keeper.current = noteKeeper();
    return () => {
      keeper.current?.stop();
      keeper.current = null;
    };
  }, []);
  const paintNow = useCallback(() => {
    const made = live.current.engine;
    const box = panesBox.current;
    if (made === null || box === null) return;
    ranges.current = paintNotes(made, live.current.notes, box, noteLabel.current, bubbleHooks.current, keeper.current ?? undefined);
    lightNote(box, ringed.current, 'ring');
    const pending = pendingOpen.current;
    const range = pending === null ? undefined : ranges.current.get(pending.id)?.[0];
    if (pending !== null && range !== undefined) {
      pendingOpen.current = null;
      if (pending.scroll) {
        jump();
        range.startContainer.parentElement?.scrollIntoView({ block: 'center' });
      }
      const note = live.current.notes.find((one) => one.id === pending.id);
      requestAnimationFrame(() => (pending.focus || note?.note.trim() !== '' ? openCard(pending.id, pending.focus) : openTools(pending.id)));
    }
    const flash = pendingFlash.current;
    const shown = flash === null ? undefined : ranges.current.get(flash.id)?.[0];
    if (flash !== null && shown !== undefined) {
      pendingFlash.current = null;
      const rect = shown.getBoundingClientRect();
      const pane = activeBox()?.getBoundingClientRect();
      if (pane !== undefined && (rect.bottom < pane.top || rect.top > pane.bottom)) {
        jump();
        shown.startContainer.parentElement?.scrollIntoView({ block: 'center' });
      }
      lightNote(box, flash.id, 'flash');
    }
  }, [openCard, openTools, jump]);
  const painting = useRef<number | null>(null);
  const schedulePaint = useCallback(() => {
    if (painting.current !== null) return;
    painting.current = requestAnimationFrame(() => {
      painting.current = null;
      paintNow();
    });
  }, [paintNow]);
  useEffect(() => { paintNow(); }, [notes, paintNow]);
  // The highlight whose card, toolbar or preview is open wears a ring.
  const ring = editing?.id ?? picked?.id ?? glance?.id ?? null;
  useEffect(() => {
    ringed.current = ring;
    if (panesBox.current !== null) lightNote(panesBox.current, ring, 'ring');
  }, [ring]);
  const hideDeleted = () => {
    if (deletedTimer.current !== null) clearTimeout(deletedTimer.current);
    deletedTimer.current = null;
    setDeleted(null);
  };
  /** The line after a delete fades after `DELETED_MS`; the pointer resting on it holds it (`hold`). */
  const holdDeleted = (hold: boolean) => {
    if (deletedTimer.current !== null) clearTimeout(deletedTimer.current);
    deletedTimer.current = hold ? null : setTimeout(hideDeleted, DELETED_MS);
  };
  const say = (text: string) => {
    if (quietTimer.current !== null) clearTimeout(quietTimer.current);
    setQuiet((now) => ({ text, key: (now?.key ?? 0) + 1 }));
    quietTimer.current = setTimeout(() => setQuiet(null), 1_800);
  };
  const historyOf = (fingerprint: string): History => histories.current.get(fingerprint) ?? emptyHistory();
  /** A round of writing in the note card ends: what changed in its text is one step. */
  const endWriting = () => {
    const was = writing.current;
    writing.current = null;
    const fingerprint = live.current.fingerprint;
    const note = was === null ? undefined : live.current.notes.find((one) => one.id === was.id);
    if (was === null || note === undefined || fingerprint === null || note.note === was.text) return;
    histories.current.set(fingerprint, record(historyOf(fingerprint), { kind: 'note', changes: [{ before: { ...note, note: was.text }, after: note }] }));
    hideDeleted();
  };
  /** Saves the highlights at once. `kind` makes the change a step of the file's history, which Cmd/Ctrl+Z takes back; any step but a delete puts the line
   *  after a delete away. */
  const saveNotes = (next: PdfNote[], kind: StepKind | null = null) => {
    // A step taken while a note is being written (a colour picked in its card) comes after the text typed so far: that text is a step first, and the
    // round of writing goes on from it, so taking the colour back never brings back text that was taken back.
    const open = kind === null ? null : writing.current;
    if (open !== null) {
      endWriting();
      const now = live.current.notes.find((one) => one.id === open.id);
      if (now !== undefined) writing.current = { id: open.id, text: now.note };
    }
    const fingerprint = live.current.fingerprint;
    if (kind !== null && fingerprint !== null) histories.current.set(fingerprint, record(historyOf(fingerprint), { kind, changes: changesOf(live.current.notes, next) }));
    if (kind !== null && kind !== 'delete') hideDeleted();
    live.current.notes = next;
    setNotes(next);
    if (fingerprint !== null) void writePdfNotes(fingerprint, next);
  };
  /** Deletes a highlight and its note at once: no question, since Cmd/Ctrl+Z brings it back for as long as the tab is open. */
  const deleteNote = (id: string) => {
    endWriting();
    const note = live.current.notes.find((one) => one.id === id);
    if (note === undefined) return;
    setEditing(null);
    setPicked(null);
    setGlance(null);
    saveNotes(live.current.notes.filter((one) => one.id !== id), 'delete');
    if (quietTimer.current !== null) clearTimeout(quietTimer.current);
    setQuiet(null);
    setDeleted({ withNote: note.note.trim() !== '' });
    holdDeleted(false);
  };
  /** Takes back the last step of the open file (`back`), or makes the last one taken back again. The highlight it touched is shown and flashes once. */
  const stepHistory = (back: boolean) => {
    endWriting();
    const fingerprint = live.current.fingerprint;
    if (fingerprint === null) return;
    const done = back ? undo(historyOf(fingerprint), live.current.notes) : redo(historyOf(fingerprint), live.current.notes);
    if (done === null) return say(t(back ? 'viewer.nothingToUndo' : 'viewer.nothingToRedo'));
    histories.current.set(fingerprint, done.history);
    hideDeleted();
    setEditing(null);
    setPicked(null);
    setGlance(null);
    setToolbar(null);
    saveNotes(done.notes);
    say(t(back ? 'viewer.undone' : 'viewer.redone', { what: t(`viewer.step.${done.step.kind}`) }));
    const focus = focusOf(done.step, back);
    if (focus === null) return;
    const drawn = ranges.current.has(focus.note.id);
    if (focus.present) pendingFlash.current = { id: focus.note.id, pageIndex: focus.note.pageIndex };
    // A highlight far from the pages drawn: its page is shown first.
    if (!drawn && live.current.engine !== null && Math.abs(live.current.engine.page(live.current.engine.active()) - 1 - focus.note.pageIndex) > 1) {
      jump();
      live.current.engine.goTo(focus.note.pageIndex + 1);
    }
  };
  const stepRef = useRef(stepHistory);
  stepRef.current = stepHistory;
  const tell = (text: string) => {
    if (infoTimer.current !== null) clearTimeout(infoTimer.current);
    setInfo(text);
    infoTimer.current = setTimeout(() => setInfo(null), INFO_MS);
  };
  /** The file closed: Meng stops reading its pictures, and what it was saying of them goes. */
  const endScan = () => {
    unheard.current?.();
    unheard.current = null;
    const run = scanRun.current;
    scanRun.current = null;
    if (run !== null && run.state().reading !== null) scanner.current?.stop();
    run?.close();
    setScan(null);
    setScanWait(null);
    setScanNote(null);
    scanTold.current = { pages: new Set(), done: false, finished: false };
  };
  /** What this device kept of the open file's scans is erased, here ("Xoá") or elsewhere (another tab, sign-out): Meng stops reading, erases what a page
   *  being saved meanwhile may have written back, and leaves the words drawn on the pages until the file opens again. */
  const forgetScans = (fingerprint: string) => {
    unheard.current?.();
    unheard.current = null;
    if (scanRun.current !== null && scanRun.current.state().reading !== null) scanner.current?.stop();
    scanRun.current?.forget();
    scanRun.current = null;
    void forgetPdfScans(fingerprint);
    setScan(null);
    setScanNote(null);
    setScanWait(null);
  };
  /** Meng starts on the pictures of a file just open: what this device kept of it is drawn at once, and the page in view is read if it needs to be. */
  const beginScan = async (made: Engine, fingerprint: string, pages: number, mine: number) => {
    scanner.current ??= createScanner();
    const reader = scanner.current;
    const run = await startScanRun({
      pages,
      targets: (pageIndex) => made.scanTargets(pageIndex),
      read: (page, crops) => reader.read(page, crops),
      apply: (pageIndex, scanned) => { if (mine === opens.current) made.setScan(pageIndex, scanned); },
      load: (list) => readPdfScans(fingerprint, list),
      save: (pageIndex, scanned) => writePdfScan(fingerprint, pageIndex, scanned),
      index: { read: () => readScanIndex(fingerprint), write: (index) => writeScanIndex(fingerprint, index) },
      onState: (state) => { if (mine === opens.current) setScan(state); },
    }).catch(() => null);
    if (run === null) return;
    if (mine !== opens.current) return run.close();
    scanRun.current = run;
    unheard.current?.();
    unheard.current = onPdfScansForgotten(fingerprint, () => { if (scanRun.current === run) forgetScans(fingerprint); });
    // A file opened again shows what was read before without a word: only a page read now is told about.
    scanTold.current.done = run.state().kept > 0;
    scanTold.current.finished = run.state().finished;
    run.want([pageNow.current - 1, pageNow.current]);
  };
  /** The pictures of a page, from what the viewer knows or read once from the file. */
  const learnPictures = useCallback(async (pageIndex: number): Promise<Pictures | null> => {
    const known = pictures.current.get(pageIndex);
    if (known !== undefined && known.textless !== null) return known;
    const made = live.current.engine;
    const found = made === null ? null : await made.picturesOn(pageIndex);
    if (found !== null && made === live.current.engine) pictures.current.set(pageIndex, found);
    return found;
  }, []);
  /** Whether a point is on a picture of a page Meng has not read (or read nothing in), from what the viewer knows already: Alt+M must answer at once. */
  const pictureUnread = useCallback((at: { x: number; y: number }): number | null => {
    const page = live.current.engine?.pageAt(at.x, at.y) ?? null;
    const run = scanRun.current;
    if (page === null || run === null) return null;
    const state = run.page(page.pageIndex);
    if (state === 'read' || state === 'none') return null;
    const known = pictures.current.get(page.pageIndex);
    if (known === undefined || known.textless === null) {
      void learnPictures(page.pageIndex);
      return page.pageIndex;
    }
    const box = page.element.getBoundingClientRect();
    return box.width > 0 && pictureAt(known, (at.x - box.left) / box.width, (at.y - box.top) / box.height) !== null ? page.pageIndex : null;
  }, [learnPictures]);
  /** A double click or Alt+M on a picture Meng has not read: its page is read first, and the word under the pointer picked or looked up once it is.
   *  On a page read with nothing in it, the reader hears why once more. */
  const askScan = (pageIndex: number, at: { x: number; y: number }, then: ScanWait['then']) => {
    const run = scanRun.current;
    if (run === null) return;
    const state = run.page(pageIndex);
    if (state === 'empty') {
      setScanNote({ kind: 'unreadable', pageIndex });
      return;
    }
    if (state !== 'unread' && state !== 'reading') return;
    setScanWait({ pageIndex, x: at.x, y: at.y, then });
    run.want([pageIndex, page - 1, page]);
  };
  const askScanRef = useRef(askScan);
  askScanRef.current = askScan;
  /** For Alt+M with nothing selected (`pictures` of `runSurface`). */
  const pictureHost = useRef<PictureHost>({
    on: (at) => pictureUnread(at) !== null,
    altM: (at) => {
      const pageIndex = pictureUnread(at);
      if (pageIndex !== null) askScanRef.current(pageIndex, at, 'lookup');
    },
  });
  useEffect(() => {
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const key = live.current.fingerprint === null ? null : notesKey(live.current.fingerprint);
      if (area === 'local' && key !== null && changes[key] !== undefined) setNotes(notesOf(changes[key].newValue));
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);

  const viewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewState = useRef({ split: false, ratio: 0.5 });
  viewState.current = { split, ratio };
  /** Remembers each pane's page and the split, a moment after they settle. */
  const saveView = useCallback(() => {
    if (viewTimer.current !== null) clearTimeout(viewTimer.current);
    viewTimer.current = setTimeout(() => {
      viewTimer.current = null;
      const fingerprint = live.current.fingerprint;
      const { split: isSplit, ratio: share } = viewState.current;
      if (fingerprint !== null) void writePdfView(fingerprint, { split: isSplit, ratio: share, pages: [panes.current[0]!.page, isSplit ? panes.current[1]!.page : panes.current[0]!.page] });
    }, 500);
  }, []);
  useEffect(() => { saveView(); }, [split, ratio, saveView]);
  const redraw = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRedraw = useCallback(() => {
    if (redraw.current !== null) return;
    redraw.current = setTimeout(() => {
      redraw.current = null;
      void channel.current?.then((one) => one.redraw());
    }, 120);
  }, []);
  const engineOf = useCallback((): Promise<Engine> => {
    engineRef.current ??= createEngine(container.current!, {
      page: (pane, number) => {
        panes.current[pane]!.page = number;
        setPanePages([panes.current[0]!.page, panes.current[1]!.page]);
        if (pane === live.current.engine?.active()) {
          setPage(number);
          if (number === live.current.pages && number > 1) reveal(DOCK.peekOpen);
        }
        saveView();
      },
      scale: (pane, value, preset) => {
        jump();
        panes.current[pane]!.scale = { value: preset, percent: Math.round(value * 100) };
        if (pane === live.current.engine?.active()) setScale(panes.current[pane]!.scale);
        schedulePaint();
      },
      rotation: () => {
        jump();
        schedulePaint();
      },
      find: (pane, result) => { if (pane === live.current.engine?.active()) setFound(result); },
      reading: (done, total) => {
        setProgress(done >= total ? null : { step: 'reading', done, total });
        scheduleRedraw();
      },
      textReady: () => {
        setWaiting(false);
        scheduleRedraw();
        schedulePaint();
      },
    }, () => snapToWord).then((made) => {
      live.current.engine = made;
      setEngine(made);
      return made;
    });
    return engineRef.current;
  }, [scheduleRedraw, schedulePaint, saveView, reveal, jump]);

  type Actions = (code: string) => Array<{ label: string; run: () => void }>;
  const show = (load: Load, actionsFor?: Actions) => {
    const mine = ++opens.current;
    // A file still waiting for its password is given up: the new file takes its place, and its failure is not shown.
    asking.current?.(null);
    setError(null);
    setMenu(null);
    load()
      .then(async ({ data, url, title: name, source, kept: given }) => {
        if (mine !== opens.current) return;
        setProgress({ step: 'opening' });
        // pdf.js takes the bytes it opens, so the file as it is on disk is kept apart, for a save.
        let kept: Kept = given ?? { original: new Uint8Array(data.slice(0)), inFile: null };
        let shown = data;
        if (given === undefined) {
          const ready = await stripKnown(kept.original);
          if (ready !== null) ({ kept, data: shown } = ready);
        }
        if (mine !== opens.current) return;
        const made = await engineOf();
        let locked = false;
        const doc = await made.open(shown, url, name, {
          password: (wrong) => new Promise((resolve) => {
            locked = true;
            if (mine !== opens.current) return resolve(null);
            const answer = (typed: string | null) => {
              asking.current = null;
              setLocked(null);
              resolve(typed);
            };
            asking.current = answer;
            setLocked({ name, wrong, answer });
          }),
        });
        if (doc === null) return;
        jump();
        made.detach(1);
        setSplit(false);
        setActivePane(0);
        setPage(1);
        setChapters(null);
        live.current.pages = doc.numPages;
        const fingerprint = made.ref()?.fingerprint ?? null;
        live.current.fingerprint = null;
        const view = fingerprint === null ? null : await readPdfView(fingerprint);
        if (view !== null) {
          if (view.pages[0] > 1) made.goTo(view.pages[0]);
          setRatio(view.ratio);
          secondStart.current = view.pages[1];
          setSplit(view.split);
        }
        document.title = name;
        setTitle(name);
        setPdf(doc);
        setFinding(false);
        setFound(null);
        setToolbar(null);
        setEditing(null);
        setPicked(null);
        setGlance(null);
        setCross(null);
        hideDeleted();
        writing.current = null;
        pictures.current = new Map();
        endScan();
        reveal(DOCK.peekOpen);
        void chaptersOf(doc).then((list) => { if (live.current.engine?.document() === doc) setChapters(list); });
        live.current.fingerprint = fingerprint;
        if (source !== null) {
          const row = { id: recentId(source, fingerprint, name), name, source, fingerprint, pages: doc.numPages, openedAt: Date.now() };
          live.current.recentId = row.id;
          void recentStore().then((store) => store.put(row)).catch(() => {});
        } else live.current.recentId = null;
        held.current = { kept, source, title: name, locked, guard: null, fingerprint, open: mine };
        setGuard(null);
        setInFile(null);
        setSaving('idle');
        setNotes(fingerprint === null ? [] : await readPdfNotes(fingerprint));
        channel.current ??= start(made, cards.current, pictureHost.current);
        await (await channel.current).refresh();
        if (fingerprint !== null && mine === opens.current) void beginScan(made, fingerprint, doc.numPages, mine);
        if (!locked) void readFile(mine, { url, title: name, source }, actionsFor);
      })
      .catch((thrown: unknown) => {
        if (mine !== opens.current) return;
        setProgress(null);
        // A thrown Error is a failure of the browser or of pdf.js, whose message is English and says nothing to a reader.
        const code = thrown instanceof Error ? 'viewer_pdf_unreadable' : codeOf(thrown);
        // The reader closed the password prompt: the viewer stays on what it showed, the empty screen or the file open before.
        if (code === OPEN_CANCELLED) return;
        const retry = ['viewer_no_tab', 'viewer_tab_closed', 'viewer_link_gone', 'viewer_file_denied', 'viewer_pdf_locked'].includes(code) ? load : null;
        const text = code === 'viewer_file_access' ? t('viewer.fileAccess', { switch: t(fileSwitchLabel(chrome.i18n.getUILanguage())) }) : errorText(t, code);
        logError(code, 'pdf');
        const report = !code.startsWith('viewer_') || code === 'viewer_pdf_unreadable' || code === 'viewer_pdf_invalid'
          ? [{ label: t('popup.report'), run: () => { void reportFromPdf({ code, at: Date.now(), surface: 'pdf' }); } }] : [];
        setError({ text, retry, actions: [...(actionsFor?.(code) ?? []), ...report], actionsFor });
      });
  };
  type Again = Pick<Loaded, 'url' | 'title' | 'source'>;
  /** Meng's highlights already in the file join the notes on this device, and `inFile` learns what the file holds. Found only now, they are taken
   *  out of what the viewer shows, which opens again on the same page. Reading them is extra: on any failure the file stays as it is. */
  const readFile = async (mine: number, again: Again, actionsFor?: Actions) => {
    const file = held.current;
    const doc = live.current.engine?.document();
    if (file === null || file.open !== mine || doc === null || doc === undefined) return;
    try {
      file.guard = await guardOf(doc, file.kept.original);
      if (mine !== opens.current) return;
      setGuard(file.guard);
      if (file.kept.inFile === null) {
        const scanned = await scanFile(file.kept.original);
        if (scanned === null || mine !== opens.current) return;
        file.kept.inFile = scanned.notes;
        if (scanned.notes.length > 0) {
          const shown = await rewrite(file.kept.original, scanned.notes, []);
          await takeNotes(mine, file, doc);
          if (mine !== opens.current) return;
          show(async () => ({ ...again, data: shown.buffer as ArrayBuffer, kept: file.kept }), actionsFor);
          return;
        }
      }
      await takeNotes(mine, file, doc);
    } catch {
      if (mine === opens.current && file.kept.inFile === null) file.kept.inFile = [];
    }
  };
  /** Meng's highlights found in a file (`found`, read on `doc`) that this device lacks join its notes, unless this device knew them in the file
   *  and dropped them since. Returns the notes as the file holds them, in this device's words where it has them. */
  const learnFile = async (fingerprint: string | null, doc: PDFDocumentProxy, found: readonly FileNote[]) => {
    const read = found.length === 0 ? [] : await readNotes(doc, found, Date.now());
    const have = fingerprint === null ? [] : await readPdfNotes(fingerprint);
    const known = fingerprint === null ? null : await readPdfFile(fingerprint);
    const fresh = read.filter((one) => !have.some((other) => sameNote(one, other)) && !knownHere(known, one)).map((one) => one.note);
    const notes = [...have, ...fresh];
    const holds = read.map((one) => {
      const same = notes.find((other) => sameNote(one, other));
      return same === undefined ? one.note : { ...same, color: one.note.color, note: one.note.note };
    });
    return { notes, fresh, holds, known };
  };
  const takeNotes = async (mine: number, file: NonNullable<typeof held.current>, doc: PDFDocumentProxy) => {
    const { notes: next, fresh, holds, known } = await learnFile(file.fingerprint, doc, file.kept.inFile ?? []);
    if (mine !== opens.current) return;
    if (fresh.length > 0) {
      setNotes(next);
      if (file.fingerprint !== null) await writePdfNotes(file.fingerprint, next);
    }
    const signature = signatureOf(holds);
    setInFile(signature);
    // Known here, the file's highlights are taken out before it shows next time, and one dropped here stays dropped.
    if (file.fingerprint !== null && holds.length > 0 && known?.saved !== signature) await writePdfFile(file.fingerprint, { saved: signature });
  };
  const showSaved = (name: string) => {
    if (savedTimer.current !== null) clearTimeout(savedTimer.current);
    setSaving({ saved: name });
    savedTimer.current = setTimeout(() => setSaving((now) => (typeof now === 'object' ? 'idle' : now)), 2500);
  };
  /** Chrome's dialog for a new file; null when the reader closes it. */
  const pickTarget = async (title: string): Promise<Handle | null> => {
    const name = /\.pdf$/i.test(title) ? title : `${title}.pdf`;
    return await window.showSaveFilePicker?.({ suggestedName: name, types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }], excludeAcceptAllOption: true, id: 'meng-pdf' })
      .catch((thrown: unknown) => { if (thrown instanceof DOMException && thrown.name === 'AbortError') return null; throw thrown; }) ?? null;
  };
  /** Writes the notes into the file: in place for a file picked or dropped on this computer (Chrome asks once to allow it), as a new file
   *  the reader names for any other, for a signed one, or when `copy` asks for it; the next save writes that file. The notes stay on this device
   *  either way. The file on disk is read again first: changed by another app since it opened, the notes are written onto it as it is now, so
   *  nothing that app wrote is lost; become another file, it is left alone. */
  const saveToFile = async (copy = false) => {
    const file = held.current;
    const doc = live.current.engine?.document();
    if (file === null || doc === null || doc === undefined || saving === 'saving') return;
    // A save that cannot happen says why, from the keyboard as from the file menu.
    if (file.locked) return tell(t('viewer.saveLocked'));
    file.guard ??= await guardOf(doc, file.kept.original);
    if (file.guard === 'barred') return tell(t('viewer.saveBarred'));
    let notesNow = live.current.notes;
    setMenu(null);
    if (!copy && notesNow.length === 0 && (inFile === null || signatureOf(notesNow) === inFile)) return tell(t('viewer.saveNothing'));
    if (!copy && signatureOf(notesNow) === inFile) {
      // Nothing new to write: say where the notes are instead of making the file longer.
      showSaved(file.title);
      return;
    }
    setError(null);
    setSaving('saving');
    try {
      // Chrome's prompt and dialog need the key press or click that asked for the save, so they come before the file is read and written.
      const before = !copy && file.guard !== 'signed' && file.source?.kind === 'local' ? file.source.handle : null;
      let handle = before;
      if (handle !== null && await handle.requestPermission({ mode: 'readwrite' }) !== 'granted') handle = null;
      let base = file.kept.original;
      let inside = file.kept.inFile;
      let rebased = false;
      if (handle !== null) {
        const now = await handle.getFile().then(async (one) => new Uint8Array(await one.arrayBuffer()), () => null);
        if (now === null) handle = null;
        else if (!sameBytes(now, base)) {
          if (await fingerprintOf(now) !== file.fingerprint) {
            setSaving('idle');
            setError({ title: t('viewer.fileChanged'), text: t('viewer.fileChangedHint'), retry: null, actions: [{ label: t('viewer.saveAsShort'), run: () => { void saveRef.current(true); } }] });
            return;
          }
          base = now;
          inside = null;
          rebased = true;
        }
      }
      handle ??= await pickTarget(file.title);
      if (handle === null) return setSaving('idle');
      inside ??= (await scanFile(base))?.notes ?? [];
      let placed: Awaited<ReturnType<typeof placeNotes>>;
      if (rebased) {
        // Read and placed on the file as it is now: its pages, and the notes another device or tab saved into it, which join this device's.
        const open = await headless(base);
        if (open === null) throw { code: 'viewer_save_locked' };
        try {
          const learned = await learnFile(file.fingerprint, open.doc, inside);
          if (learned.fresh.length > 0) {
            notesNow = learned.notes;
            setNotes(notesNow);
            if (file.fingerprint !== null) await writePdfNotes(file.fingerprint, notesNow);
          }
          placed = await placeNotes(open.doc, notesNow);
        } finally {
          open.close();
        }
      } else placed = await placeNotes(doc, notesNow);
      const bytes = await rewrite(base, inside, placed.written);
      const out = await handle.createWritable();
      await out.write(bytes as Uint8Array<ArrayBuffer>);
      await out.close();
      const scanned = await scanFile(bytes);
      file.kept = { original: bytes, inFile: scanned?.notes ?? [] };
      file.guard = signedToEnd(bytes) ? 'signed' : 'none';
      setGuard(file.guard);
      if (handle !== before) {
        file.source = { kind: 'local', handle };
        file.title = handle.name;
        document.title = handle.name;
        setTitle(handle.name);
        const row = { id: recentId(file.source, file.fingerprint, handle.name), name: handle.name, source: file.source, fingerprint: file.fingerprint, pages: doc.numPages, openedAt: Date.now() };
        live.current.recentId = row.id;
        void recentStore().then((store) => store.put(row)).catch(() => {});
      }
      // Only the notes that found their place are in the file; one whose text is no longer found keeps the unsaved dot.
      const signature = signatureOf(placed.placed);
      // A file under 1 KB with no ID changes its fingerprint when it grows; its notes follow it.
      for (const fingerprint of new Set([file.fingerprint, scanned?.fingerprint ?? null])) {
        if (fingerprint === null) continue;
        await writePdfFile(fingerprint, { saved: signature });
        if (fingerprint !== file.fingerprint) await writePdfNotes(fingerprint, notesNow);
      }
      setInFile(signature);
      showSaved(handle.name);
    } catch (thrown) {
      setSaving('idle');
      logError(codeOf(thrown) === 'viewer_save_locked' ? 'viewer_save_locked' : 'viewer_save_failed', 'pdf');
      setError({ title: t('viewer.saveFailed'), text: t('viewer.saveFailedHint'), retry: null, actions: [{ label: t('viewer.retry'), run: () => { void saveRef.current(); } }] });
    }
  };
  const saveRef = useRef(saveToFile);
  saveRef.current = saveToFile;
  const unsaved = inFile !== null && signatureOf(notes) !== inFile;
  const saveState: SaveState = held.current?.locked === true ? 'locked' : guard === 'barred' ? 'barred' : saving === 'saving' ? 'saving' : unsaved ? 'unsaved'
    : notes.length === 0 ? 'none' : inFile === null ? 'unknown' : 'saved';
  const local = held.current?.source?.kind === 'local';
  const signed = local && guard === 'signed';
  const inPlace = local && !signed;
  const file = (picked: File | undefined, handle: Promise<FileSystemHandle | null> | null = null) => {
    if (picked === undefined) return;
    if (!isPdf(picked)) return setError({ text: errorText(t, 'viewer_not_pdf'), retry: null, actions: [] });
    show(async () => {
      const kept = await handle?.catch(() => null);
      return { data: await picked.arrayBuffer(), url: null, title: picked.name, source: kept instanceof FileSystemFileHandle ? { kind: 'local', handle: kept } : null };
    });
  };
  /** Chrome's own file dialog, so the viewer keeps a handle to open the file again from "Gần đây". Without the API, the plain file input. */
  const pickFile = () => {
    setMenu(null);
    const open = window.showOpenFilePicker;
    if (open === undefined) return picker.current?.click();
    open({ types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }], excludeAcceptAllOption: true, id: 'meng-pdf' })
      .then(([handle]) => { if (handle !== undefined) show(fromHandle(handle, true)); }, () => {});
  };
  useEffect(() => {
    if (pdf !== null && menu !== 'file') return;
    let current = true;
    setTabs(null);
    void pdfTabs().then((list) => { if (current) setTabs(list); }, () => { if (current) setTabs([]); });
    return () => { current = false; };
  }, [pdf, menu]);
  const [recentTick, setRecentTick] = useState(0);
  useEffect(() => {
    if (pdf !== null && menu !== 'file') return;
    let current = true;
    void (async () => {
      const rows = (await (await recentStore()).list()).filter((row) => row.id !== live.current.recentId);
      const views = await readPdfViews(rows.flatMap((row) => (row.fingerprint === null ? [] : [row.fingerprint])));
      if (!current) return;
      setRecentAt(Date.now());
      setRecent(rows.map((row) => ({ ...row, page: row.fingerprint === null ? 1 : views.get(row.fingerprint)?.pages[0] ?? 1 })));
    })().catch(() => { if (current) setRecent([]); });
    return () => { current = false; };
  }, [pdf, menu, recentTick]);
  /** A `file://` file that is gone is picked again; with the switch off, Meng's row on chrome://extensions has it. */
  const pathActions: Actions = (code) => {
    if (code === 'viewer_file_gone') return [{ label: t('viewer.pickAgain'), run: pickFile }];
    if (code === 'viewer_file_access') return [{ label: t('panel.fileOpenSettings'), run: () => { void chrome.tabs.create({ url: extensionSettingsUrl(chrome.runtime.id) }); } }];
    return [];
  };
  const reopen = (row: Recent) => {
    const { source } = row;
    switch (source.kind) {
      case 'web':
        return show(fromUrl(source.url, setProgress, true), (code) => (code === 'viewer_link_gone'
          ? [{ label: t('viewer.openLink'), run: () => { void chrome.tabs.create({ url: source.url, active: true }); } }] : []));
      case 'path':
        return show(fromUrl(source.url, setProgress), pathActions);
      case 'local':
        return show(fromHandle(source.handle, true), (code) => (code === 'viewer_file_gone' ? [{ label: t('viewer.pickAgain'), run: pickFile }] : []));
    }
  };
  const forget = (row: Recent) => {
    setRecent((list) => list?.filter((one) => one.id !== row.id) ?? null);
    void recentStore().then((store) => store.remove(row.id)).then(() => setRecentTick((tick) => tick + 1), () => {});
  };
  /** Opened from the side panel on a tab's PDF: the file opens at once, from that tab, or through a background tab if it was closed meanwhile. The address drops the file, so a reload shows the empty reader with the file under "Gần đây". */
  const asked = useRef(viewerFileOf(location.search));
  /** Picked in the side panel, where Chrome kept the tab's file out of Meng's reach. */
  const handedOver = useRef(pickedOf(location.search));
  /** Waits for the language, so a failure reads in it. A handle that never arrives (the panel closed first) leaves the empty reader, whose bird asks for the file. */
  useEffect(() => {
    const id = handedOver.current;
    if (id === null || prefs === null) return;
    handedOver.current = null;
    history.replaceState(null, '', location.pathname);
    setProgress({ step: 'opening' });
    void takePicked(id).then((handle) => {
      if (handle === null) return setProgress(null);
      show(fromHandle(handle, true), (code) => (code === 'viewer_file_gone' ? [{ label: t('viewer.pickAgain'), run: pickFile }] : []));
    });
  });
  useEffect(() => {
    const url = asked.current;
    if (url === null) return;
    asked.current = null;
    history.replaceState(null, '', location.pathname);
    show(fromUrl(url, setProgress, true), (code) => (code === 'viewer_link_gone'
      ? [{ label: t('viewer.openLink'), run: () => { void chrome.tabs.create({ url, active: true }); } }] : pathActions(code)));
  });
  /** A URL pasted opens as one from "Gần đây": from the tab that has it, or through a background tab when none does. */
  const ways: OpenWays = {
    pick: pickFile,
    url: (url) => show(fromUrl(url, setProgress, true), (code) => (code === 'viewer_link_gone'
      ? [{ label: t('viewer.openLink'), run: () => { void chrome.tabs.create({ url: urlsOf(url)[0] ?? url, active: true }); } }] : pathActions(code))),
    tab: (tab) => show(fromUrl(tab.url, setProgress), pathActions),
    tabs,
    recent, reopen, forget, now: recentAt,
  };

  useEffect(() => {
    if (engine === null || !split || second.current === null) return;
    engine.attach(1, second.current, secondStart.current);
    return () => {
      engine.detach(1);
      setActivePane(0);
      scheduleRedraw();
      schedulePaint();
    };
  }, [engine, split, scheduleRedraw, schedulePaint]);
  const activate = (pane: PaneId) => {
    if (engine === null || engine.active() === pane || (pane === 1 && !split)) return;
    engine.activate(pane);
    setActivePane(pane);
    const shown = panes.current[pane]!;
    setPage(shown.page);
    setScale(shown.scale);
    setFound(null);
    setFinding(false);
    scheduleRedraw();
  };
  const activateRef = useRef(activate);
  activateRef.current = activate;
  const toggleSplit = () => {
    jump();
    if (!split) secondStart.current = page;
    setSplit(!split);
  };
  const dragDivider = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = panesBox.current;
    if (box === null) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (moved: PointerEvent) => {
      const rect = box.getBoundingClientRect();
      jump();
      setRatio(clampRatio((moved.clientX - rect.left) / rect.width));
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  // Scrolling a pane: down hides the dock, up shows it, and the pane scrolled with the wheel becomes the active one.
  useEffect(() => {
    if (pdf === null) return;
    const boxes = [container.current, split ? second.current : null];
    const runs = boxes.map((box) => scrollRun(box?.scrollTop ?? 0));
    const off = boxes.map((box, index) => {
      if (box === null) return () => {};
      const run = runs[index]!;
      const scrolled = () => {
        if (Date.now() < jumpUntil.current) {
          run.last = box.scrollTop;
          run.down = 0;
          run.up = 0;
          return;
        }
        const step = scrollStep(run, box.scrollTop);
        if (step === 'hide') conceal();
        else if (step === 'show') reveal();
      };
      const wheel = () => activateRef.current(index as PaneId);
      box.addEventListener('scroll', scrolled, { passive: true });
      box.addEventListener('wheel', wheel, { passive: true });
      return () => {
        box.removeEventListener('scroll', scrolled);
        box.removeEventListener('wheel', wheel);
      };
    });
    return () => { for (const one of off) one(); };
  }, [pdf, split, conceal, reveal]);

  // The pointer resting at the bottom of the reading area brings the dock back. Every move restarts the wait,
  // so a pointer sliding along the bottom does nothing, and a move anywhere else does nothing.
  const dwell = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerMoved = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = reading.current?.getBoundingClientRect();
    const inZone = box !== undefined && event.clientY >= box.bottom - DOCK.hotZone;
    if (!inZone || dockShown) {
      if (dwell.current !== null) clearTimeout(dwell.current);
      dwell.current = null;
      return;
    }
    if (dwell.current !== null) clearTimeout(dwell.current);
    dwell.current = setTimeout(() => {
      dwell.current = null;
      reveal(DOCK.peekKey);
    }, DOCK.dwell);
  };
  const pointerLeft = () => {
    if (dwell.current !== null) clearTimeout(dwell.current);
    dwell.current = null;
  };

  const closeFindRef = useRef<() => void>(() => {});
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (pdf === null || engine === null) {
        // Before a file is open, Chrome's own save, find and zoom would act on this empty page, and its zoom on every page of Meng, so they do nothing.
        if (mod && !event.altKey && ['s', 'f', '=', '+', '-'].includes(event.key.toLowerCase())) event.preventDefault();
        return;
      }
      // Esc closes the find field from anywhere, once no card or menu of the reader is open; Meng's lookup card took its own Esc before this.
      if (event.key === 'Escape' && !event.isComposing && finding && menu === null && !busy.current && locked === null) {
        closeFindRef.current();
        return;
      }
      // Undo and redo act on the highlights only while the keyboard is on the pages: in a field (find, the page number, the note) they belong to the field.
      const history = historyKey(event);
      if (history !== null && !typingIn(event.target) && locked === null) {
        event.preventDefault();
        stepRef.current(history === 'undo');
        return;
      }
      if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        reveal();
        const active = document.activeElement;
        const dock = document.querySelector<HTMLElement>('[data-meng-toolbar]');
        const free = active === null || active === document.body || active.closest('[data-meng-pdf-container]') !== null;
        if (dock !== null && free && !dock.contains(active)) {
          const stops = [...dock.querySelectorAll<HTMLElement>('button, input')];
          const stop = event.shiftKey ? stops[stops.length - 1] : stops[0];
          if (stop !== undefined) {
            event.preventDefault();
            stop.focus();
          }
        }
      }
      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveRef.current();
      } else if (mod && event.key === 'f') {
        event.preventDefault();
        setFinding(true);
        setFindFocus((count) => count + 1);
      } else if (mod && (event.key === '=' || event.key === '+')) {
        event.preventDefault();
        jump();
        engine.zoom(1);
        reveal(DOCK.peekKey);
      } else if (mod && event.key === '-') {
        event.preventDefault();
        jump();
        engine.zoom(-1);
        reveal(DOCK.peekKey);
      } else if (mod && event.key === '0') {
        event.preventDefault();
        jump();
        engine.setScale('auto');
        reveal(DOCK.peekKey);
        // A zoom of Chrome's own, left on Meng's pages from before, goes back to Chrome's default too: the reader asked for the normal size.
        void chrome.tabs.getCurrent().then((tab) => (tab?.id === undefined ? undefined : chrome.tabs.setZoom(tab.id, 0))).catch(() => {});
      }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [pdf, engine, reveal, jump, finding, menu, locked]);

  // Ctrl and the wheel, or a pinch on a trackpad (Chrome sends it as a wheel with Ctrl), zoom the file. Left to Chrome they zoom the whole page,
  // and with it every page of Meng (Options, the side panel), which share its zoom. A pinch comes with no Control key down, a wheel with one;
  // a pinch follows the fingers, a wheel steps about 10% a notch.
  useEffect(() => {
    let control = false;
    let factor = 1;
    let frame = 0;
    let at = { x: 0, y: 0 };
    const press = (event: KeyboardEvent) => { if (event.key === 'Control') control = event.type === 'keydown'; };
    const away = () => { control = false; };
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const made = live.current.engine;
      if (made === null || made.document() === null) return;
      const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? event.deltaY * 400 : event.deltaY;
      factor *= control ? 1.1 ** (-pixels / 100) : Math.exp(-pixels / 100);
      at = { x: event.clientX, y: event.clientY };
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        jump();
        // The file grows around the pointer, as in Preview, and a move of the fingers too small for pdf.js waits for the next.
        factor = made.zoomBy(factor, at);
        reveal(DOCK.peekKey);
      });
    };
    window.addEventListener('keydown', press);
    window.addEventListener('keyup', press);
    window.addEventListener('blur', away);
    window.addEventListener('wheel', wheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', press);
      window.removeEventListener('keyup', press);
      window.removeEventListener('blur', away);
      window.removeEventListener('wheel', wheel);
    };
  }, [jump, reveal]);

  useEffect(() => {
    if (engine === null) return;
    const inside = (target: EventTarget | null, selector: string): boolean => target instanceof Element && target.closest(selector) !== null;
    let downAt: { x: number; y: number } | null = null;
    /** A double click or a drag that selected no text, on a picture Meng has not read yet: its page is read first, and a double click then picks its word.
     *  On a page with text only a double click counts, since a drag across a margin is common. */
    const tried = (event: MouseEvent) => {
      const dragged = downAt !== null && Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 6;
      if (event.detail < 2 && !dragged) return;
      const at = { x: event.clientX, y: event.clientY };
      const pageIndex = pictureUnread(at);
      if (pageIndex === null || (event.detail < 2 && engine.pageTextless(pageIndex) !== true)) return;
      askScanRef.current(pageIndex, at, event.detail >= 2 ? 'pick' : null);
    };
    const offer = (event: MouseEvent | KeyboardEvent) => setTimeout(() => {
      if (inside(event.target, 'meng-root') || (event instanceof MouseEvent && (event.button !== 0 || event.ctrlKey))) return;
      const selection = document.getSelection();
      if (selection === null || selection.isCollapsed || selection.rangeCount === 0 || !/[\p{L}\p{N}]/u.test(selection.toString())) {
        setToolbar(null);
        setCross(null);
        if (event instanceof MouseEvent && inside(event.target, '[data-meng-pdf-container]')) {
          const id = noteAt(ranges.current, event.clientX, event.clientY);
          if (id !== null) openTools(id);
          else tried(event);
        }
        return;
      }
      const range = selection.getRangeAt(0);
      const beside = event instanceof MouseEvent && event.detail >= 2 && !onSelection(range, event.detail, event.clientX, event.clientY, event.target);
      const quote = beside ? null : engine.quote(range);
      setToolbar(quote === null ? null : { spot: toolbarSpot(endRect(range)), quote, range: range.cloneRange() });
      const span = engine.spanOf(range);
      // Where the strip would stand, kept in the window: the end of a selection over pages may lie below it.
      const spot = toolbarSpot(endRect(range));
      setCross(quote === null && !beside && span !== null && !spanFits(span) ? { left: spot.left, top: Math.max(8, Math.min(spot.top, window.innerHeight - 56)) } : null);
    }, 0);
    const down = (event: MouseEvent) => {
      downAt = { x: event.clientX, y: event.clientY };
      setCross(null);
      if (!inside(event.target, '[data-meng-note-toolbar]')) {
        setToolbar(null);
        setPicked(null);
      }
      if (!inside(event.target, '[data-meng-note-editor]') && !inside(event.target, '[data-meng-note-bubble]')) setEditing(null);
    };
    // The composition is over by the time its Esc comes up, so only the keydown of that Esc can tell it was the input method's. Windows names its key Process.
    let composedEsc = false;
    const keyDown = (event: KeyboardEvent) => { if (event.code === 'Escape') composedEsc = event.isComposing; };
    const keyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (composedEsc) return;
        setToolbar(null);
        setPicked(null);
        setEditing(null);
        setGlance(null);
        setCross(null);
        return;
      }
      if (movesSelection(event.key)) offer(event);
    };
    const scrolled = () => {
      setToolbar(null);
      setPicked(null);
      setEditing(null);
      setGlance(null);
      setCross(null);
    };
    const boxes = [container.current, second.current];
    document.addEventListener('mouseup', offer);
    document.addEventListener('keydown', keyDown, true);
    document.addEventListener('keyup', keyUp);
    document.addEventListener('mousedown', down);
    for (const box of boxes) box?.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      document.removeEventListener('mouseup', offer);
      document.removeEventListener('keydown', keyDown, true);
      document.removeEventListener('keyup', keyUp);
      document.removeEventListener('mousedown', down);
      for (const box of boxes) box?.removeEventListener('scroll', scrolled);
    };
  }, [engine, openTools, split, pictureUnread]);
  /** A selection over highlights already there joins them into one, so no highlight hides under another with its note out of reach. */
  const highlight = (color: NoteColor, withNote: boolean) => {
    if (toolbar === null) return;
    const under = live.current.notes.flatMap((one) => {
      const hit = (ranges.current.get(one.id) ?? []).filter((range) => overlaps(range, toolbar.range));
      return hit.length === 0 ? [] : [{ note: one, hit }];
    });
    const quote = under.length === 0 ? toolbar.quote : engine?.quote(spanOf(toolbar.range, under.flatMap((one) => one.hit))) ?? toolbar.quote;
    const covered = under.map((one) => one.note);
    const note = joinNotes({ id: crypto.randomUUID(), ...quote, color, note: '', createdAt: Date.now() }, covered);
    document.getSelection()?.removeAllRanges();
    setToolbar(null);
    if (withNote) pendingOpen.current = { id: note.id, focus: true, scroll: false };
    saveNotes([...live.current.notes.filter((one) => !covered.includes(one)), note], 'highlight');
  };
  /** A new color is a step of its own; the text of a note, saved as it is typed, becomes one when the round of writing ends (`endWriting`). */
  const editNote = (id: string, patch: Partial<Pick<PdfNote, 'color' | 'note'>>) =>
    saveNotes(live.current.notes.map((one) => (one.id === id ? { ...one, ...patch } : one)), patch.color !== undefined ? 'color' : null);
  /** Looks up the text of a highlight, over both its pages. */
  const lookUpNote = (id: string) => {
    const list = ranges.current.get(id) ?? [];
    const box = activeBox();
    const mine = list.filter((range) => box?.contains(range.startContainer) === true);
    const first = mine[0];
    const last = mine[mine.length - 1];
    if (first === undefined || last === undefined) return;
    const range = first.cloneRange();
    range.setEnd(last.endContainer, last.endOffset);
    setPicked(null);
    void channel.current?.then((one) => one.lookUpAt(range));
  };
  const goTo = (number: number) => {
    jump();
    engine?.goTo(number);
  };
  const pickNote = (note: PdfNote) => {
    pendingOpen.current = { id: note.id, focus: false, scroll: true };
    goTo(note.pageIndex + 1);
    paintNow();
  };
  const editingNote = editing === null ? undefined : notes.find((one) => one.id === editing.id);
  const pickedNote = picked === null ? undefined : notes.find((one) => one.id === picked.id);
  const peekNote = glance === null || editing?.id === glance.id ? undefined : notes.find((one) => one.id === glance.id);

  const paneDown = (event: ReactMouseEvent) => {
    const box = (event.target as Element).closest<HTMLElement>('[data-meng-pdf-page]');
    if (box !== null && box.dataset.mengReady === undefined) setWaiting(true);
  };
  const paneClick = (event: ReactMouseEvent) => {
    if (!onGreyArea(event.target) || !document.getSelection()?.isCollapsed) return;
    if (dockShown) conceal();
    else reveal();
  };
  const closeFind = () => {
    reveal(DOCK.peekKey);
    setFinding(false);
    setFound(null);
    engine?.closeFind();
  };
  closeFindRef.current = closeFind;

  // The page in view and the next are read for their pictures, after a page the reader asked for. A page read before with nothing in it is said once.
  const scanOn = scan !== null;
  useEffect(() => {
    const run = scanRun.current;
    if (run === null) return;
    run.want(scanWait === null ? [page - 1, page] : [scanWait.pageIndex, page - 1, page]);
    setScanNote((now) => (now?.kind === 'unreadable' && now.pageIndex !== page - 1 ? null : now));
    if (run.page(page - 1) === 'empty' && !scanTold.current.pages.has(page - 1)) {
      scanTold.current.pages.add(page - 1);
      setScanNote({ kind: 'unreadable', pageIndex: page - 1 });
    }
  }, [page, scanOn, scanWait]);
  /** The word under the point where the reader asked, once its page is read: a double click picks it (with the M dot and the highlight strip), Alt+M looks it up. */
  const settleWait = (wait: ScanWait) => {
    if (wait.then === null || engine === null) return;
    const range = scanWordAt(wait.x, wait.y);
    if (range === null) return;
    if (wait.then === 'lookup') {
      void channel.current?.then((surfaced) => surfaced.lookUpAt(range));
      return;
    }
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const quote = engine.quote(range);
    if (quote !== null) setToolbar({ spot: toolbarSpot(endRect(range)), quote, range: range.cloneRange() });
    void channel.current?.then((surfaced) => surfaced.offer({ x: wait.x, y: wait.y }, 2));
  };
  const settleRef = useRef(settleWait);
  settleRef.current = settleWait;
  const lastScanned = useRef<ScanState['last']>(null);
  useEffect(() => {
    if (scan === null) {
      lastScanned.current = null;
      return;
    }
    if (scan.finished !== scanTold.current.finished) {
      scanTold.current.finished = scan.finished;
      if (scan.finished) setScanNote({ kind: 'finished', unreadable: scan.unreadable });
    }
    const last = scan.last;
    if (last === null || last === lastScanned.current) return;
    lastScanned.current = last;
    const asked = scanWait?.pageIndex === last.pageIndex ? scanWait : null;
    if (asked !== null) setScanWait(null);
    const shown = last.pageIndex === pageNow.current - 1 || asked !== null;
    if (!last.found) {
      if (!shown || scanTold.current.pages.has(last.pageIndex)) return;
      scanTold.current.pages.add(last.pageIndex);
      setScanNote({ kind: 'unreadable', pageIndex: last.pageIndex });
      return;
    }
    if (asked !== null) settleRef.current(asked);
    // The first page read in this file says how to go on; the next ones only show their words.
    if (shown && !scanTold.current.done && scan.whole === null) {
      scanTold.current.done = true;
      setScanNote({ kind: 'done', pageIndex: last.pageIndex });
    }
  }, [scan, scanWait]);
  useEffect(() => {
    if (scanNote === null || scanNote.kind === 'unreadable') return;
    const timer = setTimeout(() => setScanNote(null), SCANNED_MS);
    return () => clearTimeout(timer);
  }, [scanNote]);
  // While Meng reads a page, a light sweeps over where it reads.
  const readingAt = scan?.reading ?? null;
  useEffect(() => {
    if (readingAt === null) return;
    const left = Math.min(...readingAt.crops.map((crop) => crop[0]));
    const top = Math.min(...readingAt.crops.map((crop) => crop[1]));
    const right = Math.max(...readingAt.crops.map((crop) => crop[0] + crop[2]));
    const bottom = Math.max(...readingAt.crops.map((crop) => crop[1] + crop[3]));
    const pages = [...document.querySelectorAll<HTMLElement>(`[data-meng-pdf-container] .page[data-page-number="${readingAt.pageIndex + 1}"]`)];
    for (const one of pages) {
      one.setAttribute('data-meng-scanning', '');
      one.style.setProperty('--meng-scan-box', `${top * 100}% ${(1 - right) * 100}% ${(1 - bottom) * 100}% ${left * 100}%`);
    }
    return () => {
      for (const one of pages) {
        one.removeAttribute('data-meng-scanning');
        one.style.removeProperty('--meng-scan-box');
      }
    };
  }, [readingAt]);
  const scanWay: ScanWay | null = scan === null || pdf === null ? null : {
    kept: scan.kept,
    seen: scan.seen,
    whole: scan.whole,
    unsure: unsureShown,
    onWhole: (on) => scanRun.current?.whole(on),
    onForget: () => {
      const fingerprint = live.current.fingerprint;
      if (fingerprint !== null) forgetScans(fingerprint);
    },
    onUnsure: setUnsureShown,
  };
  const onChapter = (chapter: Chapter) => {
    jump();
    if (chapter.dest !== null) engine?.goToDestination(chapter.dest);
    else if (chapter.page !== null) engine?.goTo(chapter.page);
    else if (chapter.url !== null) window.open(chapter.url, '_blank', 'noopener,noreferrer');
  };
  const here = chapters === null ? null : chapterAt(chapters, page);
  const chapterOf = (number: number): string | null => (chapters === null ? null : chapterAt(chapters, number)?.title ?? null);

  /** What Meng says of the pictures it reads: a page asked for, the whole file, the page in view, or what came of them. */
  const wholeOn = scan !== null && scan.whole !== null && !scan.finished;
  const scanNotice: Notice | null = scan === null ? null
    : scanWait !== null ? { kind: 'scan', text: t('viewer.scan.wait'), hint: t('viewer.scan.local'), busy: true, share: null, count: null, action: null, onClose: null }
    : wholeOn ? {
      kind: 'scan', text: t('viewer.scan.wholeReading'), hint: null, busy: scan.reading !== null, share: scan.whole!.done / Math.max(1, scan.whole!.total),
      count: `${scan.whole!.done}/${scan.whole!.total}`, action: { label: t('viewer.scan.stop'), run: () => scanRun.current?.whole(false) }, onClose: null,
    }
    : scan.reading !== null && scan.reading.pageIndex === page - 1
      ? { kind: 'scan', text: t('viewer.scan.reading'), hint: t('viewer.scan.local'), busy: true, share: null, count: null, action: null, onClose: null }
    : scanNote?.kind === 'unreadable'
      ? { kind: 'info', icon: 'picture', text: t('viewer.scan.unreadable', { page: scanNote.pageIndex + 1 }), hint: t('viewer.scan.unreadableHint'), onClose: () => setScanNote(null) }
    : scanNote?.kind === 'done' ? {
      kind: 'scan', text: t('viewer.scan.done', { page: scanNote.pageIndex + 1 }), hint: t('viewer.scan.doneHint'), busy: false, share: null, count: null,
      action: scan.kept < live.current.pages ? { label: t('viewer.scan.whole'), run: () => { setScanNote(null); scanRun.current?.whole(true); } } : null,
      onClose: () => setScanNote(null),
    }
    : scanNote?.kind === 'finished' ? {
      kind: 'scan', text: t('viewer.scan.finished'), busy: false, share: null, count: null, action: null, onClose: () => setScanNote(null),
      hint: scanNote.unreadable.length === 0 ? null : t('viewer.scan.finishedSome', { pages: scanNote.unreadable.map((index) => index + 1).join(', ') }),
    }
    : null;
  const notice: Notice | null = error !== null ? {
    kind: 'error',
    text: error.title ?? t(pdf === null ? 'viewer.openFailedFirst' : 'viewer.openFailed'),
    hint: error.text,
    onRetry: error.retry === null ? null : () => show(error.retry!, error.actionsFor),
    actions: error.actions,
    onClose: () => setError(null),
  } : deleted !== null && pdf !== null ? {
    kind: 'undo', text: t(deleted.withNote ? 'viewer.deletedWithNote' : 'viewer.deleted'), keys: undoKeys(), onUndo: () => stepHistory(true), onHold: holdDeleted,
  }
    : saving === 'saving' ? { kind: 'progress', text: t('viewer.saving'), share: null }
    : typeof saving === 'object' ? { kind: 'done', text: t('viewer.savedTo', { name: saving.saved }) }
    : info !== null && pdf !== null ? { kind: 'info', icon: 'info', text: info, hint: null, onClose: null }
    : scanNotice !== null && pdf !== null ? scanNotice
    : progress === null || pdf === null ? null : progress.step === 'reading' && waiting ? {
    kind: 'warn', text: t('viewer.pageNotReady'), hint: t('viewer.pageNotReadyHint'), count: `${progress.done}/${progress.total}`,
  } : { kind: 'progress', text: progressText(t, progress), share: progressShare(progress), hint: progress.step === 'reading' ? t('viewer.readyPages') : undefined };
  const loading = pdf === null && progress !== null && progress.step !== 'reading';

  const paneHead = (pane: PaneId) => {
    const number = panePages[pane];
    const chapter = chapterOf(number);
    const on = activePane === pane;
    return (
      <div className={`flex h-9 shrink-0 items-center gap-2 border-b border-hair bg-paper pr-1 pl-1.5 ${on ? 'text-ink shadow-[inset_0_3px_0_var(--yellow)]' : 'text-ink-muted'}`}
        {...(on ? { 'data-meng-pane-active': '' } : {})}>
        <button type="button" onClick={() => activate(pane)} className="inline-flex h-7 min-w-0 items-center gap-2 rounded-lg px-2 text-[13px] font-medium tabular-nums outline-none hover:bg-sunk focus-visible:ring-2 focus-visible:ring-ring">
          {t('viewer.paneOf', { page: number, total: pdf?.numPages ?? 0 })}
          {chapter !== null && <small className="truncate text-xs font-medium">{chapter}</small>}
        </button>
        <span className="flex-1" />
        {pane === 1 && (
          <IconButton size="icon-sm" label={t('viewer.closePane')} onClick={() => { jump(); setSplit(false); }} data-meng-close-pane=""><X /></IconButton>
        )}
      </div>
    );
  };

  return (
    <main data-meng-viewer data-meng-pages={pdf?.numPages ?? 0} data-meng-fingerprint={engine?.ref()?.fingerprint ?? ''} data-meng-unsure-shown={unsureShown ? '' : undefined}
      className="isolate flex h-svh flex-col overflow-hidden bg-paper font-sans text-sm text-ink antialiased"
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        drags.current++;
        setDragging(true);
      }}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(event) => {
        if (!hasFiles(event)) return;
        drags.current = Math.max(0, drags.current - 1);
        if (drags.current === 0) setDragging(false);
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        drags.current = 0;
        setDragging(false);
        // A file with no type (dragged from some apps or out of a zip) counts by its name. Its handle must be asked for before the drop event ends.
        const items = [...event.dataTransfer.items].filter((item) => item.kind === 'file');
        const item = items.find((one) => { const picked = one.getAsFile(); return picked !== null && isPdf(picked); }) ?? items[0];
        if (item === undefined) return;
        const picked = item.getAsFile() ?? undefined;
        file(picked, picked !== undefined && isPdf(picked) ? item.getAsFileSystemHandle?.() ?? null : null);
      }}>
      <input ref={picker} type="file" accept="application/pdf" className="sr-only" tabIndex={-1} data-meng-pdf-file onChange={(event) => file(event.target.files?.[0])} />
      <div className="flex min-h-0 flex-1">
        {pdf !== null && sidebar && (
          <Sidebar key={pdf.fingerprints[0]} pdf={pdf} page={page} chapters={chapters} here={here} notes={notes} onPage={goTo} onChapter={onChapter} onNote={pickNote} t={t}
            save={{ state: saveState, inPlace, signed, onSave: () => { void saveToFile(); } }} />
        )}
        <div ref={reading} className="relative flex min-w-0 flex-1 flex-col" onPointerMove={pointerMoved} onPointerLeave={pointerLeft}>
          {toolbar !== null && <SelectionToolbar t={t} spot={toolbar.spot} onColor={(color) => highlight(color, false)} onNote={() => highlight('yellow', true)} />}
          {cross !== null && toolbar === null && <SelectionHint t={t} spot={cross} />}
          {picked !== null && pickedNote !== undefined && (
            <HighlightTools t={t} note={pickedNote} place={picked.place}
              onColor={(color) => editNote(picked.id, { color })}
              onNote={() => openCard(picked.id, pickedNote.note.trim() === '')}
              onLookUp={() => lookUpNote(picked.id)}
              onDelete={() => deleteNote(picked.id)} />
          )}
          {editing !== null && editingNote !== undefined && (
            <NoteCard key={editing.id} t={t} note={editingNote} place={editing.place} editing={editing.editing}
              where={t(saveState === 'saved' ? 'viewer.notePageInFile' : 'viewer.notePage', { page: editingNote.pageIndex + 1 })}
              onChange={(patch) => editNote(editing.id, patch)}
              onEditing={(now) => {
                if (now) writing.current ??= { id: editing.id, text: editingNote.note };
                else endWriting();
              }}
              onDelete={() => deleteNote(editing.id)}
              onClose={() => setEditing(null)} />
          )}
          {glance !== null && peekNote !== undefined && peekNote.note.trim() !== '' && <NotePeek text={peekNote.note} place={glance.place} />}
          <div ref={panesBox} className={`absolute inset-0 flex ${pdf === null ? 'invisible' : ''}`} data-meng-split={split ? ratio.toFixed(2) : undefined}>
            <div className="relative flex min-w-0 shrink-0 grow-0 flex-col" style={{ flexBasis: split ? `${ratio * 100}%` : '100%' }} data-meng-pane="0"
              onPointerDownCapture={() => activate(0)}>
              {split && paneHead(0)}
              <div className="relative min-h-0 flex-1">
                <div ref={container} className="meng-well absolute inset-0 overflow-auto" data-meng-pdf-container onMouseDown={paneDown} onClick={paneClick}>
                  <div className="pdfViewer" />
                </div>
              </div>
            </div>
            {split && (
              <>
                <div role="separator" aria-orientation="vertical" aria-label={t('viewer.resizePanes')} title={t('viewer.resizePanes')} onPointerDown={dragDivider} data-meng-divider className="meng-divider" />
                <div className="relative flex min-w-0 flex-1 flex-col" data-meng-pane="1" onPointerDownCapture={() => activate(1)}>
                  {paneHead(1)}
                  <div className="relative min-h-0 flex-1">
                    <div ref={second} className="meng-well absolute inset-0 overflow-auto" data-meng-pdf-container onMouseDown={paneDown} onClick={paneClick}>
                      <div className="pdfViewer" />
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
          {pdf !== null && dragging && <DropCover t={t} />}
          {locked !== null && <PasswordForm key={`${locked.name}:${String(locked.wrong)}`} t={t} name={locked.name} wrong={locked.wrong} onAnswer={locked.answer} />}
          {pdf === null && (loading
            ? <LoadScreen title={t(progress!.step === 'fetching' ? 'viewer.fetchingTitle' : progress!.step === 'linking' ? 'viewer.openingLink' : 'viewer.opening')} step={progress!.step}
                detail={progress!.step === 'fetching' ? t('viewer.fetchingSize', { loaded: mb(progress!.loaded), total: mb(progress!.total) }) : null} share={progressShare(progress!)} />
            : <EmptyScreen t={t} dragging={dragging} ways={ways} notice={notice} />)}
          {quiet !== null && pdf !== null
            ? <div key={quiet.key} className={`meng-quiet ${dockOpen ? '' : 'is-low'}`} role="status" data-meng-quiet="">{quiet.text}</div>
            : notice !== null && pdf !== null && <StatusPill t={t} notice={notice} low={pdf !== null && !dockOpen} step={progress?.step} />}
          {pdf !== null && engine !== null && (
            <Dock t={t} open={dockOpen} engine={engine} pages={pdf.numPages} page={page} chapter={here?.title ?? null} scale={scale} sidebar={sidebar} split={split}
              finding={finding} findFocus={findFocus} found={found} menu={menu} title={title} ways={ways} save={{ state: saveState, inPlace, signed, onSave: () => { void saveToFile(); } }} scan={scanWay}
              onReport={() => { setMenu(null); void reportFromPdf(null); }}
              onSidebar={() => { jump(); setSidebar(!sidebar); }} onPage={goTo} onFind={() => { setFinding(true); setFindFocus((count) => count + 1); }} onCloseFind={closeFind}
              onMenu={(next) => {
                if (next === null) reveal(DOCK.peekKey);
                setMenu(next);
              }} onSplit={() => { setMenu(null); reveal(DOCK.peekKey); toggleSplit(); }} onReveal={() => reveal()} onJump={jump} onHover={setDockHover} />
          )}
        </div>
      </div>
    </main>
  );
}

void startPage(() => createRoot(document.getElementById('root')!).render(<IconProvider><Viewer /></IconProvider>));
