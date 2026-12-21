import type { Capture, PageRef, TextQuoteAnchor } from '@meng/domain';
import { LIMITS } from '@meng/domain';
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import type { Region, Regions } from '../../content/marks.ts';
import type { Surface, TextIndex } from '../../content/surface.ts';
import { bringsText, clip, findQuote, offsetOf, rangeOf, sentenceAround, snap, squash, stray, textSurface } from '../../content/surface.ts';
import type { PageSpan } from './across.ts';
import { footEnd, headStart, joinPages, spanFits } from './across.ts';
import type { Box, ImageOps, Pictures } from './images.ts';
import { imageBoxes, isFigure, textless } from './images.ts';
import type { PageScan, ShareBox } from './scan-text.ts';
import { withScan } from './scan-text.ts';
import { vocabularyOf } from './guess.ts';
import { layScan } from './scan-layer.ts';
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
/** pdf.js's bounds for a scale, 10% to 1000%. */
const SCALE = { min: 0.1, max: 10 };
/** The room pdf.js keeps beside a page fitted to the width of its pane (`SCROLLBAR_PADDING`), with the page's border. */
const FIT_PADDING = 42;
const IMAGE_OPS: ImageOps = {
  save: pdfjs.OPS.save, restore: pdfjs.OPS.restore, transform: pdfjs.OPS.transform,
  formBegin: pdfjs.OPS.paintFormXObjectBegin, formEnd: pdfjs.OPS.paintFormXObjectEnd,
  single: [pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageMaskXObject, pdfjs.OPS.paintSolidColorImageMask],
  many: [pdfjs.OPS.paintImageMaskXObjectGroup, pdfjs.OPS.paintInlineImageXObjectGroup, pdfjs.OPS.paintImageXObjectRepeat, pdfjs.OPS.paintImageMaskXObjectRepeat],
};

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
export type Quote = { pageIndex: number; start: number; anchor: TextQuoteAnchor; next?: { start: number; anchor: TextQuoteAnchor } };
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
  /** Multiplies the scale by `factor`, within pdf.js's bounds: a pinch on a trackpad, or Ctrl and the mouse wheel. The point `at`, in the window, stays
   *  where it is on the page, as far as the pane can scroll, as the pointer under a pinch or a wheel. pdf.js keeps a scale to 1%: the answer is the part of `factor` still to apply, which a move of
   *  the fingers too small for 1% leaves whole, for the caller to carry to the next one; 1 once it is applied, or at a bound. */
  zoomBy(factor: number, at?: { x: number; y: number }): number;
  setScale(value: string): void;
  rotate(): void;
  find(find: Find): void;
  closeFind(): void;
  surface: Surface & { index(): TextIndex };
  regions: Regions;
  owns(range: Range): boolean;
  /** The quote of a selection in the text layer, for a highlight: on one page, or on two pages that follow each other, the part on the second in `next`.
   *  Null for a selection over more pages, over both panes, or outside the text. */
  quote(range: Range): Quote | null;
  /** The pages a selection runs over in its pane; null when it is not in the text layer of one pane. */
  spanOf(range: Range): PageSpan | null;
  /** The ranges of a highlight's quote in each pane where its page is rendered, the active pane first, with that pane's page element. */
  locateQuote(pageIndex: number, anchor: TextQuoteAnchor): { range: Range; page: HTMLElement }[];
  /** The pane and page of a node inside a text layer. */
  placeOf(node: Node): { pane: PaneId; pageIndex: number } | null;
  /** The page element and the page under a point, in either pane, text layer or not. */
  pageAt(x: number, y: number): { element: HTMLElement; pageIndex: number } | null;
  /** The pictures the page paints, read once from its operator list. Null for a page that cannot be read. */
  picturesOn(pageIndex: number): Promise<Pictures | null>;
  /** Whether a page's text, read ahead, holds nothing to look up (`textless`); null before it is read. */
  pageTextless(pageIndex: number): boolean | null;
  /** Whether no page of the file has text to look up (a scanned book); null while the text of the pages is still read. */
  allTextless(): boolean | null;
  /** What Meng reads in a page's pictures: the whole page for a page that is a picture, the box of each figure for a page with text, as shares of the page
   *  unturned; no crop for a page of text only. Null for a page that cannot be read. */
  scanTargets(pageIndex: number): Promise<{ page: PDFPageProxy; crops: ShareBox[] } | null>;
  /** Draws the words read in a page's pictures into its text layer, wherever it is drawn, and adds them to its text (`withScan`). */
  setScan(pageIndex: number, scan: PageScan): void;
  /** The words of the file read clearly, with how often each comes: its own text and the words of its scans Meng was sure of (`vocabularyOf`). */
  vocabulary(): ReadonlyMap<string, number>;
}

