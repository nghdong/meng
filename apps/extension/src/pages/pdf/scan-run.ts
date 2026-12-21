import type { PageScan, ScanIndex, ShareBox } from './scan-text.ts';

/** The order Meng PDF reads the pictures of a file in: the page in view and the next first (`want`), then, once the reader asks for the whole file
 *  ("Đọc cả file"), every page not read yet, from the first. One page at a time; a page read once is kept on this device and never read again. */

export interface ScanTargets<P> { page: P; crops: ShareBox[] }
export interface ScanRunDeps<P> {
  pages: number;
  /** What to read on a page: the whole page for a scan, the boxes of its pictures for a page with text, nothing (no crop) for a page of text only. */
  targets(pageIndex: number): Promise<ScanTargets<P> | null>;
  read(page: P, crops: ShareBox[]): Promise<PageScan>;
  /** A page's scan is ready: Meng draws its words on the page. */
  apply(pageIndex: number, scan: PageScan): void;
  load(pages: readonly number[]): Promise<Map<number, PageScan>>;
  save(pageIndex: number, scan: PageScan): Promise<void>;
  index: { read(): Promise<ScanIndex>; write(index: ScanIndex): Promise<void> };
  onState(state: ScanState): void;
}
/** `reading`: the page read now and where (its crops). `last`: the page read last, and whether it held any word. `whole`: the reader asked for the whole
 *  file, with how many pages are done. `stopped`: the reader stopped it ("Thôi"). `finished`: every page is read. `kept`: pages whose words this device
 *  keeps. `seen`: some page of the file has pictures to read. `unreadable`: pages read where no word came out. */
export interface ScanState {
  reading: { pageIndex: number; crops: ShareBox[] } | null;
  last: { pageIndex: number; found: boolean } | null;
  whole: { done: number; total: number } | null;
  stopped: boolean;
  finished: boolean;
  kept: number;
  seen: boolean;
  unreadable: number[];
}
/** Where a page stands: not looked at yet, being read, read with words, read with none, or a page with no picture to read. */
export type PageState = 'unread' | 'reading' | 'read' | 'empty' | 'none';

export interface ScanRun {
  /** The pages the reader looks at now, the first most wanted. */
  want(pages: readonly number[]): void;
  page(pageIndex: number): PageState;
  /** Reads, or stops reading, every page of the file. */
  whole(on: boolean): void;
  /** The reader erased what this device kept of the file: nothing more is read until the file opens again, and what is on the pages stays till then. */
  forget(): void;
  /** The file closed: nothing more is read. */
  close(): void;
  state(): ScanState;
}

export async function startScanRun<P>(deps: ScanRunDeps<P>): Promise<ScanRun> {
  const index = await deps.index.read();
  const checked = new Set(index.pages.filter((page) => page < deps.pages));
  const kept = await deps.load([...checked]);
  for (const [pageIndex, scan] of kept) deps.apply(pageIndex, scan);
  // A page listed as read whose words are gone (erased, or from an older viewer) is read again.
  for (const page of [...checked]) if (!kept.has(page)) checked.delete(page);
  let wanted: number[] = [];
  const nothing = new Set<number>();
  let wholeOn = index.whole && checked.size < deps.pages;
  let closed = false;
  let running = false;
  const state: ScanState = { reading: null, last: null, whole: null, stopped: false, finished: false, kept: kept.size, seen: kept.size > 0, unreadable: [] };
  const unreadable = new Set<number>([...kept].filter(([, scan]) => scan.lines.length === 0).map(([page]) => page));
  const tell = (): void => {
    state.whole = wholeOn || state.finished ? { done: checked.size, total: deps.pages } : null;
    state.unreadable = [...unreadable].sort((a, b) => a - b);
    deps.onState({ ...state });
  };
  const remember = (): Promise<void> => deps.index.write({ pages: [...checked].sort((a, b) => a - b), whole: wholeOn });
  const next = (): number | null => {
    for (const page of wanted) if (!checked.has(page)) return page;
    if (!wholeOn) return null;
    for (let page = 0; page < deps.pages; page++) if (!checked.has(page)) return page;
    return null;
  };
  const loop = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      for (let pageIndex = next(); pageIndex !== null && !closed; pageIndex = next()) {
        const found = await deps.targets(pageIndex).catch(() => null);
        if (closed) return;
        if (found === null || found.crops.length === 0) {
          checked.add(pageIndex);
          nothing.add(pageIndex);
          if (wholeOn) tell();
          continue;
        }
        state.reading = { pageIndex, crops: found.crops };
        state.seen = true;
        tell();
        const scan = await deps.read(found.page, found.crops).catch(() => null);
        if (closed) return;
        state.reading = null;
        // A failure of the reader (it was stopped, or ran out of memory) leaves the page unread, to be read again next time it is wanted.
        if (scan === null) {
          wanted = wanted.filter((page) => page !== pageIndex);
          tell();
          continue;
        }
        checked.add(pageIndex);
        if (scan.lines.length === 0) unreadable.add(pageIndex);
        deps.apply(pageIndex, scan);
        state.kept++;
        state.last = { pageIndex, found: scan.lines.length > 0 };
        // Erased meanwhile ("Xoá", or sign-out): nothing more is written, or the words and the index would come back.
        if (closed) return;
        await deps.save(pageIndex, scan).catch(() => {});
        if (closed) return;
        await remember().catch(() => {});
        tell();
      }
      if (wholeOn && !closed && checked.size >= deps.pages) {
        wholeOn = false;
        state.finished = true;
        await remember().catch(() => {});
        tell();
      }
    } finally {
      running = false;
    }
  };
  if (wholeOn) void loop();
  tell();
  return {
    want(pages) {
      wanted = pages.filter((page) => page >= 0 && page < deps.pages);
      void loop();
    },
    whole(on) {
      wholeOn = on && checked.size < deps.pages;
      state.stopped = !on;
      state.finished = false;
      if (!closed) void remember().catch(() => {});
      tell();
      if (on) void loop();
    },
    forget() {
      closed = true;
      wholeOn = false;
      state.reading = null;
      state.kept = 0;
      state.finished = false;
      state.last = null;
      unreadable.clear();
      tell();
    },
    close() { closed = true; },
    page(pageIndex) {
      if (state.reading?.pageIndex === pageIndex) return 'reading';
      if (!checked.has(pageIndex)) return 'unread';
      if (nothing.has(pageIndex)) return 'none';
      return unreadable.has(pageIndex) ? 'empty' : 'read';
    },
    state: () => ({ ...state }),
  };
}
