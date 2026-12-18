import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { IconProvider } from '@meng/ui/components/icon-provider';
import type { ClientLookupEvent, PageMarks } from '@meng/client';
import { Button } from '@meng/ui/components/button';
import type { Translate } from '@meng/ui/i18n';
import { errorText } from '@meng/ui/i18n';
import { X } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';
import type { Channel } from '../content/channel.ts';
import { runSurface } from '../content/page.ts';
import { endRect } from '../content/popup.ts';
import { movesSelection, onSelection } from '../content/surface.ts';
import type { ContentRequest, ErrorLogEntry, PdfRequest, PdfSlice, PdfTab, PdfTabRequest, Reply } from '../protocol.ts';
import type { RecentFiles, RecentSource } from '@meng/store-idb';
import { openRecentFiles } from '@meng/store-idb';
import { readExtensionPrefs, readPdfFile, readPdfNotes, readPdfView, readPdfViews, writePdfFile, writePdfNotes, writePdfView } from '../storage.ts';
import { codeOf, logError, openReport, startPage, usePrefs, useTranslate } from './call.ts';
import type { Menu, Notice, OpenWays, SaveState } from './pdf/chrome.tsx';
import { Dock, EmptyScreen, LoadScreen, PasswordForm, StatusPill } from './pdf/chrome.tsx';
import { DOCK, onGreyArea, scrollRun, scrollStep } from './pdf/dock.ts';
import type { Engine, FindResult, PaneId } from './pdf/engine.ts';
import { createEngine } from './pdf/engine.ts';
import type { NoteColor, PdfNote } from './pdf/notes.ts';
import { joinNotes, notesKey, notesOf } from './pdf/notes.ts';
import type { FileNote, SaveGuard } from './pdf/file-notes.ts';
import { knownHere, sameBytes, sameNote, signatureOf, signedToEnd } from './pdf/file-notes.ts';
import { fingerprintOf, guardOf, headless, placeNotes, readNotes, rewrite, scanFile } from './pdf/save.ts';
import type { Spot } from './pdf/notes-ui.tsx';
import { NoteEditor, SelectionToolbar, editorSpot, noteAt, overlaps, paintNotes, spanOf, toolbarSpot } from './pdf/notes-ui.tsx';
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
const start = async (engine: Engine, cards: Cards): Promise<Channel> => {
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
        onEvent: (listener) => port.onMessage.addListener((event: ClientLookupEvent) => listener(event)),
        onClose: (listener) => port.onDisconnect.addListener(() => listener()),
        close: () => port.disconnect(),
      };
    },
    alive: () => chrome.runtime?.id !== undefined,
    request: (request) => ask(request),
    busy: cards.busy,
    onLookup: cards.onLookup,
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
/** `reopen`: the URL comes from "Gần đây", so when no tab has it open the viewer opens it in a tab of its own instead of asking the user to. */
const fromUrl = (url: string, report: Report, reopen = false): Load => async () => {
  const target = new URL(url);
  if (target.protocol === 'file:') return fromPath(target, report);
  if (target.protocol !== 'https:' && target.protocol !== 'http:') throw { code: 'viewer_http_only' };
  const data = await fromTab(target.href, report) ?? (reopen ? await fromNewTab(target.href, report) : null);
  if (data === null) throw { code: 'viewer_no_tab' };
  return { data, url: target.href, title: nameOf(target), source: { kind: 'web', url: target.href } };
};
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
  const channel = useRef<Promise<Channel> | null>(null);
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
  const [scale, setScale] = useState<Scale>(AUTO);
  const [sidebar, setSidebar] = useState(false);
  const [chapters, setChapters] = useState<Chapter[] | null>(null);
  const [finding, setFinding] = useState(false);
  const [found, setFound] = useState<FindResult | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [menu, setMenu] = useState<Menu>(null);
  const [dragging, setDragging] = useState(false);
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
  const [editing, setEditing] = useState<{ id: string; spot: Spot; focus: boolean } | null>(null);
  /** A highlight clicked on the page: one with a note opens its editor, one without shows the strip for it (colors, Ghi chú, delete). */
  const [picked, setPicked] = useState<{ id: string; spot: Spot } | null>(null);
  const busy = useRef(false);
  busy.current = toolbar !== null || picked !== null || editing !== null;
  const cards = useRef<Cards>({
    busy: () => busy.current,
    onLookup: () => {
      setToolbar(null);
      setPicked(null);
      setEditing(null);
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

  const openEditor = useCallback((id: string, focus: boolean) => {
    const range = ranges.current.get(id)?.[0];
    if (range !== undefined) setEditing({ id, spot: editorSpot(range.getBoundingClientRect()), focus });
  }, []);
  /** A highlight clicked on the page: one with a note opens its editor, one without shows the strip for it (colors, Ghi chú, delete). */
  const openNote = useCallback((id: string) => {
    const note = live.current.notes.find((one) => one.id === id);
    const range = ranges.current.get(id)?.[0];
    if (note === undefined || range === undefined) return;
    if (note.note.trim() !== '') openEditor(id, false);
    else setPicked({ id, spot: toolbarSpot(endRect(range)) });
  }, [openEditor]);
  const noteLabel = useRef('');
  noteLabel.current = t('viewer.openNote');
  const paintNow = useCallback(() => {
    const made = live.current.engine;
    if (made === null || panesBox.current === null) return;
    ranges.current = paintNotes(made, live.current.notes, panesBox.current, noteLabel.current, (id) => openEditor(id, false));
    const pending = pendingOpen.current;
    const range = pending === null ? undefined : ranges.current.get(pending.id)?.[0];
    if (pending !== null && range !== undefined) {
      pendingOpen.current = null;
      if (pending.scroll) {
        jump();
        range.startContainer.parentElement?.scrollIntoView({ block: 'center' });
      }
      requestAnimationFrame(() => openEditor(pending.id, pending.focus));
    }
  }, [openEditor, jump]);
  const painting = useRef<number | null>(null);
  const schedulePaint = useCallback(() => {
    if (painting.current !== null) return;
    painting.current = requestAnimationFrame(() => {
      painting.current = null;
      paintNow();
    });
  }, [paintNow]);
  useEffect(() => { paintNow(); }, [notes, paintNow]);
  const saveNotes = (next: PdfNote[]) => {
    setNotes(next);
    if (live.current.fingerprint !== null) void writePdfNotes(live.current.fingerprint, next);
  };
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
        channel.current ??= start(made, cards.current);
        await (await channel.current).refresh();
        if (!locked) void readFile(mine, { url, title: name, source }, actionsFor);
      })
      .catch((thrown: unknown) => {
        if (mine !== opens.current) return;
        setProgress(null);
        // A thrown Error is a failure of the browser or of pdf.js, whose message is English and says nothing to a reader.
        const code = thrown instanceof Error ? 'viewer_pdf_unreadable' : codeOf(thrown);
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
    const fresh = read.filter((one) => !have.some((other) => sameNote(one, other)) && !knownHere(known, one));
    const notes = [...have, ...fresh];
    const holds = read.map((one) => {
      const same = notes.find((other) => sameNote(one, other));
      return same === undefined ? one : { ...same, color: one.color, note: one.note };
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
    if (file === null || doc === null || doc === undefined || file.locked || saving === 'saving') return;
    file.guard ??= await guardOf(doc, file.kept.original);
    if (file.guard === 'barred') return;
    let notesNow = live.current.notes;
    setMenu(null);
    if (!copy && signatureOf(notesNow) === inFile) {
      // Nothing new to write: say where the notes are instead of making the file longer.
      if (notesNow.length > 0) showSaved(file.title);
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
  const ways: OpenWays = {
    pick: pickFile,
    url: (url) => show(fromUrl(url, setProgress), pathActions),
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

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (pdf === null || engine === null) return;
      const mod = event.ctrlKey || event.metaKey;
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
      }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [pdf, engine, reveal, jump]);

  useEffect(() => {
    if (engine === null) return;
    const inside = (target: EventTarget | null, selector: string): boolean => target instanceof Element && target.closest(selector) !== null;
    const offer = (event: MouseEvent | KeyboardEvent) => setTimeout(() => {
      if (inside(event.target, 'meng-root') || (event instanceof MouseEvent && (event.button !== 0 || event.ctrlKey))) return;
      const selection = document.getSelection();
      if (selection === null || selection.isCollapsed || selection.rangeCount === 0) {
        setToolbar(null);
        if (event instanceof MouseEvent && inside(event.target, '[data-meng-pdf-container]')) {
          const id = noteAt(ranges.current, event.clientX, event.clientY);
          if (id !== null) openNote(id);
        }
        return;
      }
      const range = selection.getRangeAt(0);
      const beside = event instanceof MouseEvent && event.detail >= 2 && !onSelection(range.getClientRects(), event.clientX, event.clientY);
      const quote = beside ? null : engine.quote(range);
      setToolbar(quote === null ? null : { spot: toolbarSpot(endRect(range)), quote, range: range.cloneRange() });
    }, 0);
    const down = (event: MouseEvent) => {
      if (!inside(event.target, '[data-meng-note-toolbar]')) {
        setToolbar(null);
        setPicked(null);
      }
      if (!inside(event.target, '[data-meng-note-editor]') && !inside(event.target, '[data-meng-note-badge]')) setEditing(null);
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setToolbar(null);
        setPicked(null);
        return;
      }
      if (movesSelection(event.key)) offer(event);
    };
    const scrolled = () => {
      setToolbar(null);
      setPicked(null);
      setEditing(null);
    };
    const boxes = [container.current, second.current];
    document.addEventListener('mouseup', offer);
    document.addEventListener('keyup', keyUp);
    document.addEventListener('mousedown', down);
    for (const box of boxes) box?.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      document.removeEventListener('mouseup', offer);
      document.removeEventListener('keyup', keyUp);
      document.removeEventListener('mousedown', down);
      for (const box of boxes) box?.removeEventListener('scroll', scrolled);
    };
  }, [engine, openNote, split]);
  /** A selection over highlights already there joins them into one, so no highlight hides under another with its note out of reach. */
  const highlight = (color: NoteColor, withNote: boolean) => {
    if (toolbar === null) return;
    const under = live.current.notes.flatMap((one) => {
      const hit = one.pageIndex === toolbar.quote.pageIndex ? (ranges.current.get(one.id) ?? []).filter((range) => overlaps(range, toolbar.range)) : [];
      return hit.length === 0 ? [] : [{ note: one, hit }];
    });
    const quote = under.length === 0 ? toolbar.quote : engine?.quote(spanOf(toolbar.range, under.flatMap((one) => one.hit))) ?? toolbar.quote;
    const covered = under.map((one) => one.note);
    const note = joinNotes({ id: crypto.randomUUID(), ...quote, color, note: '', createdAt: Date.now() }, covered);
    document.getSelection()?.removeAllRanges();
    setToolbar(null);
    if (withNote) pendingOpen.current = { id: note.id, focus: true, scroll: false };
    saveNotes([...live.current.notes.filter((one) => !covered.includes(one)), note]);
  };
  const editNote = (id: string, patch: Partial<Pick<PdfNote, 'color' | 'note'>>) =>
    saveNotes(live.current.notes.map((one) => (one.id === id ? { ...one, ...patch } : one)));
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
  const onChapter = (chapter: Chapter) => {
    jump();
    if (chapter.dest !== null) engine?.goToDestination(chapter.dest);
    else if (chapter.page !== null) engine?.goTo(chapter.page);
    else if (chapter.url !== null) window.open(chapter.url, '_blank', 'noopener,noreferrer');
  };
  const here = chapters === null ? null : chapterAt(chapters, page);
  const chapterOf = (number: number): string | null => (chapters === null ? null : chapterAt(chapters, number)?.title ?? null);

  const notice: Notice | null = error !== null ? {
    kind: 'error',
    text: error.title ?? t(pdf === null ? 'viewer.openFailedFirst' : 'viewer.openFailed'),
    hint: error.text,
    onRetry: error.retry === null ? null : () => show(error.retry!, error.actionsFor),
    actions: error.actions,
    onClose: () => setError(null),
  } : saving === 'saving' ? { kind: 'progress', text: t('viewer.saving'), share: null }
    : typeof saving === 'object' ? { kind: 'done', text: t('viewer.savedTo', { name: saving.saved }) }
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
        <button type="button" onClick={() => activate(pane)} className="inline-flex h-7 min-w-0 items-center gap-2 rounded-lg px-2 text-[13px] font-extrabold tabular-nums outline-none hover:bg-sunk focus-visible:ring-2 focus-visible:ring-ring">
          {t('viewer.paneOf', { page: number, total: pdf?.numPages ?? 0 })}
          {chapter !== null && <small className="truncate text-xs font-semibold">{chapter}</small>}
        </button>
        <span className="flex-1" />
        {pane === 1 && (
          <Button variant="ghost" size="icon-sm" aria-label={t('viewer.closePane')} title={t('viewer.closePane')} onClick={() => { jump(); setSplit(false); }} data-meng-close-pane><X /></Button>
        )}
      </div>
    );
  };

  return (
    <main data-meng-viewer data-meng-pages={pdf?.numPages ?? 0} data-meng-fingerprint={engine?.ref()?.fingerprint ?? ''}
      className="isolate flex h-svh flex-col overflow-hidden bg-paper font-sans text-sm text-ink antialiased"
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => { if (event.currentTarget === event.target) setDragging(false); }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        const items = [...event.dataTransfer.items].filter((item) => item.kind === 'file' && item.type === 'application/pdf');
        file(items[0]?.getAsFile() ?? undefined, items[0]?.getAsFileSystemHandle?.() ?? null);
      }}>
      <input ref={picker} type="file" accept="application/pdf" className="sr-only" tabIndex={-1} data-meng-pdf-file onChange={(event) => file(event.target.files?.[0])} />
      <div className="flex min-h-0 flex-1">
        {pdf !== null && sidebar && (
          <Sidebar key={pdf.fingerprints[0]} pdf={pdf} page={page} chapters={chapters} here={here} notes={notes} onPage={goTo} onChapter={onChapter} onNote={pickNote} t={t}
            save={{ state: saveState, inPlace, signed, onSave: () => { void saveToFile(); } }} />
        )}
        <div ref={reading} className="relative flex min-w-0 flex-1 flex-col" onPointerMove={pointerMoved} onPointerLeave={pointerLeft}>
          {toolbar !== null && <SelectionToolbar t={t} spot={toolbar.spot} onColor={(color) => highlight(color, false)} onNote={() => highlight('yellow', true)} />}
          {picked !== null && pickedNote !== undefined && (
            <SelectionToolbar t={t} spot={picked.spot} current={pickedNote.color}
              onColor={(color) => editNote(picked.id, { color })}
              onNote={() => {
                setPicked(null);
                openEditor(picked.id, true);
              }}
              onDelete={() => {
                setPicked(null);
                saveNotes(live.current.notes.filter((one) => one.id !== picked.id));
              }} />
          )}
          {editing !== null && editingNote !== undefined && (
            <NoteEditor key={editing.id} t={t} note={editingNote} spot={editing.spot} focus={editing.focus}
              onChange={(patch) => editNote(editing.id, patch)}
              onDelete={() => {
                setEditing(null);
                saveNotes(live.current.notes.filter((one) => one.id !== editing.id));
              }}
              onClose={() => setEditing(null)} />
          )}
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
          {locked !== null && <PasswordForm key={`${locked.name}:${String(locked.wrong)}`} t={t} name={locked.name} wrong={locked.wrong} onAnswer={locked.answer} />}
          {pdf === null && (loading
            ? <LoadScreen title={t(progress!.step === 'fetching' ? 'viewer.fetchingTitle' : progress!.step === 'linking' ? 'viewer.openingLink' : 'viewer.opening')} step={progress!.step}
                detail={progress!.step === 'fetching' ? t('viewer.fetchingSize', { loaded: mb(progress!.loaded), total: mb(progress!.total) }) : null} share={progressShare(progress!)} />
            : <EmptyScreen t={t} dragging={dragging} ways={ways} notice={notice} />)}
          {notice !== null && pdf !== null && <StatusPill t={t} notice={notice} low={pdf !== null && !dockOpen} step={progress?.step} />}
          {pdf !== null && engine !== null && (
            <Dock t={t} open={dockOpen} engine={engine} pages={pdf.numPages} page={page} chapter={here?.title ?? null} scale={scale} sidebar={sidebar} split={split}
              finding={finding} found={found} menu={menu} title={title} ways={ways} save={{ state: saveState, inPlace, signed, onSave: () => { void saveToFile(); } }}
              onReport={() => { setMenu(null); void reportFromPdf(null); }}
              onSidebar={() => { jump(); setSidebar(!sidebar); }} onPage={goTo} onFind={() => setFinding(true)} onCloseFind={closeFind}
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