interface Pane {
  container: HTMLDivElement; eventBus: EventBus; linkService: PDFLinkService; findController: PDFFindController; viewer: PDFViewer;
  stop: AbortController;
  /** The page to show once the pages of a newly set document exist. */
  start: { page: number };
  /** Sets the zoom to 'auto', fitted to the widest page (`fit`). */
  fitAuto(): void;
  /** Whether the pane is at 'auto': pdf.js's own, or shrunk so the widest page fits. */
  fit: { auto: boolean };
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
  /** The text of each page as the PDF holds it, before the words read in its pictures join it (`scans`). */
  let ownTexts: (string | undefined)[] = [];
  let scans = new Map<number, PageScan>();
  let pictures = new Map<number, Promise<{ page: PDFPageProxy; boxes: Box[] } | null>>();
  let current = 0;
  let version = 0;
  let vocabulary: { read: string; words: Map<string, number> } | null = null;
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
    // pdf.js computes 'auto' from the current page alone, so a wider page further on (a landscape page in a portrait file, or one turned 90°) was cut
    // on the right. The pane then shrinks to the widest page and still says 'auto'.
    const fit = { auto: true };
    const fitAuto = (): void => {
      fit.auto = true;
      viewer.currentScaleValue = 'auto';
      const room = container.clientWidth - FIT_PADDING;
      let widest = 0;
      for (let index = 0; index < viewer.pagesCount; index++) widest = Math.max(widest, viewer.getPageView(index)?.viewport.width ?? 0);
      if (room > 0 && widest > room) viewer.currentScale = Math.max(SCALE.min, (viewer.currentScale * room) / widest);
    };
    eventBus.on('pagesinit', () => {
      fitAuto();
      for (let index = 0; index < viewer.pagesCount; index++) viewer.getPageView(index)?.div.setAttribute('data-meng-pdf-page', String(index));
      if (start.page > 1) viewer.currentPageNumber = start.page;
    });
    eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => listener.page(id, pageNumber));
    eventBus.on('pagesloaded', () => { if (fit.auto) fitAuto(); });
    eventBus.on('scalechanging', ({ scale, presetValue }: { scale: number; presetValue?: string }) => listener.scale(id, scale, fit.auto ? 'auto' : presetValue ?? String(scale)));
    eventBus.on('rotationchanging', ({ pagesRotation }: { pagesRotation: number }) => {
      if (fit.auto) fitAuto();
      listener.rotation(id, pagesRotation);
    });
    eventBus.on('textlayerrendered', ({ pageNumber }: { pageNumber: number }) => {
      const scan = scans.get(pageNumber - 1);
      if (scan !== undefined) drawScan(viewer.getPageView(pageNumber - 1), scan);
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
        if (pdf !== null && fit.auto) fitAuto();
        else if (pdf !== null && PRESETS.has(value)) viewer.currentScaleValue = value;
      });
    });
    resized.observe(container);
    stop.signal.addEventListener('abort', () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      watch.disconnect();
    }, { once: true });
    return { container, eventBus, linkService, findController, viewer, stop, start, fitAuto, fit };
  };
  const show = (pane: Pane, doc: PDFDocumentProxy, pageNumber = 1): void => {
    pane.start.page = pageNumber;
    pane.viewer.setDocument(doc);
    pane.linkService.setDocument(doc, null);
    pane.findController.setDocument(doc);
  };
  panes[0] = makePane(0, main);

  /** Draws a page's scan into the text layer of one of its views, at the page's size at scale 1, unturned. */
  const drawScan = (view: ReturnType<PDFViewer['getPageView']> | undefined, scan: PageScan): void => {
    const layer = view?.textLayer?.div;
    const page = (view as { pdfPage?: PDFPageProxy } | undefined)?.pdfPage;
    if (layer === undefined || page === undefined) return;
    const unturned = page.getViewport({ scale: 1, rotation: 0 });
    layScan(layer, scan, { width: unturned.width, height: unturned.height });
  };
  /** The page and the boxes of its pictures, read once from its operator list. */
  const picturesRead = (doc: PDFDocumentProxy, pageIndex: number): Promise<{ page: PDFPageProxy; boxes: Box[] } | null> => {
    let read = pictures.get(pageIndex);
    if (read === undefined) {
      read = doc.getPage(pageIndex + 1).then(async (page) => {
        const list = await page.getOperatorList();
        return { page, boxes: imageBoxes(list.fnArray, list.argsArray, IMAGE_OPS, page.view as Box) };
      }).catch(() => null);
      pictures.set(pageIndex, read);
    }
    return read;
  };

  /** The pages a selection runs over in one pane. */
  const spanOf = (range: Range): PageSpan | null => {
    const at = placeOf(range.startContainer);
    const end = placeOf(range.endContainer);
    return at === null || end === null || end.pane !== at.pane ? null : { pane: at.pane, from: at.pageIndex, to: end.pageIndex };
  };
  /** The part of a selection on one page, trimmed of spaces: from its start (`head`) or from the top of the page, to its end (`tail`) or the end of the page.
   *  Null when that part holds nothing to keep (`stray`). */
  const pieceOf = (pane: PaneId, pageIndex: number, range: Range, head: boolean, tail: boolean): Quote | null => {
    const index = domOf(pane, pageIndex);
    if (index === null) return null;
    let from: number | null = head ? offsetOf(index, range.startContainer, range.startOffset) : 0;
    let to: number | null = tail ? offsetOf(index, range.endContainer, range.endOffset) : index.text.length;
    if (from === null || to === null) return null;
    while (from < to && /\s/.test(index.text[from]!)) from++;
    while (to > from && /\s/.test(index.text[to - 1]!)) to--;
    if (to <= from || stray(index.text, from, to)) return null;
    return {
      pageIndex, start: from,
      anchor: { exact: index.text.slice(from, to), prefix: index.text.slice(Math.max(0, from - LIMITS.anchorContext), from), suffix: index.text.slice(to, to + LIMITS.anchorContext) },
    };
  };
  /** A lookup of a selection over the break between two pages. It is saved on the first page, its place there the part on that page, and the lookup reads
   *  both parts as one text (`joinPages`): a word cut by a hyphen at the break, a sentence over it. */
  /** The piece on the first page of a selection over a page break, without the page numbers below it (`footEnd`): what is underlined, and what the card
   *  opens by. */
  const footPiece = (range: Range): { span: PageSpan; foot: TextIndex; head: TextIndex; upper: Range; from: number } | null => {
    const span = spanOf(range);
    if (span === null || span.to !== span.from + 1) return null;
    const foot = domOf(span.pane as PaneId, span.from);
    const head = domOf(span.pane as PaneId, span.to);
    const last = foot?.nodes[foot.nodes.length - 1];
    if (foot === null || head === null || last === undefined || head.nodes.length === 0) return null;
    const from = offsetOf(foot, range.startContainer, range.startOffset) ?? 0;
    const footAt = footEnd(foot.text);
    let upper = footAt > from ? rangeOf(foot, from, footAt) : null;
    if (upper === null) {
      upper = range.cloneRange();
      upper.setEnd(last, last.data.length);
    }
    return { span, foot, head, upper, from };
  };
  const captureAcross = (range: Range): Capture | null => {
    const piece = footPiece(range);
    if (piece === null) return null;
    const { span, foot, head, upper, from } = piece;
    const pane = span.pane as PaneId;
    const firstNode = head.nodes[0]!;
    const lower = range.cloneRange();
    lower.setStart(firstNode, 0);
    const above = surfaceOf(pane, span.from).captureSelection(upper);
    const end = offsetOf(head, range.endContainer, range.endOffset) ?? 0;
    const [, to] = snapToWord() ? snap(head.text, 0, end) : [0, end];
    const headAt = headStart(head.text);
    const below = head.text.slice(headAt < to ? headAt : 0, to).trim();
    if (above === null || below === '' || !/[\p{L}\p{N}]/u.test(below)) {
      current = above === null ? span.to : span.from;
      return above ?? surfaceOf(pane, span.to).captureSelection(lower);
    }
    const text = joinPages(above.text, below);
    if (text.length > LIMITS.text) return null;
    current = span.from;
    const joined = joinPages(foot.text, head.text);
    const start = joined.indexOf(text, Math.max(0, from - 2));
    const at = start === -1 ? from : start;
    return {
      ...above, text,
      context: {
        ...above.context,
        sentence: clip(sentenceAround(joined, at, at + text.length), LIMITS.sentence),
        paragraph: clip(squash(joined.slice(Math.max(0, at - LIMITS.paragraph / 2), at + text.length + LIMITS.paragraph / 2)), LIMITS.paragraph),
        after: clip(squash(head.text.slice(to, to + LIMITS.neighbor)), LIMITS.neighbor),
      },
    };
  };

  /** Reads the text of every page in order, so a lookup on a page that has not rendered is found and counted. A damaged page counts as one
   *  with no text, so the reading still ends. */
  const readAll = async (doc: PDFDocumentProxy, mine: number): Promise<void> => {
    for (let number = 1; number <= doc.numPages; number++) {
      if (mine !== generation) return;
      const content = await doc.getPage(number).then((page) => page.getTextContent(TEXT_OPTIONS), () => null).catch(() => null);
      if (mine !== generation) return;
      ownTexts[number - 1] = content === null ? '' : textOfContent(content.items);
      texts[number - 1] = withScan(ownTexts[number - 1]!, scans.get(number - 1) ?? null);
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
      ownTexts = Array.from({ length: doc.numPages });
      scans = new Map();
      pictures = new Map();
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
      const pane = activePane();
      if (pane === null) return;
      pane.fit.auto = false;
      if (step === 1) pane.viewer.increaseScale();
      else pane.viewer.decreaseScale();
    },
    zoomBy(factor, at) {
      const pane = activePane();
      if (pane === null || pdf === null || !Number.isFinite(factor) || factor <= 0) return 1;
      const from = pane.viewer.currentScale;
      const wanted = Math.min(SCALE.max, Math.max(SCALE.min, from * factor));
      const to = Math.round(wanted * 100) / 100;
      if (to === from) return wanted === from ? 1 : factor;
      pane.fit.auto = false;
      // The point of the page under the pointer, as a part of the page's box, is where the pointer finds it again once the page has its new size. pdf.js's
      // own `origin` cannot hold it while a page narrower than the pane is centred in it, nor once the side panel moved the pane (it measures it once).
      const page = at === undefined ? undefined : document.elementsFromPoint(at.x, at.y)
        .find((element): element is HTMLElement => element instanceof HTMLElement && element.matches('.page[data-page-number]') && pane.container.contains(element));
      const box = page?.getBoundingClientRect();
      pane.viewer.currentScale = to;
      if (at === undefined || page === undefined || box === undefined || box.width === 0 || box.height === 0) return 1;
      const now = page.getBoundingClientRect();
      pane.container.scrollBy(now.left + ((at.x - box.left) / box.width) * now.width - at.x, now.top + ((at.y - box.top) / box.height) * now.height - at.y);
      return 1;
    },
    setScale(value) {
      const pane = activePane();
      if (pane === null) return;
      if (value === 'auto') return pane.fitAuto();
      pane.fit.auto = false;
      pane.viewer.currentScaleValue = value;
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
        if (ref === null) return null;
        const at = placeOf(range.commonAncestorContainer);
        if (at === null) return captureAcross(range);
        current = at.pageIndex;
        return surfaceOf(at.pane, at.pageIndex).captureSelection(range);
      },
      anchorOf: (range) => (placeOf(range.commonAncestorContainer) === null ? footPiece(range)?.upper ?? null : null),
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
    owns: (range) => {
      if (ref === null) return false;
      if (placeOf(range.commonAncestorContainer) !== null) return true;
      const span = spanOf(range);
      return span !== null && span.to === span.from + 1;
    },
    quote(range) {
      const span = spanOf(range);
      if (span === null || ref === null || !spanFits(span)) return null;
      const pane = span.pane as PaneId;
      const first = pieceOf(pane, span.from, range, true, span.to === span.from);
      if (span.to === span.from) return first;
      const second = pieceOf(pane, span.to, range, false, true);
      if (first === null || second === null) return first ?? second;
      return { ...first, next: { start: second.start, anchor: second.anchor } };
    },
    spanOf,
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
    pageAt(x, y) {
      const element = document.elementFromPoint(x, y)?.closest<HTMLElement>('.page[data-page-number]') ?? null;
      if (element === null || !panes.some((one) => one?.container.contains(element))) return null;
      return { element, pageIndex: Number(element.dataset.pageNumber) - 1 };
    },
    async picturesOn(pageIndex) {
      const doc = pdf;
      if (doc === null || pageIndex < 0 || pageIndex >= doc.numPages) return null;
      const found = await picturesRead(doc, pageIndex);
      if (found === null || doc !== pdf) return null;
      const rotation = (found.page.rotate + (activePane()?.viewer.pagesRotation ?? 0)) % 360;
      const viewport = found.page.getViewport({ scale: 1, rotation });
      const boxes = found.boxes.map((box): Box => {
        const [x1, y1] = viewport.convertToViewportPoint(box[0], box[1]) as [number, number];
        const [x2, y2] = viewport.convertToViewportPoint(box[2], box[3]) as [number, number];
        return [Math.min(x1, x2) / viewport.width, Math.min(y1, y2) / viewport.height, Math.max(x1, x2) / viewport.width, Math.max(y1, y2) / viewport.height];
      });
      const text = ownTexts[pageIndex];
      return { boxes, textless: text === undefined ? null : textless(text) };
    },
    async scanTargets(pageIndex) {
      const doc = pdf;
      if (doc === null || pageIndex < 0 || pageIndex >= doc.numPages) return null;
      const found = await picturesRead(doc, pageIndex);
      if (found === null || doc !== pdf) return null;
      const own = ownTexts[pageIndex] ?? await found.page.getTextContent(TEXT_OPTIONS).then((content) => textOfContent(content.items), () => '');
      if (found.boxes.length === 0) return { page: found.page, crops: [] };
      if (textless(own)) return { page: found.page, crops: [[0, 0, 1, 1]] };
      const unturned = found.page.getViewport({ scale: 1, rotation: 0 });
      const crops = found.boxes.flatMap((box): ShareBox[] => {
        const [x1, y1] = unturned.convertToViewportPoint(box[0], box[1]) as [number, number];
        const [x2, y2] = unturned.convertToViewportPoint(box[2], box[3]) as [number, number];
        const share: Box = [Math.min(x1, x2) / unturned.width, Math.min(y1, y2) / unturned.height, Math.max(x1, x2) / unturned.width, Math.max(y1, y2) / unturned.height];
        return isFigure(share) ? [[share[0], share[1], share[2] - share[0], share[3] - share[1]]] : [];
      });
      return { page: found.page, crops };
    },
    setScan(pageIndex, scan) {
      if (pdf === null || pageIndex < 0 || pageIndex >= pdf.numPages) return;
      scans.set(pageIndex, scan);
      if (ownTexts[pageIndex] !== undefined) texts[pageIndex] = withScan(ownTexts[pageIndex]!, scan);
      for (const pane of panes) {
        const view = pane?.viewer.getPageView(pageIndex);
        if (view?.textLayer?.div.isConnected === true) drawScan(view, scan);
      }
      version++;
      listener.textReady(pageIndex);
    },
    vocabulary() {
      // Read again once more pages are read, not on every drawing of a text layer.
      const read = `${ownTexts.filter((text) => text !== undefined).length}:${scans.size}`;
      if (vocabulary?.read !== read) {
        const sure = [...scans.values()].map((scan) => scan.lines.map((line) => line.filter((word) => !word.unsure).map((word) => word.text).join(' ')).join('\n'));
        vocabulary = { read, words: vocabularyOf([...ownTexts.filter((text) => text !== undefined), ...sure]) };
      }
      return vocabulary.words;
    },
    pageTextless: (pageIndex) => (ownTexts[pageIndex] === undefined ? null : textless(ownTexts[pageIndex]!)),
    allTextless: () => (ownTexts.length === 0 || ownTexts.some((text) => text === undefined) ? null : ownTexts.every((text) => textless(text!))),
  };
}
