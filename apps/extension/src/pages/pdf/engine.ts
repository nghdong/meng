import type { PageRef, TextQuoteAnchor } from '@meng/domain';
import { LIMITS } from '@meng/domain';
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import type { Region, Regions } from '../../content/marks.ts';
import type { Surface, TextIndex } from '../../content/surface.ts';
import { bringsText, findQuote, offsetOf, rangeOf, stray, textSurface } from '../../content/surface.ts';
import { openErrorOf } from './open-error.ts';
import { retireable } from './retire.ts';
import { textOfContent } from './text.ts';
import { pdfWorker } from './worker.ts';


/** `pdf_viewer.mjs` reads the pdf.js library from `globalThis.pdfjsLib`, so it loads after this module has set it. */
const viewerLibrary = async () => {
  (globalThis as { pdfjsLib?: unknown }).pdfjsLib = pdfjs;
  return import('pdfjs-dist/web/pdf_viewer.mjs');
};

/** Options pdf.js renders the text layer with. Page text read ahead of rendering uses the same, so both give the same text. */
const TEXT_OPTIONS = { includeMarkedContent: true, disableNormalization: true };
/** The named zoom values of `PDFViewer.currentScaleValue`. A number is a scale, 1 for 100%. */
const PRESETS = new Set(['auto', 'page-fit', 'page-width']);
export type Find = { query: string; previous: boolean; again: boolean };
export type FindResult = { current: number; total: number; state: 'found' | 'not_found' | 'wrapped' | 'pending' };
/** 0 is the main pane, 1 the second pane of the split view. */
export type PaneId = 0 | 1;

export interface EngineListener {
  page(pane: PaneId, number: number): void;
  scale(pane: PaneId, scale: number, value: string): void;
  rotation(pane: PaneId, degrees: number): void;
  find(pane: PaneId, result: FindResult): void;
  /** Pages whose text was read ahead of rendering, out of all pages. */
  reading(done: number, total: number): void;
  /** The text layer of a page is built or changed in a pane: Meng can redraw it. */
  textReady(pageIndex: number): void;
}

export type Password = (wrong: boolean) => Promise<string | null>;
export type PdfRef = Omit<Extract<PageRef, { kind: 'pdf' }>, 'pageIndex'>;
export interface Engine {
  /** Opens a file in every pane, the main pane at `pageNumber`. A file locked with a password asks `password`, again with `wrong` after a wrong one; null gives
   *  up. Fails with a code of `openErrorOf`, never with the English message of pdf.js. */
  open(data: ArrayBuffer, url: string | null, title: string, options?: { pageNumber?: number; password?: Password }): Promise<PDFDocumentProxy | null>;
  document(): PDFDocumentProxy | null;
  ref(): PdfRef | null;
  /** Adds the second pane of the split view, on the same open document, at `pageNumber`. */
  attach(pane: PaneId, container: HTMLDivElement, pageNumber: number): void;
  detach(pane: PaneId): void;
  /** The pane the toolbar, find and the side panel act on. */
  activate(pane: PaneId): void;
  active(): PaneId;
  page(pane: PaneId): number;
  goTo(pageNumber: number): void;
  goToDestination(dest: string | unknown[]): void;
  zoom(step: 1 | -1): void;
  setScale(value: string): void;
  rotate(): void;
  find(find: Find): void;
  closeFind(): void;
  surface: Surface & { index(): TextIndex };
  regions: Regions;
  owns(range: Range): boolean;
  /** The quote of a selection inside one page's text layer, for a highlight. Null for a selection across pages or outside the text. */
  quote(range: Range): { pageIndex: number; start: number; anchor: TextQuoteAnchor } | null;
  /** The ranges of a highlight's quote in each pane where its page is rendered, the active pane first, with that pane's page element. */
  locateQuote(pageIndex: number, anchor: TextQuoteAnchor): { range: Range; page: HTMLElement }[];
  /** The pane and page of a node inside a text layer. */
  placeOf(node: Node): { pane: PaneId; pageIndex: number } | null;
}

interface Pane {
  container: HTMLDivElement; eventBus: EventBus; linkService: PDFLinkService; findController: PDFFindController; viewer: PDFViewer;
  stop: AbortController;
  /** The page to show once the pages of a newly set document exist. */
  start: { page: number };
}

