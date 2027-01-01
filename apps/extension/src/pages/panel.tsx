import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { ArrowDown, ArrowUp, BookOpen, Check, ChevronDown, CloudOff, Ellipsis, FileText, Flag, Image as ImageIcon, Languages, Lightbulb, Trash, TriangleAlert, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { HistoryItem, MarkView, PageMarks, PendingSummary } from '@meng/client';
import type { IgnoreRule, LookupId, Page, PageRef } from '@meng/domain';
import { pageKeyOf } from '@meng/domain';
import { AiWait } from '@meng/ui/components/ai-wait';
import { ConfirmPopover } from '@meng/ui/components/confirm-popover';
import { IconButton } from '@meng/ui/components/icon-button';
import { Button } from '@meng/ui/components/button';
import { Emphasis } from '@meng/ui/components/emphasis';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@meng/ui/components/dropdown-menu';
import { IconProvider } from '@meng/ui/components/icon-provider';
import { Mascot } from '@meng/ui/components/mascot';
import type { MascotPose } from '@meng/ui/components/mascot';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@meng/ui/components/tooltip';
import type { MessageKey, Translate } from '@meng/ui/i18n';
import { altShortcut } from '@meng/ui/i18n';
import { LONG_PASSAGE, quoteOf } from '@meng/ui/lib/quote';
import type { ContentRequest, LookupSnapshot, PageState, PanelRequest, PdfTab, PdfTabRequest, Reply, WordEraseProgress, WordLookups, WordLookupsRequest } from '../protocol.ts';
import { QUICK_COMMAND, wordEraseKey } from '../protocol.ts';
import { readDevicePrefs, readExtensionPrefs, takeNewsView, writeExtensionPrefs } from '../storage.ts';
import { call, codeOf, logError, openReport, startPage, usePrefs, useTranslate } from './call.ts';
import { NewsSay, NewsView, sendNews, useNews } from './news-view.tsx';
import { QuickLookup } from './quick-lookup.tsx';
import { offerPicked, pickedViewerUrl, viewerUrl } from './reader-link.ts';
import type { Row } from './panel-rows.ts';
import { offPageRows, placedRows, rowOf, sentenceAdds, shownOf } from './panel-rows.ts';
import { extensionSettingsUrl, fileHint, fileSwitchLabel } from './file-access.ts';
import { SignInCard, signingIn, useSignIn } from './sign-in.tsx';
import './styles.css';
import './panel.css';

async function askSurface(request: PanelRequest): Promise<PageState | null> {
  const viaTab = chrome.tabs.sendMessage(request.tabId, request, { frameId: 0 }).catch(() => undefined) as Promise<PageState | undefined>;
  const viaPages = chrome.runtime.sendMessage(request).catch(() => undefined) as Promise<PageState | undefined>;
  return (await Promise.all([viaTab, viaPages])).find((reply) => reply !== undefined) ?? null;
}
/** The last lookup made in the tab, from whichever frame made it, or from Meng's reader in that tab. Asked only when the user opens the report page. */
async function askLastLookup(tabId: number): Promise<LookupSnapshot | null> {
  const request: PanelRequest = { type: 'last_lookup', tabId };
  const viaTab = chrome.tabs.sendMessage(tabId, request).catch(() => undefined) as Promise<LookupSnapshot | undefined>;
  const viaPages = chrome.runtime.sendMessage(request).catch(() => undefined) as Promise<LookupSnapshot | undefined>;
  return (await Promise.all([viaTab, viaPages])).find((reply) => reply !== undefined && reply !== null) ?? null;
}
/** A tab showing a PDF in Chrome's own viewer has no text for the panel, but its content script still names the file (`PdfTabRequest`), so the panel can offer to open it in Meng. */
async function askPdfTab(tabId: number): Promise<PdfTab | null> {
  const request: PdfTabRequest = { type: 'pdf_tab' };
  const reply = await (chrome.tabs.sendMessage(tabId, request, { frameId: 0 }) as Promise<PdfTab | undefined>).catch(() => undefined);
  return reply !== undefined && typeof reply.url === 'string' ? reply : null;
}
/** Whether the tab is Meng's own reader. The reader answers the panel only once a file is open, so the panel asks Chrome which extension page the tab holds. */
async function isReaderTab(tabId: number): Promise<boolean> {
  const reader = chrome.runtime.getURL('viewer.html');
  const pages = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB], tabIds: [tabId] }).catch(() => []);
  return pages.some((page) => page.documentUrl?.startsWith(reader) === true);
}

const FLASH_MS = 1600;
/** Matches the transition of `.meng-reveal` in the shared stylesheet of `@meng/ui`. */
const REVEAL_MS = 240;
/** What the head grows by as it opens (the meaning goes from 14px to 16px, the padding changes): enough to leave the open row's foot in view. */
const REVEAL_SLACK = 16;
const FRESH_MS = 5000;
/** How many lookups an open row off the page lists at first, and how many more each "Xem thêm" adds. */
const OFF_PAGE_FIRST = 3;
const OFF_PAGE_MORE = 10;
const fold = (text: string): string => text.trim().toLowerCase();
const smooth = (): ScrollBehavior => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