export async function createEngine(main: HTMLDivElement, listener: EngineListener, snapToWord: () => boolean): Promise<Engine> {
  const { EventBus: Bus, PDFFindController: Finder, PDFLinkService: Links, PDFViewer: Viewer, LinkTarget, FindState } = await viewerLibrary();
  const panes: (Pane | null)[] = [null, null];
  let active: PaneId = 0;
  let pdf: PDFDocumentProxy | null = null;
  let task: ReturnType<typeof pdfjs.getDocument> | null = null;
  /** The open document as the panes see it (`retireable`). */
  let shown: ReturnType<typeof retireable<PDFDocumentProxy>> | null = null;
  let ref: PdfRef | null = null;
  let generation = 0;
  let texts: (string | undefined)[] = [];
  let current = 0;
  let version = 0;
  const surfaces = new Map<string, Surface & { index(): TextIndex }>();
  const empty = document.createElement('div');
  const other = (pane: PaneId): PaneId => (pane === 0 ? 1 : 0);

  const layerOf = (pane: PaneId, pageIndex: number): HTMLElement | null => {
    const div = panes[pane]?.viewer.getPageView(pageIndex)?.textLayer?.div;
    return div !== undefined && div.isConnected && div.childElementCount > 0 ? div : null;
  };
  const surfaceOf = (pane: PaneId, pageIndex: number): Surface & { index(): TextIndex } => {
    const key = `${pane}:${pageIndex}`;
    let one = surfaces.get(key);
    if (one === undefined) {
      one = textSurface(() => layerOf(pane, pageIndex) ?? empty, () => ({ ...ref!, pageIndex }), { snapToWord, version: () => version });
      surfaces.set(key, one);
    }
    return one;
  };
  const placeOf = (node: Node): { pane: PaneId; pageIndex: number } | null => {
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
    const page = element?.closest<HTMLElement>('.page[data-page-number]');
    if (page === null || page === undefined || element?.closest('.textLayer') === null) return null;
    const pane = panes.findIndex((one) => one?.container.contains(page));
    return pane === -1 ? null : { pane: pane as PaneId, pageIndex: Number(page.dataset.pageNumber) - 1 };
  };
  const domOf = (pane: PaneId, pageIndex: number): TextIndex | null => {
    if (layerOf(pane, pageIndex) === null) return null;
    const index = surfaceOf(pane, pageIndex).index();
    return index.text === '' ? null : index;
  };
  /** A page rendered in the active pane is searched in its DOM. Another page in the text read ahead, with no range until it renders there.
   *  The same page rendered in the other pane is a mirror: its places are drawn there too. */
  const regionAt = (pageIndex: number): Region => {
    const index = domOf(active, pageIndex);
    const mirror = domOf(other(active), pageIndex);
    const text = index?.text ?? texts[pageIndex] ?? mirror?.text ?? '';
    return { text, index, mirrors: mirror !== null && mirror.text === text ? [mirror] : [] };
  };
  const activePane = (): Pane | null => panes[active] ?? panes[0];

  const findState = (state: number): FindResult['state'] =>
    state === FindState.FOUND ? 'found' : state === FindState.WRAPPED ? 'wrapped' : state === FindState.PENDING ? 'pending' : 'not_found';
  const makePane = (id: PaneId, container: HTMLDivElement): Pane => {
    const stop = new AbortController();
    const eventBus: EventBus = new Bus();
    const linkService: PDFLinkService = new Links({ eventBus, externalLinkTarget: LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer nofollow' });
    const findController: PDFFindController = new Finder({ eventBus, linkService });
    // `abortSignal` (pdf.js 6.5) stops the viewer's listeners and observers when a pane closes; its type declarations leave it out.
    const options = {
      container, eventBus, linkService, findController, abortSignal: stop.signal,
      annotationMode: pdfjs.AnnotationMode.ENABLE,
      annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
      // The browser draws the selection in the text layer, so it takes the viewer's ink tint instead of pdf.js's accent-colored boxes.
      enableSelectionRendering: false,
    };
    const viewer: PDFViewer = new Viewer(options);
    linkService.setViewer(viewer);
    const start = { page: 1 };
    eventBus.on('pagesinit', () => {
      viewer.currentScaleValue = 'auto';
      for (let index = 0; index < viewer.pagesCount; index++) viewer.getPageView(index)?.div.setAttribute('data-meng-pdf-page', String(index));
      if (start.page > 1) viewer.currentPageNumber = start.page;
    });
    eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => listener.page(id, pageNumber));
    eventBus.on('scalechanging', ({ scale, presetValue }: { scale: number; presetValue?: string }) => listener.scale(id, scale, presetValue ?? String(scale)));
    eventBus.on('rotationchanging', ({ pagesRotation }: { pagesRotation: number }) => listener.rotation(id, pagesRotation));
    eventBus.on('textlayerrendered', ({ pageNumber }: { pageNumber: number }) => {
      version++;
      viewer.getPageView(pageNumber - 1)?.div.setAttribute('data-meng-ready', '');
      listener.textReady(pageNumber - 1);
    });
    let lastFind: FindResult = { current: 0, total: 0, state: 'pending' };
    eventBus.on('updatefindmatchescount', ({ matchesCount }: { matchesCount: { current: number; total: number } }) => {
      lastFind = { ...lastFind, ...matchesCount };
      listener.find(id, lastFind);
    });
    eventBus.on('updatefindcontrolstate', ({ state, matchesCount }: { state: number; matchesCount: { current: number; total: number } }) => {
      lastFind = { ...matchesCount, state: findState(state) };
      listener.find(id, lastFind);
    });
    const watch = new MutationObserver((records) => {
      if (!records.some((record) => placeOf(record.target) !== null && bringsText(record))) return;
      version++;
      const pages = new Set(records.map((record) => placeOf(record.target)?.pageIndex).filter((one) => one !== undefined));
      for (const pageIndex of pages) listener.textReady(pageIndex);
    });
    watch.observe(container, { childList: true, subtree: true, characterData: true });
    // PDFViewer keeps its scale when its box changes size, so a named zoom (fit to width, and so on) is applied again. Not inside the observer's callback: a
    // new scale resizes the pages and the scroll bar with them, and a size changed in the callback raises "ResizeObserver loop completed with undelivered
    // notifications". So once a frame, and only when the width or height did change.
    let size = '';
    let frame = 0;
    const resized = new ResizeObserver(([entry]) => {
      const box = entry?.contentRect;
      const next = box === undefined ? '' : `${Math.round(box.width)}x${Math.round(box.height)}`;
      if (next === size) return;
      size = next;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const value = viewer.currentScaleValue;
        if (pdf !== null && PRESETS.has(value)) viewer.currentScaleValue = value;
      });
    });
    resized.observe(container);
    stop.signal.addEventListener('abort', () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      watch.disconnect();
    }, { once: true });
    return { container, eventBus, linkService, findController, viewer, stop, start };
  };
  const show = (pane: Pane, doc: PDFDocumentProxy, pageNumber = 1): void => {
    pane.start.page = pageNumber;
    pane.viewer.setDocument(doc);
    pane.linkService.setDocument(doc, null);
    pane.findController.setDocument(doc);
  };
  panes[0] = makePane(0, main);

  /** Reads the text of every page in order, so a lookup on a page that has not rendered is found and counted. A damaged page counts as one
   *  with no text, so the reading still ends. */
  const readAll = async (doc: PDFDocumentProxy, mine: number): Promise<void> => {
    for (let number = 1; number <= doc.numPages; number++) {
      if (mine !== generation) return;
      const content = await doc.getPage(number).then((page) => page.getTextContent(TEXT_OPTIONS), () => null).catch(() => null);
      if (mine !== generation) return;
      texts[number - 1] = content === null ? '' : textOfContent(content.items);
      listener.reading(number, doc.numPages);
    }
  };

  return {
    async open(data, url, title, { pageNumber = 1, password } = {}) {
      const mine = ++generation;
      // Warnings about a damaged file go to the console, where Chrome lists them on the extension's Errors page. The viewer says what matters itself.
      const loading = pdfjs.getDocument({ data, worker: pdfWorker(), verbosity: pdfjs.VerbosityLevel.ERRORS });
      let cancelled = false;
      loading.onPassword = (update: (typed: string) => void, reason: number) => {
        void (password?.(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD) ?? Promise.resolve(null)).then((typed) => {
          if (typed !== null) return update(typed);
          cancelled = true;
          void loading.destroy();
        });
      };
      const doc = await loading.promise.catch((thrown: unknown) => {
        throw openErrorOf(thrown, cancelled);
      });
      // A file whose header and pages list read well can still lack a readable first page; pdf.js's viewer would then show a blank page for good.
      await doc.getPage(1).catch(() => {
        void loading.destroy();
        throw { code: 'viewer_pdf_invalid' };
      });
      if (mine !== generation) {
        void loading.destroy();
        return null;
      }
      const old = task;
      task = loading;
      shown?.retire();
      shown = retireable(doc);
      pdf = doc;
      texts = Array.from({ length: doc.numPages });
      surfaces.clear();
      current = 0;
      ref = { kind: 'pdf', fingerprint: doc.fingerprints[0] ?? '', url, title };
      for (const pane of panes) if (pane !== null) show(pane, shown.doc, pane === panes[0] ? pageNumber : 1);
      void old?.destroy();
      listener.reading(0, doc.numPages);
      void readAll(doc, mine).catch(() => {});
      return doc;
    },
    document: () => pdf,
    ref: () => ref,
    attach(id, container, pageNumber) {
      if (panes[id] !== null) return;
      const pane = makePane(id, container);
      panes[id] = pane;
      if (shown !== null) show(pane, shown.doc, pageNumber);
    },
    detach(id) {
      const pane = panes[id];
      if (id === 0 || pane === null) return;
      pane.stop.abort();
      panes[id] = null;
      for (const key of [...surfaces.keys()]) if (key.startsWith(`${id}:`)) surfaces.delete(key);
      if (active === id) active = 0;
      version++;
    },
    activate(id) {
      if (panes[id] === null || active === id) return;
      activePane()?.eventBus.dispatch('findbarclose', { source: null });
      active = id;
      version++;
    },
    active: () => active,
    page: (id) => panes[id]?.viewer.currentPageNumber ?? 1,
    goTo(pageNumber) {
      const pane = activePane();
      if (pdf === null || pane === null) return;
      const number = Math.min(Math.max(1, pageNumber), pdf.numPages);
      // Before its pages exist, the viewer ignores a page number, so it waits for 'pagesinit'.
      if (pane.viewer.pagesCount === 0) pane.start.page = number;
      else pane.viewer.currentPageNumber = number;
    },
    goToDestination(dest) { void activePane()?.linkService.goToDestination(dest as never); },
    zoom(step) {
      const viewer = activePane()?.viewer;
      if (step === 1) viewer?.increaseScale();
      else viewer?.decreaseScale();
    },
    setScale(value) {
      const viewer = activePane()?.viewer;
      if (viewer !== undefined) viewer.currentScaleValue = value;
    },
    rotate() {
      const viewer = activePane()?.viewer;
      if (viewer !== undefined) viewer.pagesRotation = (viewer.pagesRotation + 90) % 360;
    },
    find({ query, previous, again }) {
      activePane()?.eventBus.dispatch('find', { source: null, type: again ? 'again' : '', query, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: previous, matchDiacritics: false });
    },
    closeFind() { activePane()?.eventBus.dispatch('findbarclose', { source: null }); },
    surface: {
      pageRef: () => (ref === null ? { kind: 'web', url: location.href, title: document.title } : { ...ref, pageIndex: current }),
      captureSelection(range) {
        const at = placeOf(range.commonAncestorContainer);
        if (at === null || ref === null) return null;
        current = at.pageIndex;
        return surfaceOf(at.pane, at.pageIndex).captureSelection(range);
      },
      locate(spot, pageIndex) {
        const region = regionAt(pageIndex ?? 0);
        const at = findQuote(region.text, spot);
        return at === null || region.index === null ? null : rangeOf(region.index, at[0], at[1]);
      },
      index: () => domOf(active, current) ?? { root: empty, text: '', nodes: [], starts: [] },
    },
    regions: {
      all: () => texts.map((_, pageIndex) => regionAt(pageIndex)),
      regionOf: (pageIndex) => pageIndex ?? 0,
      reveal: (region) => { activePane()?.viewer.scrollPageIntoView({ pageNumber: region + 1 }); },
    },
    owns: (range) => ref !== null && placeOf(range.commonAncestorContainer) !== null,
    quote(range) {
      const at = placeOf(range.startContainer);
      const end = placeOf(range.endContainer);
      if (at === null || ref === null || end === null || end.pane !== at.pane || end.pageIndex !== at.pageIndex) return null;
      const index = domOf(at.pane, at.pageIndex);
      if (index === null) return null;
      let from = offsetOf(index, range.startContainer, range.startOffset);
      let to = offsetOf(index, range.endContainer, range.endOffset);
      if (from === null || to === null) return null;
      while (from < to && /\s/.test(index.text[from]!)) from++;
      while (to > from && /\s/.test(index.text[to - 1]!)) to--;
      if (to <= from || stray(index.text, from, to)) return null;
      return {
        pageIndex: at.pageIndex, start: from,
        anchor: { exact: index.text.slice(from, to), prefix: index.text.slice(Math.max(0, from - LIMITS.anchorContext), from), suffix: index.text.slice(to, to + LIMITS.anchorContext) },
      };
    },
    locateQuote(pageIndex, anchor) {
      return [active, other(active)].flatMap((pane) => {
        const index = domOf(pane, pageIndex);
        const page = panes[pane]?.viewer.getPageView(pageIndex)?.div;
        const at = index === null ? null : findQuote(index.text, { anchor, sentence: '', forms: [] });
        const range = at === null || index === null ? null : rangeOf(index, at[0], at[1]);
        return range === null || page === undefined ? [] : [{ range, page }];
      });
    },
    placeOf,
  };
}