function Panel() {
  const prefs = usePrefs();
  const t = useTranslate(prefs);
  /** The box at the top of the panel holds a lookup or a note: the page's list steps aside until the box is empty again. */
  const [asking, setAsking] = useState(false);
  const [tabId, setTabId] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [state, setState] = useState<PageState | null>(null);
  const [pdfTab, setPdfTab] = useState<PdfTab | null>(null);
  const [inReader, setInReader] = useState(false);
  const tabIndex = useRef<number | null>(null);
  const [hint, setHint] = useState(false);
  const [marks, setMarks] = useState<PageMarks | null>(null);
  const [session, setSession] = useState<PendingSummary['session'] | null>(null);
  const [library, setLibrary] = useState<string | null>(null);
  useEffect(() => { void readDevicePrefs().then(({ backendUrl }) => setLibrary(backendUrl)); }, []);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<LookupId | null>(null);
  /** The lookup the open row shows, when its word was looked up in more than one place. */
  const [at, setAt] = useState<LookupId | null>(null);
  const [erasing, setErasing] = useState<Erasing | null>(null);
  const [menu, setMenu] = useState(false);
  const [missingOpen, setMissingOpen] = useState(false);
  const [offListOpen, setOffListOpen] = useState(false);
  const [flash, setFlash] = useState<ReadonlySet<string>>(new Set());
  const news = useNews();
  /** "Có gì mới" fills the panel in place of the word list. The card's "Xem" opens it from a page: the panel was asked before it opened, or is told now. */
  const [newsOpen, setNewsOpen] = useState(false);
  useEffect(() => {
    sendNews({ type: 'news_panel' });
    void takeNewsView().then((asked) => { if (asked) setNewsOpen(true); }, () => {});
    const listener = (message: { type?: string }) => {
      if (message.type === 'show_news') setNewsOpen(true);
      return false;
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);
  const beside = useRef<HTMLDivElement>(null);
  const closeNews = (): void => {
    flushSync(() => setNewsOpen(false));
    beside.current?.querySelector<HTMLElement>('[data-meng-quick-box]')?.focus();
  };
  useEffect(() => { if (newsOpen && news?.unseen === true) sendNews({ type: 'news_seen' }); }, [newsOpen, news?.unseen]);
  const rows = useRef(new Map<string, HTMLElement>());
  const arrived = useRef<Map<string, number> | null>(null);
  const shown = useRef(new Set<string>());
  const seenFocus = useRef<string | null>(null);

  const load = useCallback(async (tab: number | null) => {
    if (tab === null) return;
    const read = await askSurface({ type: 'page_state', tabId: tab });
    const [nextMarks, pending, file, reader, nextHint] = await Promise.all([read === null ? null : call('pageMarks', read.page), call('pending'), read === null ? askPdfTab(tab) : null, isReaderTab(tab), read === null && fileHintOf(tab)]);
    setState(read);
    setPdfTab(file);
    setInReader(reader);
    setHint(nextHint);
    setMarks(nextMarks);
    setSession(pending.session);
    setLoaded(true);
  }, []);
  const fail = useCallback((thrown: unknown) => {
    setError(codeOf(thrown));
    logError(codeOf(thrown), 'panel');
    setLoaded(true);
  }, []);
  const reload = useCallback(() => load(tabId).catch(fail), [fail, load, tabId]);

  useEffect(() => {
    const follow = () => void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      const id = tab?.id ?? null;
      setTabId(id);
      tabIndex.current = tab?.index ?? null;
      setOpen(null);
      setAt(null);
      arrived.current = null;
      shown.current = new Set();
      load(id).catch(fail);
    });
    // Without the `tabs` permission the panel cannot see where a tab went, only that it finished loading: then it asks the tab again.
    const loaded = (id: number, change: { status?: string }) => { if (change.status === 'complete') void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => { if (tab?.id === id) follow(); }); };
    follow();
    chrome.tabs.onActivated.addListener(follow);
    chrome.tabs.onUpdated.addListener(loaded);
    return () => {
      chrome.tabs.onActivated.removeListener(follow);
      chrome.tabs.onUpdated.removeListener(loaded);
    };
  }, [fail, load]);
  useEffect(() => {
    const listener = (message: { type?: string }) => {
      if (message.type === 'marks_changed' || message.type === 'page_state_changed') void reload();
      return false;
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [reload]);

  // When each lookup reached the panel: 0 for those already there when the page was read, so only a lookup made while the panel is open counts as new.
  useEffect(() => {
    if (marks === null) return;
    if (arrived.current === null) {
      arrived.current = new Map(marks.marks.map((mark) => [mark.lookupId, 0]));
      return;
    }
    const now = Date.now();
    for (const mark of marks.marks) if (!arrived.current.has(mark.lookupId)) arrived.current.set(mark.lookupId, now);
  }, [marks]);
  useEffect(() => {
    if (flash.size === 0) return;
    const timer = setTimeout(() => setFlash(new Set()), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);
  // "Chi tiết" in the popup focuses the place on the page and opens the panel: the row of that place opens.
  useEffect(() => {
    const focused = state?.focused ?? null;
    const key = focused?.lookupId ?? null;
    if (key === seenFocus.current) return;
    seenFocus.current = key;
    if (focused === null) return;
    // A word looked up in more than one place has one row: it opens on the lookup of the place in focus.
    const byId = new Map((marks?.marks ?? []).map((mark) => [mark.lookupId, mark]));
    const rowKey = rowOf(placedRows(state?.places ?? [], byId), focused.lookupId)?.key ?? focused.lookupId;
    setOpen(rowKey);
    setAt(focused.lookupId);
    requestAnimationFrame(() => rows.current.get(rowKey)?.scrollIntoView({ block: 'nearest', behavior: smooth() }));
  }, [state, marks]);

  const byId = new Map<string, MarkView>((marks?.marks ?? []).map((mark) => [mark.lookupId, mark]));
  const ignored = marks !== null && marks.ignoredBy.length > 0;
  const placed: Row[] = placedRows(state?.places ?? [], byId);
  const inRows = new Set(placed.flatMap((row) => row.marks.map((mark) => mark.lookupId)));
  // A new lookup counts as found on the page until the page has had a moment to draw it.
  const fresh = (id: string): boolean => {
    const at = arrived.current?.get(id) ?? 0;
    return at > 0 && Date.now() - at < FRESH_MS;
  };
  const missing: Row[] = state === null || state.page.kind !== 'web' || marks === null || ignored
    ? []
    : offPageRows(marks.marks.filter((mark) => mark.anchor !== null && !fresh(mark.lookupId) && !inRows.has(mark.lookupId)));
  const offList: Row[] = ignored ? offPageRows([...marks.marks].reverse()) : [];
  const signedIn = session !== null && session !== 'none';
  // A row that appears for a lookup made while the panel is open flashes yellow and scrolls into view, without opening. This waits for the row itself,
  // because the page places a new lookup a moment after the lookup is saved. A new lookup of a word already listed flashes that word's row.
  const placedKey = placed.flatMap((row) => row.marks.map((mark) => `${mark.lookupId}>${row.key}`)).join(' ');
  useEffect(() => {
    const pairs = placedKey === '' ? [] : placedKey.split(' ').map((pair) => pair.split('>') as [string, string]);
    const lit = [...new Set(pairs.filter(([id]) => !shown.current.has(id) && (arrived.current?.get(id) ?? 0) > 0).map(([, key]) => key))];
    for (const [id] of pairs) shown.current.add(id);
    if (lit.length === 0) return;
    setFlash(new Set(lit));
    rows.current.get(lit[0]!)?.scrollIntoView({ block: 'nearest', behavior: smooth() });
  }, [placedKey]);

  const focus = (lookupId: LookupId): void => {
    if (tabId !== null) void askSurface({ type: 'focus', tabId, lookupId }).then((next) => { if (next !== null) setState(next); });
  };
  const toggle = (row: Row, onPage: boolean): void => {
    // A running erase keeps its row open, so its question and progress stay in sight until it ends.
    if (erasing?.progress != null) return;
    if (open === row.key) {
      setOpen(null);
      return;
    }
    const first = row.marks[0]!.lookupId;
    setOpen(row.key);
    setAt(first);
    if (onPage) focus(first);
    reveal(row.key);
  };
  // A row that opens is brought wholly into view in one scroll, alongside the fold: its height once open is the head's plus the folded content's own height.
  const reveal = (lookupId: LookupId): void => {
    requestAnimationFrame(() => {
      const row = rows.current.get(lookupId);
      const body = row?.closest<HTMLElement>('[data-meng-panel-body]');
      if (row === undefined || body === null || body === undefined) return;
      const inner = row.querySelector<HTMLElement>(':scope > .meng-reveal > .meng-reveal-inner');
      const box = body.getBoundingClientRect();
      const top = row.getBoundingClientRect().top;
      const bottom = top + (row.firstElementChild?.getBoundingClientRect().height ?? 0) + (inner?.scrollHeight ?? 0) + REVEAL_SLACK;
      const by = bottom > box.bottom ? Math.min(bottom - box.bottom, top - box.top - 12) : 0;
      if (by <= 0) return;
      // Stepped by hand rather than with scrollBy: the list is not tall enough yet for the target while the row is still folding open, and scrollBy would stop short.
      const from = body.scrollTop;
      const start = performance.now();
      const frame = (now: number): void => {
        const done = smooth() === 'auto' ? 1 : Math.min(1, (now - start) / REVEAL_MS);
        body.scrollTop = from + by * (1 - (1 - done) ** 3);
        if (done < 1) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
  };
  /** The stepper of a word looked up in more than one place goes to the place of another lookup of it. */
  const visit = (row: Row, lookupId: LookupId): void => {
    setAt(lookupId);
    focus(lookupId);
    if (open !== row.key) reveal(row.key);
    setOpen(row.key);
  };
  const setRules = (rules: Array<Pick<IgnoreRule, 'scope' | 'value' | 'subdomains' | 'ignored'>>): void => {
    setError(null);
    void call('change', rules.map((rule) => ({ kind: 'ignore.rule' as const, ...rule })))
      .then(({ results }) => {
        const refused = results.find((result) => result.status === 'rejected');
        if (refused !== undefined && refused.status === 'rejected') setError(refused.code);
        return load(tabId);
      })
      .catch(fail);
  };
  /** "Bỏ" counts the word's lookups on the page first, so the confirmation can say how many go. */
  const askErase = (row: Row): void => {
    const page = state?.page;
    if (page === undefined) return;
    const mark = row.marks[0]!;
    const asked: Erasing = { key: row.key, page, mark, count: null, progress: null };
    setErasing((now) => (now?.progress != null ? now : asked));
    void wordLookups({ type: 'word_lookups', page, mode: mark.mode, text: mark.text, erase: false })
      .then(({ count }) => setErasing((now) => (now?.key === asked.key && now.progress === null ? { ...now, count } : now)))
      .catch((thrown: unknown) => { setErasing((now) => (now?.key === asked.key && now.progress === null ? null : now)); fail(thrown); });
  };
  // The erase runs in the background: the question follows it, and the panel closing halfway does not stop it. When it ends it clears only its own
  // row and its own question, whatever the reader opened meanwhile.
  const erase = (asked: Erasing): Promise<unknown> => {
    const mine = (now: Erasing | null): Erasing | null => (now?.key === asked.key ? null : now);
    setErasing({ ...asked, progress: { done: 0, total: asked.count ?? 0 } });
    return wordLookups({ type: 'word_lookups', page: asked.page, mode: asked.mark.mode, text: asked.mark.text, erase: true })
      .then(() => {
        setOpen((now) => (now === asked.key ? null : now));
        setErasing(mine);
        return load(tabId);
      })
      .catch((thrown: unknown) => { setErasing(mine); fail(thrown); });
  };
  useEffect(() => {
    if (erasing?.progress == null) return;
    const key = wordEraseKey(pageKeyOf(erasing.page), erasing.mark.mode, erasing.mark.text);
    const listener = (message: Partial<WordEraseProgress>) => {
      if (message.type === 'erase_progress' && message.key === key) setErasing((now) => (now === null || now.progress === null ? now : { ...now, progress: { done: message.done ?? 0, total: message.total ?? 0 } }));
      return false;
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [erasing?.key, erasing?.progress == null]);
  const signIn = useSignIn(() => void load(tabId).catch(fail));
  /** The reader is easy to miss behind one button, so the panel points at it the first few times it opens (Đông, 15/12/2026). */
  const [pdfHintsLeft, setPdfHintsLeft] = useState(0);
  const hintCounted = useRef(false);
  useEffect(() => { void readExtensionPrefs().then((prefs) => setPdfHintsLeft(prefs.pdfHintsLeft)); }, []);
  const endPdfHint = (): void => {
    setPdfHintsLeft(0);
    void writeExtensionPrefs({ pdfHintsLeft: 0 });
  };
  /** With a file, the reader opens next to the tab that shows it and reads the file from that tab (`viewerUrl`).
   *  Chrome refuses an `openerTabId` that is gone, so when that tab was closed meanwhile the reader opens at the end, and fetches the file through a tab of its own. */
  const openViewer = (file: PdfTab | null = null): void => {
    endPdfHint();
    if (file === null) return void chrome.tabs.create({ url: chrome.runtime.getURL('viewer.html') });
    openBeside(viewerUrl(file.url));
  };
  /** Chrome keeps a `file://` tab out of Meng's sight while file access is off, so the user picks the file again; the dialog has to open on the click, here, and the handle crosses to the reader. */
  const choosePdf = (): void => {
    endPdfHint();
    const open = window.showOpenFilePicker;
    if (open === undefined) return openViewer();
    /** `startIn` is Chrome's (the first time only; `id` brings back the last folder after that), not yet in TypeScript's DOM types. */
    const options: OpenFilePickerOptions & { startIn?: 'downloads' } = { types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }], excludeAcceptAllOption: true, id: 'meng-pdf', startIn: 'downloads' };
    void open(options)
      .then(([handle]) => { if (handle !== undefined) openBeside(pickedViewerUrl(offerPicked(handle))); }, () => {});
  };
  const openBeside = (path: string): void => {
    const url = chrome.runtime.getURL(path);
    void chrome.tabs.create({ url, ...(tabIndex.current === null ? {} : { index: tabIndex.current + 1 }), ...(tabId === null ? {} : { openerTabId: tabId }) })
      .catch(() => chrome.tabs.create({ url }))
      .catch(fail);
  };
  const reloadTab = (): void => { if (tabId !== null) void chrome.tabs.reload(tabId).catch(fail); };
  const openLibrary = () => void readDevicePrefs().then(({ backendUrl }) => chrome.tabs.create({ url: `${backendUrl}/` }));
  const openOptions = (section: 'advanced' | 'account') => () => void chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#${section}`) });
  const pageUrl = (): string | null => {
    const page = state?.page;
    return page === undefined ? null : page.kind === 'web' ? page.url : page.url ?? `pdf:${page.fingerprint}`;
  };
  const report = (): void => {
    setMenu(false);
    const spot = tabId === null ? Promise.resolve(null) : askLastLookup(tabId);
    void spot.then((last) => openReport({
      from: 'panel', kind: 'bug', error: error === null ? null : { code: error, at: Date.now(), surface: 'panel' }, spot: last, url: pageUrl(), lookup: null,
    }));
  };
  const wrongAnswer = (mark: MarkView): void => openReport({
    from: 'panel', kind: 'answer', error: null, spot: null, url: pageUrl(), lookup: { text: mark.text, sentence: mark.sentence, meaning: mark.meaning },
  });
  const retry = (): void => {
    setError(null);
    void reload();
  };

  const images = new Set<string>(state?.images ?? []);
  const card = (row: Row, onPage: boolean) => (
    <WordRow key={row.key} t={t} row={row} onPage={onPage} images={images} open={open === row.key} flash={flash.has(row.key)} unsynced={signedIn && row.marks.some((mark) => mark.pending && !mark.waiting)}
      at={open === row.key ? at : null}
      refOf={(element) => { if (element === null) rows.current.delete(row.key); else rows.current.set(row.key, element); }}
      onToggle={() => toggle(row, onPage)} onVisit={(lookupId) => visit(row, lookupId)} erasing={erasing?.key === row.key ? erasing : null}
      onErase={(asking) => { if (asking) askErase(row); else setErasing((now) => (now?.key === row.key && now.progress === null ? null : now)); }}
      onEraseRun={() => (erasing?.key === row.key ? erase(erasing) : Promise.resolve())} onWrong={wrongAnswer} />
  );
  const sheet = (list: Row[], onPage: boolean, dashed = false) => (
    <div className={`overflow-hidden rounded-xl border ${dashed ? 'border-dashed border-line bg-transparent' : 'border-hair bg-surface shadow-xs'}`}>
      {groupsOf(list, state?.page.kind === 'pdf').map(({ label, rows: group }) => (
        <Fragment key={label ?? 'all'}>
          {label !== null && <div className="meng-sheet-label border-t border-hair-soft bg-well px-3.5 pt-1.5 pb-1 text-xs font-medium text-ink-muted first:border-t-0">{t('panel.pageNumber', { page: label })}</div>}
          {group.map((row) => card(row, onPage))}
        </Fragment>
      ))}
    </div>
  );

  const pdf = state?.page.kind === 'pdf';
  /** Only on a page Meng reads, where the plain "Meng PDF" button stands and no other bird talks; a show counts only once it is on screen. */
  // A guest's sign-in is the panel's one red button, so the PDF tip's own button steps back to secondary while it shows.
  const guestFoot = loaded && session === 'none' && (signIn.state.kind === 'idle' || signIn.state.kind === 'opening');
  const showPdfHint = loaded && pdfHintsLeft > 0 && state !== null && !pdf && !inReader && !ignored;
  const countPdfHint = (): void => {
    if (hintCounted.current) return;
    hintCounted.current = true;
    void writeExtensionPrefs({ pdfHintsLeft: pdfHintsLeft - 1 });
  };
  const host = state === null ? (pdfTab === null ? null : hostOfUrl(pdfTab.url)) : hostOf(state.page);
  const hidden = loaded && state === null && error === null && pdfTab === null && !inReader;
  const title = state?.page.title ?? pdfTab?.title ?? (hidden ? t('panel.hiddenTab') : null);
  const signInNow = signIn.state;
  const birdFree = signInNow.kind === 'idle' || signInNow.kind === 'refused' || (signInNow.kind === 'failed' && signInNow.code === 'extension_not_allowed');
  return (
    <TooltipProvider>
      <main data-meng-panel className="isolate flex h-full flex-col overflow-hidden bg-paper text-ink">
        {newsOpen && <NewsView t={t} news={news} onBack={closeNews} />}
        {/* Hidden, not taken away: the quick lookup and the open row are still there when the reader comes back from the news. */}
        <div ref={beside} className={newsOpen ? 'hidden' : 'contents'}>
        <header className="relative z-20 flex items-start gap-3 border-b border-hair px-4 pt-3.5 pb-3">
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-base leading-6 font-semibold whitespace-nowrap">
              {t(pdf || inReader || pdfTab !== null ? 'panel.thisFile' : 'panel.thisPage')}
              {state !== null && !ignored && placed.length > 0 && <Count n={placed.length} />}
            </h1>
            {title !== null && (
              // A long title gives way to the host: the host says where the reader is, so it is never the part cut off.
              <p className={`mt-0.5 text-xs font-medium text-ink-muted ${hidden ? 'text-pretty' : 'flex min-w-0'}`} data-meng-page-title>
                {hidden ? <>{title}{host !== null && title !== '' ? ' · ' : ''}{host}</> : <>
                  <span className="truncate">{title}</span>
                  {host !== null && <span className="max-w-[60%] shrink-0 truncate whitespace-pre">{title !== '' ? ' · ' : ''}{host}</span>}
                </>}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1">
            {!pdf && !inReader && <ReaderButton t={t} file={pdfTab} onOpen={() => openViewer(pdfTab)} />}
            <PanelMenu t={t} open={menu} onOpenChange={setMenu} page={ignored ? null : state?.page ?? null} signedIn={signedIn} unseen={news?.unseen === true} onNews={() => setNewsOpen(true)}
            onOff={(rule) => setRules([{ ...rule, subdomains: false, ignored: true }])} onLibrary={openLibrary} onOptions={() => void chrome.runtime.openOptionsPage()} onReport={report} />
          </div>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-3 pb-5 *:flex-none" data-meng-panel-body>
          <QuickLookup t={t} prefs={prefs} surface="panel" onActive={setAsking} />
          {!asking && showPdfHint && !newsOpen && <PdfHint t={t} bird={birdFree} quiet={guestFoot} onShown={countPdfHint} onTry={() => openViewer()} onDismiss={endPdfHint} />}
          <SignInCard t={t} state={signIn.state} library={library} onRetry={signIn.start} onProceed={signIn.proceed} onExport={openOptions('advanced')} onDismiss={signIn.dismiss} onChangeServer={openOptions('advanced')} onOpenOptions={openOptions('account')} />
          {!asking && (
            <>
          {error !== null && <Trouble t={t} code={error} onRetry={retry} />}
          {loaded && state === null && error === null && pdfTab !== null && (
            <Chat data="pdf-tab">
              <Said pose={birdFree ? 'normal' : null}>
                <Bubble>{t('panel.pdfChatIs')}</Bubble>
                <Bubble>{t('panel.pdfChatOpen')}<Do><Button size="sm" onClick={() => openViewer(pdfTab)} data-meng-open-file><FileText data-icon="inline-start" />{t('panel.openFile')}</Button></Do></Bubble>
              </Said>
            </Chat>
          )}
          {loaded && state === null && error === null && pdfTab === null && inReader && (
            <Empty pose={birdFree ? 'normal' : null} title={t('panel.readerEmptyTitle')} data="reader-empty">
              <p className="max-w-[270px] text-ink-soft">{t('panel.readerEmpty')}</p>
            </Empty>
          )}
          {hidden && <NoTextChat quiet={guestFoot} key={tabId ?? 'none'} t={t} fileOff={hint} bird={birdFree} onReload={reloadTab} onChoosePdf={choosePdf} />}
          {state !== null && ignored && marks !== null && (
            <>
              <div className="flex flex-col items-center gap-2 rounded-xl border border-cream-line bg-cream px-4 pt-4 pb-4.5 text-center" data-meng-ignored={marks.ignoredBy.map((rule) => rule.scope).join(' ')}>
                <Mascot pose="sleep" size={88} />
                <h2 className="text-base leading-6 font-semibold">{t('panel.offTitle')}</h2>
                <p>{offText(t, marks.ignoredBy)}</p>
                <Button className="mt-1" variant={guestFoot ? 'secondary' : 'default'} data-meng-underline-on
                  onClick={() => setRules(marks.ignoredBy.map(({ scope, value, subdomains }) => ({ scope, value, subdomains, ignored: false })))}>
                  {t('panel.turnBackOn')}
                </Button>
              </div>
              {marks.marks.length > 0 && (
                <div className="grid gap-2">
                  <Fold label={t('panel.lookedUpHere')} count={offList.length} open={offListOpen} onClick={() => setOffListOpen(!offListOpen)} data="off-list" />
                  {offListOpen && sheet(offList, false)}
                </div>
              )}
            </>
          )}
          {state !== null && !ignored && marks !== null && (
            <>
              {placed.length === 0 && missing.length === 0 && (
                <Empty pose={birdFree && !showPdfHint ? 'normal' : null} title={t('panel.emptyTitle')} data="empty">
                  <p className="max-w-[270px] text-ink-soft">{withParts(t('panel.empty'), {
                    keys: <Kbd>{altShortcut('M')}</Kbd>,
                  })}</p>
                </Empty>
              )}
              {placed.length > 0 && <div data-meng-page-places={placed.length}>{sheet(placed, true)}</div>}
              {missing.length > 0 && (
                <div className="grid gap-2" data-meng-page-missing={missing.length}>
                  <Fold label={t('panel.missing')} count={missing.length} open={missingOpen} onClick={() => setMissingOpen(!missingOpen)} data="missing" />
                  {missingOpen && (
                    <>
                      <p className="px-0.5 text-[13px] leading-[18px] text-ink-soft">{t('panel.missingHint')}</p>
                      {sheet(missing, false, true)}
                    </>
                  )}
                </div>
              )}
              {placed.length > 0 && news?.unseen === true && !showPdfHint && <NewsSay t={t} news={news} bird={birdFree} onOpen={() => setNewsOpen(true)} />}
            </>
          )}
            </>
          )}
        </div>
        {guestFoot && (
          <footer className="flex items-center gap-3 border-t border-hair bg-surface py-2.5 pr-3 pl-4 text-[13px] leading-[18px] text-ink-soft" data-meng-guest>
            <span className="min-w-0 flex-1">{t('panel.guest')}</span>
            {signingIn(signIn.state)
              ? <Button disabled data-meng-sign-in-opening>{t('signIn.opening')} <span className="meng-dots" aria-hidden><i /><i /><i /></span></Button>
              : <Button onClick={signIn.start} data-meng-sign-in>{t('panel.signIn')}</Button>}
          </footer>
        )}
        </div>
      </main>
    </TooltipProvider>
  );
}

/** One word with its lookups on the page, or one passage. Closed it is the word and its meaning; open it carries the rest, one row at a time. A word looked up in more
 *  than one place says how many times, and its open row steps between those places only, showing the lookup of each; off the page it lists each lookup's sentence. */
function WordRow({ t, row, onPage, images, open, flash, unsynced, at, refOf, onToggle, onVisit, erasing, onErase, onEraseRun, onWrong }: {
  t: Translate; row: Row; onPage: boolean; images: ReadonlySet<string>; open: boolean; flash: boolean; unsynced: boolean; at: LookupId | null;
  refOf: (element: HTMLElement | null) => void; onToggle: () => void; onVisit: (lookupId: LookupId) => void;
  erasing: Erasing | null; onErase: (asking: boolean) => void; onEraseRun: () => Promise<unknown>; onWrong: (mark: MarkView) => void;
}) {
  const [dictionary, setDictionary] = useState(false);
  /** Off the page an open row lists the word's lookups, the newest first, a few at a time: a word looked up hundreds of times keeps its actions in reach. */
  const [listing, setListing] = useState(OFF_PAGE_FIRST);
  /** An open row shows the start of a long passage and of its translation, so its actions stay in reach; the button under them shows both whole. */
  const [whole, setWhole] = useState(false);
  useEffect(() => {
    if (open) return;
    setDictionary(false);
    setWhole(false);
    setListing(OFF_PAGE_FIRST);
  }, [open]);
  // While the row folds shut it keeps the look it had open: the head eases back with the body, and the stepper stays as it was.
  const shown = useLinger(open);
  const lastAt = useRef<LookupId | null>(null);
  if (open) lastAt.current = at;
  const mark = shownOf(row, onPage && shown ? (open ? at : lastAt.current) : null);
  const newest = onPage ? [mark] : [...row.marks].sort((a, b) => (a.lookupId < b.lookupId ? 1 : -1));
  const listed = newest.slice(0, listing);
  const unlisted = newest.length - listed.length;
  const times = row.marks.length;
  const index = row.marks.indexOf(mark);
  const go = (by: number): void => onVisit(row.marks[(index + by + times) % times]!.lookupId);
  const image = images.has(mark.lookupId);
  const gloss = mark.senses[0]?.terms.slice(0, 3).join(', ') ?? null;
  const lemma = mark.lemma !== null && fold(mark.lemma) !== fold(mark.text) ? mark.lemma : null;
  const long = mark.mode === 'passage' && Math.max(mark.text.length, mark.meaning?.length ?? 0) > LONG_PASSAGE;
  const partsOf = (one: MarkView) => one.sections.filter((section) => section.key !== 'meaning' && section.key !== 'lemma' && section.text.trim() !== '');
  return (
    <div ref={refOf} data-meng-word={row.key} data-meng-shown={mark.lookupId} data-meng-lookups={row.marks.length} data-open={open} data-flash={flash}
      className={`meng-word border-t border-hair-soft transition-colors duration-200 first:border-t-0 [.meng-sheet-label+&]:border-t-0 ${open ? 'bg-cream' : ''}`}>
      <div className={`flex items-stretch transition-colors duration-200 ${open ? '' : 'hover:bg-cream'}`}>
        <button type="button" aria-expanded={open} onClick={onToggle} data-meng-panel-mark={row.key}
          className={`meng-ease block min-w-0 flex-1 cursor-pointer pt-2.5 pr-1 pl-3.5 text-left outline-none transition-[padding] focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ink ${open ? 'pb-1.5' : 'pb-2.5'}`}>
          {mark.mode === 'passage'
            ? <span className={`text-[15px] leading-[22px] font-medium [overflow-wrap:anywhere] ${!shown ? 'block truncate' : long && !whole ? 'line-clamp-2' : 'block'}`}>“{mark.text}”</span>
            : (
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[15px] leading-[22px] font-medium">
                <span className={onPage ? `meng-head-mark ${markClass(mark)}` : ''}>{mark.text}</span>
                {shown && mark.phonetic !== null && <span className={`meng-ease text-[13px] leading-5 font-normal text-ink-soft transition-opacity starting:opacity-0 ${open ? '' : 'opacity-0'}`}>{mark.phonetic}</span>}
                {shown && lemma !== null && <span className={`meng-ease text-[13px] leading-5 font-normal text-ink-soft transition-opacity starting:opacity-0 ${open ? '' : 'opacity-0'}`}>{withParts(t('panel.lemmaOf'), { word: <b className="font-medium text-ink">{lemma}</b> })}</span>}
              </span>
            )}
          <Meaning t={t} mark={mark} gloss={gloss} open={open} clamp={!shown ? 'line-clamp-2' : long && !whole ? 'line-clamp-8' : 'block'} />
        </button>
        {/* The chevron and the badges beside it open the row too: they are part of its head, and the button stays the one place for the keyboard. */}
        <div className="flex cursor-pointer items-center gap-1 pr-3 text-ink-muted" onClick={onToggle} data-meng-row-end={row.key}>
          {image && (
            <Tooltip>
              <TooltipTrigger render={<span className="flex" />} aria-label={t(onPage ? 'panel.image' : 'panel.imageHint')} data-meng-image={mark.lookupId}><ImageIcon size={14} /></TooltipTrigger>
              <TooltipContent side="left" className="max-w-56">{t(onPage ? 'panel.image' : 'panel.imageHint')}</TooltipContent>
            </Tooltip>
          )}
          {unsynced && (
            <Tooltip>
              <TooltipTrigger render={<span className="flex" />} aria-label={t('panel.notSynced')} data-meng-unsynced><CloudOff size={14} /></TooltipTrigger>
              <TooltipContent side="left">{t('panel.notSynced')}</TooltipContent>
            </Tooltip>
          )}
          {times > 1 && (
            <Tooltip>
              <TooltipTrigger render={<span className="flex" />} aria-label={t('panel.timesHint', { count: times })} data-meng-times={times}>
                <Count n={times} label={t('panel.times', { count: times })} />
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-56">{t('panel.timesHint', { count: times })}</TooltipContent>
            </Tooltip>
          )}
          <Chevron open={open} />
        </div>
      </div>
      <Reveal open={open}>
        <div className="grid gap-2.5 px-3.5 pt-0.5 pb-3 text-[15px] leading-[22px]" data-meng-word-detail>
          {long && (
            <Button variant="ghost" size="sm" aria-expanded={whole} data-meng-passage-whole={whole} className="-ml-2 w-fit text-ink-soft [overflow-anchor:none] hover:bg-surface"
              onClick={(event) => {
                setWhole(!whole);
                // Its head has scrolled away above the list: bring it back, so the passage reads from its start.
                const head = event.currentTarget.closest('[data-meng-word]');
                const list = event.currentTarget.closest('[data-meng-panel-body]');
                requestAnimationFrame(() => {
                  if (head !== null && list !== null && head.getBoundingClientRect().top < list.getBoundingClientRect().top) head.scrollIntoView({ block: 'start' });
                });
              }}>
              <ChevronDown data-icon="inline-start" className={whole ? 'rotate-180' : ''} />{t(whole ? 'passage.less' : 'passage.whole')}
            </Button>
          )}
          {listed.map((one) => (
            <Fragment key={one.lookupId}>
              {!onPage && sentenceAdds(one) && <p className="text-ink-soft" data-meng-word-sentence={one.lookupId}>“{withWord(one.sentence, one.text, one.pending ? 'meng-rest-dotted' : 'meng-rest')}”</p>}
              {one.waiting && <p className="flex min-h-[26px] items-center gap-2 text-[13px] leading-[18px] text-ink-soft" data-meng-waiting><AiWait />{t('panel.explaining')}</p>}
              {partsOf(one).map((section) => (
                <div key={section.key}>
                  <div className="mb-px flex items-center gap-1.5 text-xs font-medium text-ink-muted">{iconOf(section.key)}{sectionLabel(t, section.key) ?? section.label}</div>
                  <p className="whitespace-pre-line"><Emphasis text={section.text} /></p>
                </div>
              ))}
            </Fragment>
          ))}
          {unlisted > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setListing(listing + OFF_PAGE_MORE)} data-meng-word-more={unlisted} className="-ml-1 w-fit text-ink-soft hover:bg-surface">
              <ChevronDown data-icon="inline-start" />{t('panel.moreLookups', { count: Math.min(unlisted, OFF_PAGE_MORE), left: unlisted })}
            </Button>
          )}
          {mark.mode === 'word' && mark.senses.length > 0 && (
            <div>
              <button type="button" aria-expanded={dictionary} onClick={() => setDictionary(!dictionary)} data-meng-dictionary
                className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink">
                {iconOf('dictionary')}{t('panel.dictionary')} <Chevron open={dictionary} size={14} />
              </button>
              <Reveal open={dictionary}>
                <div className="grid gap-0.5 pt-1">
                  {mark.senses.slice(0, 5).map((sense, index) => (
                    <p key={index}><span className="mr-1.5 font-medium text-ink-muted">{sense.pos}</span>{sense.terms.slice(0, 5).join(', ')}</p>
                  ))}
                </div>
              </Reveal>
            </div>
          )}
          <div className="-mx-3.5 -mb-3 flex min-h-11 items-center gap-1.5 border-t border-cream-line py-1.5 pr-1.5 pl-2.5">
            {onPage && times > 1 && (
              <div role="group" aria-label={t('panel.stepLabel', { word: quoteOf(mark.text) })} data-meng-find-bar={row.key} data-meng-find-position={`${index + 1}/${times}`}
                className="inline-flex h-7 items-center rounded-lg border border-line bg-surface shadow-xs">
                <StepButton label={t('panel.previous')} onClick={() => go(-1)} data="prev"><ArrowUp size={14} /></StepButton>
                <span className="px-0.5 text-[13px] font-medium whitespace-nowrap tabular-nums" aria-live="polite">{t('panel.stepPosition', { index: index + 1, total: times })}</span>
                <StepButton label={t('panel.next')} onClick={() => go(1)} data="next"><ArrowDown size={14} /></StepButton>
              </div>
            )}
            <IconButton label={t('panel.wrongAnswer')} side="left" className="ml-auto text-ink-muted" onClick={() => onWrong(mark)} data-meng-wrong={mark.lookupId}><Flag /></IconButton>
            <EraseQuestion t={t} row={row} erasing={erasing} onErase={onErase} onEraseRun={onEraseRun} />
          </div>
        </div>
      </Reveal>
    </div>
  );
}

/** The AI's meaning in bold when the row is open; the dictionary's gloss in regular weight while there is none; the sparkle while the AI answers. */
/** The size and weight ease along with the fold; the two-line clamp comes back only once the row is shut. An open row of a long passage keeps a clamp too, a looser one. */
function Meaning({ t, mark, gloss, open, clamp }: { t: Translate; mark: MarkView; gloss: string | null; open: boolean; clamp: 'line-clamp-2' | 'line-clamp-8' | 'block' }) {
  const text = mark.meaning ?? gloss;
  const size = open ? 'mt-0.5 text-[15px] leading-[22px]' : 'mt-0 text-[13px] leading-[18px]';
  const tone = open && mark.meaning !== null ? 'font-medium text-ink' : 'font-normal text-ink-soft';
  if (text === null && !mark.waiting) return null;
  return (
    <span className={`meng-ease transition-[font-size,line-height,font-weight,color,margin-top] [overflow-wrap:anywhere] ${clamp} ${size} ${tone}`} data-meng-meaning={mark.meaning === null ? 'dictionary' : 'ai'}>
      {mark.waiting && mark.meaning === null && !open && <><AiWait />{' '}</>}
      {text ?? (open ? null : t('panel.explaining'))}
    </span>
  );
}

/** Folds its content open and shut by height. It stays mounted while it folds shut, so the closing is seen too. */
function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
  if (!useLinger(open)) return null;
  return (
    <div className="meng-reveal" data-open={open} inert={!open}>
      <div className="meng-reveal-inner">{children}</div>
    </div>
  );
}

/** True while `open`, and for as long as the fold takes after it turns false. */
function useLinger(open: boolean): boolean {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const timer = setTimeout(() => setMounted(false), REVEAL_MS);
    return () => clearTimeout(timer);
  }, [open]);
  return open || mounted;
}

function Chevron({ open, size }: { open: boolean; size?: number }) {
  return <ChevronDown size={size} className={`shrink-0 transition-transform duration-200 motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />;
}

/** One arrow of the attached "Chỗ 1/2" pair: the one place Meng's buttons are 24 px tall, since the two touch and make one target together. */
function StepButton({ label, onClick, data, children }: { label: string; onClick: () => void; data: string; children: ReactNode }) {
  return <IconButton label={label} size="icon-xs" className="w-7 rounded-md text-ink-soft" onClick={onClick} data-meng-find-step={data}>{children}</IconButton>;
}

/** Meng PDF sits beside ⋯ with its name on it, since an icon alone went unnoticed (Đông, 15/12/2026). It stays quiet: on a tab that shows a PDF in Chrome's viewer the red button is in the bird's words,
 *  and this one opens that file too; in Meng's reader it is hidden; elsewhere it opens the empty reader. */
function ReaderButton({ t, file, onOpen }: { t: Translate; file: PdfTab | null; onOpen: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="secondary" size="sm" onClick={onOpen} data-meng-open-reader={file === null ? 'empty' : 'file'} />}>
        <FileText data-icon="inline-start" />{t('panel.readPdf')}
      </TooltipTrigger>
      <TooltipContent side="bottom">{t(file === null ? 'panel.openViewer' : 'panel.openThisFile')}</TooltipContent>
    </Tooltip>
  );
}

/** The bird's tip at the top of the body, the first `PDF_HINTS` times the panel shows the "Meng PDF" button. It pushes the list down rather than float over it,
 *  so the word the popup's Chi tiết opened is never under it. */
function PdfHint({ t, bird, quiet, onShown, onTry, onDismiss }: { t: Translate; bird: boolean; quiet: boolean; onShown: () => void; onTry: () => void; onDismiss: () => void }) {
  useEffect(() => { onShown(); }, [onShown]);
  return (
    <Chat data="pdf-hint">
      <Said pose={bird ? 'happy' : null}>
        <Bubble>
          {withParts(t('panel.pdfTip'), { button: <b className="font-medium">{t('panel.readPdf')}</b> })}
          <Do>
            <Button size="sm" variant={quiet ? 'secondary' : 'default'} onClick={onTry} data-meng-pdf-hint-try>{t('panel.pdfNewTry')}</Button>
            <Button size="sm" variant="ghost" onClick={onDismiss} data-meng-pdf-hint-later>{t('panel.pdfNewLater')}</Button>
          </Do>
        </Bubble>
      </Said>
    </Chat>
  );
}

/** The ⋯ button and its menu hang together as one shape: the open button turns into a tab of the menu, which spans the width of the list below. */
function PanelMenu({ t, open, onOpenChange, page, signedIn, unseen, onNews, onOff, onLibrary, onOptions, onReport }: {
  t: Translate; open: boolean; onOpenChange: (open: boolean) => void; page: PageRef | null; signedIn: boolean; unseen: boolean; onNews: () => void;
  onOff: (rule: Pick<IgnoreRule, 'scope' | 'value'>) => void; onLibrary: () => void; onOptions: () => void; onReport: () => void;
}) {
  const host = page === null ? null : hostOf(page);
  /** The key Chrome holds for the quick lookup window, which the person may have changed or taken away. The menu teaches it. */
  const [quickKey, setQuickKey] = useState('');
  useEffect(() => {
    if (open) void chrome.commands.getAll().then((all) => setQuickKey(all.find((one) => one.name === QUICK_COMMAND)?.shortcut ?? ''), () => {});
  }, [open]);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="relative" aria-label={t('panel.menu')} data-meng-menu />}>
        <Ellipsis />
        {unseen && <span className="absolute top-1 right-1 size-2 rounded-full bg-red-deep shadow-[0_0_0_1.5px_var(--paper)]" data-meng-menu-dot />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={9} finalFocus={(how) => how === 'keyboard'} className="meng-drop w-[calc(100vw-2rem)] overflow-visible rounded-xl rounded-tr-none p-1 shadow-none" data-meng-menu-content>
        <svg className="meng-drop-tab" width="48" height="46" viewBox="0 0 48 46" aria-hidden="true">
          <path d="M0 44.5A12.5 12.5 0 0 0 12.5 32V10.5A10 10 0 0 1 22.5 0.5H37.5A10 10 0 0 1 47.5 10.5V46H0Z" fill="var(--surface)" />
          <path d="M0 44.5A12.5 12.5 0 0 0 12.5 32V10.5A10 10 0 0 1 22.5 0.5H37.5A10 10 0 0 1 47.5 10.5V46" fill="none" stroke="var(--hair)" strokeWidth="1" />
        </svg>
        <button type="button" className="meng-drop-btn grid size-9 cursor-pointer place-items-center rounded-[10px] text-ink focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ink"
          tabIndex={-1} aria-label={t('panel.closeMenu')} onClick={() => onOpenChange(false)}>
          <Ellipsis />
        </button>
        {page !== null && (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel className="px-2.5 pt-1.5 pb-0.5 text-xs font-medium text-ink-muted">{t('panel.underlineOff')}</DropdownMenuLabel>
              <DropdownMenuItem className="flex-col items-start gap-0 px-2.5 py-1.5" data-meng-off-page onClick={() => onOff({ scope: 'page', value: pageKeyOf(page) })}>
                <span className="font-medium">{t(page.kind === 'pdf' ? 'panel.offFile' : 'panel.offPage')}</span>
                {page.title !== '' && <span className="w-full truncate text-[13px] leading-[18px] text-ink-soft">{page.title}</span>}
              </DropdownMenuItem>
              {host !== null && (
                <DropdownMenuItem className="flex-col items-start gap-0 px-2.5 py-1.5" data-meng-off-host={host} onClick={() => onOff({ scope: 'host', value: host })}>
                  <span className="font-medium">{t('panel.offHost', { host })}</span>
                  <span className="text-[13px] leading-[18px] whitespace-normal text-ink-soft">{t('panel.offHostHint')}</span>
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator className="mx-[7px] bg-hair-soft" />
          </>
        )}
        <DropdownMenuItem className="min-h-9 justify-between px-2.5 font-medium" onClick={() => void chrome.runtime.sendMessage({ type: 'open_quick' } satisfies ContentRequest).catch(() => {})} data-meng-menu-quick>
          {t('quick.page')}{quickKey !== '' && <span className="text-xs font-medium text-ink-muted">{quickKey}</span>}
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-9 justify-between px-2.5 font-medium" onClick={onNews} data-meng-menu-news>
          {t('news.title')}{unseen && <span className="inline-flex h-[22px] items-center rounded-full bg-yellow px-2 text-xs font-medium text-on-yellow">{t('news.newBadge')}</span>}
        </DropdownMenuItem>
        {signedIn && <DropdownMenuItem className="min-h-9 px-2.5 font-medium" onClick={onLibrary} data-meng-menu-library>{t('panel.openLibrary')}</DropdownMenuItem>}
        <DropdownMenuItem className="min-h-9 px-2.5 font-medium" onClick={onOptions} data-meng-menu-options>{t('panel.options')}</DropdownMenuItem>
        <DropdownMenuSeparator className="mx-[7px] bg-hair-soft" />
        <DropdownMenuItem className="min-h-9 px-2.5 font-medium" onClick={onReport} data-meng-menu-report>{t('panel.report')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Count({ n, label }: { n: number; label?: string }) {
  return <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-hair bg-well px-1.5 text-xs font-medium whitespace-nowrap text-ink-soft tabular-nums">{label ?? n}</span>;
}

function Fold({ label, count, open, onClick, data }: { label: string; count: number; open: boolean; onClick: () => void; data: string }) {
  return (
    <button type="button" aria-expanded={open} onClick={onClick} data-meng-fold={data}
      className="group/count flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-lg pr-2.5 pl-1.5 text-left text-[13px] leading-[18px] font-medium text-ink-soft hover:bg-sunk hover:text-ink focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ink">
      {label} <Count n={count} />
      <span className="ml-auto flex text-ink-muted"><Chevron open={open} /></span>
    </button>
  );
}

/** `pose` null: another card on screen already has the bird, and a screen has one at most. */
function Empty({ pose, title, data, children }: { pose: 'normal' | 'think' | null; title: string; data: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-1 py-9 text-center" data-meng-empty={data}>
      {pose !== null && <Mascot pose={pose} size={104} />}
      <h2 className="text-base leading-6 font-semibold text-balance">{title}</h2>
      {children}
    </div>
  );
}

/** The bird talks instead of listing every cause at once (Đông, 15/12/2026): it asks what the tab shows, and the answer brings one way out with one button.
 *  Chrome hides a tab Meng cannot read, a `file://` one included even with `activeTab`, so the panel has to ask. Only one bird at a time: the avatar moves to the newest words. */
function Chat({ data, children }: { data: string; children: ReactNode }) {
  return <div className="grid gap-2.5 pt-1" data-meng-chat={data}>{children}</div>;
}

function Said({ pose, indent = false, children }: { pose: MascotPose | null; indent?: boolean; children: ReactNode }) {
  return (
    <div className={`flex items-end gap-2 ${pose === null && indent ? 'pl-16' : ''}`}>
      {pose !== null && <Mascot pose={pose} size={56} />}
      <div className="grid min-w-0 justify-items-start gap-1.5">{children}</div>
    </div>
  );
}

function Bubble({ children }: { children: ReactNode }) {
  return <div className="max-w-[264px] rounded-[4px_16px_16px_16px] border border-hair bg-surface px-3.5 py-2.5 text-sm leading-5 text-ink" data-meng-bubble>{children}</div>;
}

function Do({ children }: { children: ReactNode }) {
  return <span className="mt-2.5 flex flex-wrap items-center gap-2">{children}</span>;
}

type Answer = 'pdf' | 'web' | 'file';
const ANSWER: Record<Answer, MessageKey> = { pdf: 'panel.chatPdf', web: 'panel.chatWeb', file: 'panel.chatFile' };

function NoTextChat({ t, fileOff, bird, quiet, onReload, onChoosePdf }: { t: Translate; fileOff: boolean; bird: boolean; quiet: boolean; onReload: () => void; onChoosePdf: () => void }) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [later, setLater] = useState(false);
  const [picking, setPicking] = useState(false);
  const switchName = <b className="font-medium">{t(fileSwitchLabel(chrome.i18n.getUILanguage()))}</b>;
  const settings = () => void chrome.tabs.create({ url: extensionSettingsUrl(chrome.runtime.id) });
  const choices: Answer[] = fileOff ? ['pdf', 'web', 'file'] : ['pdf', 'web'];
  const other = <Button size="sm" variant="ghost" onClick={() => { setAnswer(null); setLater(false); setPicking(false); }} data-meng-chat-other>{t('panel.chatOther')}</Button>;
  const choose = () => { setPicking(true); onChoosePdf(); };
  return (
    <Chat data={answer ?? 'ask'}>
      <Said pose={bird && answer === null ? 'think' : null} indent={bird}>
        <Bubble>{t('panel.chatHello')}</Bubble>
        <Bubble>{t('panel.chatAsk')}</Bubble>
      </Said>
      {answer === null && (
        <div className={`flex flex-wrap justify-end gap-1.5 ${bird ? 'pl-16' : ''}`}>
          {choices.map((key) => (
            <Button key={key} variant="secondary" onClick={() => setAnswer(key)} data-meng-chat-choice={key} className="px-3.5 text-[13px]">
              {t(ANSWER[key])}
            </Button>
          ))}
        </div>
      )}
      {answer !== null && (
        <>
          <p className="ml-auto max-w-[220px] rounded-[16px_4px_16px_16px] bg-sunk px-3.5 py-2 text-sm leading-5 font-medium" data-meng-chat-answer>{t(ANSWER[answer])}</p>
          <Said pose={bird ? 'happy' : null}>
            {answer === 'pdf' && (
              <Bubble>{t(fileOff ? 'panel.chatPdfReply' : 'panel.chatPdfReplyOn')}<Do><Button size="sm" variant={quiet ? 'secondary' : 'default'} onClick={choose} data-meng-choose-pdf><FileText data-icon="inline-start" />{t('panel.choosePdf')}</Button>{other}</Do></Bubble>
            )}
            {answer === 'pdf' && picking && <Bubble>{t('panel.chatPdfPicking')}</Bubble>}
            {answer === 'web' && <Bubble>{t('panel.chatWebReply')}<Do><Button size="sm" variant={quiet ? 'secondary' : 'default'} onClick={onReload} data-meng-reload>{t('panel.reloadTab')}</Button>{other}</Do></Bubble>}
            {answer === 'file' && <Bubble>{withParts(t('panel.chatFileReply'), { switch: switchName })}<Do><Button size="sm" variant={quiet ? 'secondary' : 'default'} onClick={settings} data-meng-file-settings>{t('panel.fixFileButton')}</Button>{other}</Do></Bubble>}
          </Said>
          {answer === 'pdf' && fileOff && (
            <div className={`grid justify-items-start gap-2 ${bird ? 'pl-16' : ''}`}>
              <button type="button" aria-expanded={later} onClick={() => setLater(!later)} data-meng-chat-later
                className="flex cursor-pointer items-center gap-1.5 rounded-md text-[13px] leading-[18px] font-medium text-ink-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
                {t('panel.chatPdfLater')}<span className="flex text-ink-muted"><Chevron open={later} /></span>
              </button>
              {later && <Bubble>{withParts(t('panel.chatPdfSwitch'), { switch: switchName })}<Do><Button size="sm" variant="secondary" onClick={settings}>{t('panel.fixFileButton')}</Button></Do></Bubble>}
            </div>
          )}
        </>
      )}
    </Chat>
  );
}

async function fileHintOf(tabId: number): Promise<boolean> {
  const [tab, fileAccess] = await Promise.all([chrome.tabs.get(tabId).catch(() => undefined), chrome.extension.isAllowedFileSchemeAccess()]);
  return fileHint(tab?.url, fileAccess);
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-block rounded-md border border-b-2 border-line bg-surface px-1.5 font-sans text-xs leading-[18px] font-medium whitespace-nowrap text-ink">{children}</kbd>;
}

/** An error in words, with one way out. A code the catalog does not know reads as general trouble, never as the raw code. */
function Trouble({ t, code, onRetry }: { t: Translate; code: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex gap-2.5 rounded-xl bg-red-soft px-3.5 py-3 text-ink" data-meng-error={code}>
      <TriangleAlert className="mt-0.5 shrink-0 text-ink" />
      <div className="flex-1">
        <p className="font-medium text-red-press">{t.maybe(`error.${code}`) ?? t('panel.trouble')}</p>
        <p className="text-ink-soft">{t('panel.tryLater')}</p>
        <Button size="sm" variant="secondary" className="mt-2" onClick={onRetry} data-meng-retry>{t('panel.retry')}</Button>
      </div>
    </div>
  );
}

/** A "Bỏ" on a row: the word's first lookup names it, `count` is how many lookups of it the page holds (null while counting), and `progress` is set once it runs. */
interface Erasing { key: LookupId; page: PageRef; mark: MarkView; count: number | null; progress: { done: number; total: number } | null }

/** "Bỏ" asks in place, beside the bin, with the focus on Huỷ (tier 2 of Meng's deletes): it counts the word's lookups on the page first, so the
 *  question can say how many go, and follows the erase until it is done. */
function EraseQuestion({ t, row, erasing, onErase, onEraseRun }: {
  t: Translate; row: Row; erasing: Erasing | null; onErase: (asking: boolean) => void; onEraseRun: () => Promise<unknown>;
}) {
  const word = quoteOf(row.marks[0]?.text ?? '');
  // The question keeps its last words while it fades out, after Huỷ or the end of the erase has cleared `erasing`.
  const [last, setLast] = useState(erasing);
  if (erasing !== null && erasing !== last) setLast(erasing);
  const shown = erasing ?? last;
  const count = shown?.count ?? null;
  const progress = shown?.progress ?? null;
  return (
    <ConfirmPopover side="bottom" align="end" ready={count !== null} onOpenChange={onErase} onConfirm={onEraseRun}
      confirm={count !== null && count > 1 ? t('panel.eraseMany', { count }) : t('erase.action')} cancel={t('erase.cancel')}
      data-meng-erase-dialog={row.key} data-meng-erase-count={count === null ? '' : String(count)}
      trigger={<IconButton label={t('panel.erase')} side="left" variant="destructive-quiet" data-meng-erase={row.key}><Trash /></IconButton>}>
      <p className="text-pretty text-ink-soft">
        <span className="font-semibold text-ink">{t('panel.eraseTitle', { word })}</span>{' '}
        {count === null ? t('panel.eraseCounting') : count > 1 ? t('panel.eraseBodyMany', { count, word }) : t('panel.eraseBody')}
      </p>
      {progress !== null && (
        <div className="grid gap-1.5" data-meng-erase-progress={`${progress.done}/${progress.total}`}>
          <div className="h-1.5 overflow-hidden rounded-full bg-sunk">
            <div className="h-full rounded-full bg-red-deep transition-[width] duration-200" style={{ width: `${progress.total === 0 ? 0 : Math.round((progress.done / progress.total) * 100)}%` }} />
          </div>
          <p className="text-[13px] leading-[18px] text-ink-soft" aria-live="polite">{t('panel.erasing', { done: progress.done, total: progress.total })}</p>
        </div>
      )}
    </ConfirmPopover>
  );
}

/** Every lookup of a word on a page, counted or erased by the background (`WordLookupsRequest`). */
async function wordLookups(request: WordLookupsRequest): Promise<WordLookups> {
  const reply = await chrome.runtime.sendMessage(request) as Reply<WordLookups> | undefined;
  if (reply === undefined) throw { code: 'offline', message: 'the background did not answer' };
  if (!reply.ok) throw reply.error;
  return reply.value;
}

/** In a PDF the rows are grouped under the page they stand on, in order. */
function groupsOf(rows: Row[], pdf: boolean): Array<{ label: number | null; rows: Row[] }> {
  if (!pdf) return [{ label: null, rows }];
  const groups: Array<{ label: number | null; rows: Row[] }> = [];
  for (const row of rows) {
    const label = row.pageIndex === null ? null : row.pageIndex + 1;
    const last = groups.at(-1);
    if (last !== undefined && last.label === label) last.rows.push(row);
    else groups.push({ label, rows: [row] });
  }
  return groups;
}

const SECTION_LABELS: Record<string, MessageKey> = { explanation: 'panel.explanation', translation: 'panel.translation' };
const sectionLabel = (t: Translate, key: string): string | null => (Object.hasOwn(SECTION_LABELS, key) ? t(SECTION_LABELS[key]!) : null);
/** The same icons as the popup's tabs. */
const SECTION_ICONS: Record<string, LucideIcon> = { explanation: Lightbulb, translation: Languages, dictionary: BookOpen };
function iconOf(key: string): ReactNode {
  if (!Object.hasOwn(SECTION_ICONS, key)) return null;
  const Icon = SECTION_ICONS[key]!;
  return <Icon size={14} className="shrink-0" aria-hidden />;
}

function offText(t: Translate, rules: IgnoreRule[]): ReactNode {
  const host = rules.find((rule) => rule.scope === 'host')?.value;
  return host === undefined ? t('panel.offOnPage') : withParts(t('panel.offOnHost'), { host: <b>{host}</b> });
}

/** Puts elements where a message has `{name}`. */
function withParts(text: string, parts: Record<string, ReactNode>): ReactNode {
  return text.split(/(\{\w+\})/).map((piece, index) => {
    const name = /^\{(\w+)\}$/.exec(piece)?.[1];
    return <Fragment key={index}>{name !== undefined && Object.hasOwn(parts, name) ? parts[name] : piece}</Fragment>;
  });
}

/** As on the page under the pointer: wavy red for a saved lookup, dotted bronze for one only on this device. An open row is the place being pointed at. */
const markClass = (mark: MarkView): string => (mark.pending ? 'meng-dotted' : 'meng-wavy');

/** The looked-up word inside its sentence, underlined as on the page. */
function withWord(sentence: string, word: string, line: string): ReactNode {
  const at = sentence.toLowerCase().indexOf(word.toLowerCase());
  if (at === -1) return sentence;
  return <>{sentence.slice(0, at)}<span className={`${line} text-ink`}>{sentence.slice(at, at + word.length)}</span>{sentence.slice(at + word.length)}</>;
}

function hostOf(page: PageRef): string | null {
  return page.kind === 'web' ? hostOfUrl(page.url) : null;
}
function hostOfUrl(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname : null;
  } catch {
    return null;
  }
}

void startPage(() => createRoot(document.getElementById('root')!).render(<IconProvider><Panel /></IconProvider>));
