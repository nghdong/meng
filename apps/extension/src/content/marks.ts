import type { MarkView, PageMarks } from '@meng/client';
import type { LemmaKey, LookupId } from '@meng/domain';
import type { PageStyle } from '@meng/ui/themes';
import type { PageState } from '../protocol.ts';
import { adopt, ended, onEnd } from './life.ts';
import type { TextIndex } from './surface.ts';
import { caretAt, formsMayPlace, offsetOf, placeQuote, rangeOf, wordSet } from './surface.ts';

/** A part of the surface searched on its own: the whole web page, or one page of a PDF. `index` is null while the part has no DOM (a PDF page
 *  outside the rendered ones), so its places are found and counted but have no range until it renders. */
export interface Region { text: string; index: TextIndex | null; mirrors?: readonly TextIndex[] }
/** Where the marker finds and shows places. `regionOf` maps a lookup's `pageIndex` to its region; `reveal` brings a region without DOM into view. */
export interface Regions { all(): Region[]; regionOf(pageIndex: number | null): number; reveal(region: number): void }

/** The place a lookup was looked up, the only place drawn for it: Meng does not look for the word elsewhere on the page (Đông, 17/12/2026). `range` is null
 *  while the region has no DOM. `mirrors` are the same place in the region's mirrors (the other pane of a split PDF view), drawn too. */
export interface Placed { range: Range | null; mirrors: Range[]; region: number; start: number; end: number; mark: MarkView }

const NAMES = { mark: 'meng-mark', pending: 'meng-pending', markHot: 'meng-mark-hot', pendingHot: 'meng-pending-hot', focus: 'meng-focus' } as const;
const line = (spec: PageStyle['mark']): string =>
  `text-decoration: underline ${spec.style} ${spec.color} ${spec.thickness}; text-underline-offset: 3px;${spec.background === undefined ? '' : ` background-color: ${spec.background};`}`;
/** The rules of the marks, for each name a `selector` makes. The hot rules come after the resting ones, so a place in both draws hot. */
export const markCss = (tokens: PageStyle, selector: (name: string) => string): string =>
  `${selector(NAMES.mark)} { ${line(tokens.mark)} } ${selector(NAMES.pending)} { ${line(tokens.pending)} } `
  + `${selector(NAMES.markHot)} { ${line(tokens.markHot)} } ${selector(NAMES.pendingHot)} { ${line(tokens.pendingHot)} } `
  + `${selector(NAMES.focus)} { background-color: ${tokens.focusBackground}; }`;
/** The one sheet Meng adds to the page. */
export const highlightCss = (tokens: PageStyle): string => markCss(tokens, (name) => `::highlight(${name})`);
/** The places outside the page's own tree, by mark name: the text read in images, which lives in Meng's closed shadow root. */
export type Elsewhere = Record<string, Range[]>;

/** The lookup to draw hot. An open card wins over a place the pointer only passes, so its word stays marked while the reader moves to the card. */
export const litLookup = <T>(open: T | null, pointed: T | null): T | null => open ?? pointed;

const runs = new WeakMap<Range, Range[]>();
/** The parts of a place to draw: its text without what the page keeps from being selected, such as the buttons between two messages. */
export function runsOf(range: Range): Range[] {
  const { startContainer: first, endContainer: last } = range;
  if (first === last || first.getRootNode() !== document) return [range];
  let parts = runs.get(range);
  if (parts !== undefined) return parts;
  parts = [];
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  walker.currentNode = first;
  let run: Range | null = null;
  for (let node: Node | null = first; node !== null; node = node === last ? null : walker.nextNode()) {
    if (node.parentElement !== null && getComputedStyle(node.parentElement).userSelect === 'none') {
      run = null;
      continue;
    }
    if (run === null) {
      parts.push(run = document.createRange());
      run.setStart(node, node === first ? range.startOffset : 0);
    }
    run.setEnd(node, node === last ? range.endOffset : (node as Text).data.length);
  }
  runs.set(range, parts);
  return parts;
}

/** `elsewhere` draws the places outside the page's own tree. They never go in `CSS.highlights`, which the page can read, and a range there would hand the page
 *  the closed shadow root that holds them. */
export function createMarker(regions: Regions, elsewhere?: (sets: Elsewhere) => void) {
  const sheet = new CSSStyleSheet();
  let adopted = false;
  let placed: Placed[] = [];
  /** The lemmas of the marks of the last draw whose quote was not found as saved and that came with no surface forms. */
  let unsure: LemmaKey[] = [];
  let focused: PageState['focused'] = null;
  let revealing: PageState['focused'] = null;
  /** The lookup whose place draws hot: the one under the pointer, or the one whose card is open. */
  let lit: LookupId | null = null;
  /** Where the lookups made on this page since it opened were made. */
  const fresh = new Map<LookupId, Range>();
  const find = (lookupId: LookupId): Placed | null => placed.find((one) => one.mark.lookupId === lookupId) ?? null;
  const show = (target: Placed): void => { target.range?.startContainer.parentElement?.scrollIntoView({ block: 'center' }); };

  onEnd(() => { for (const name of Object.values(NAMES)) CSS.highlights.delete(name); });
  const paint = (): void => {
    // Once a newer version took over, the names are its own.
    if (ended()) return;
    const sets = { mark: new Highlight(), pending: new Highlight(), markHot: new Highlight(), pendingHot: new Highlight(), focus: new Highlight() };
    const outside: Elsewhere = Object.fromEntries(Object.values(NAMES).map((name) => [name, []]));
    const add = (name: keyof typeof sets, one: Range): void => {
      if (one.startContainer.getRootNode() === document) for (const part of runsOf(one)) sets[name].add(part);
      else outside[NAMES[name]]!.push(one);
    };
    for (const { range, mirrors, mark: view } of placed) {
      const name = view.lookupId === lit ? (view.pending ? 'pendingHot' : 'markHot') : (view.pending ? 'pending' : 'mark');
      for (const one of range === null ? mirrors : [range, ...mirrors]) add(name, one);
    }
    const target = focused === null ? null : find(focused.lookupId);
    if (target !== null) for (const one of target.range === null ? target.mirrors : [target.range, ...target.mirrors]) add('focus', one);
    for (const [name, set] of Object.entries(sets)) CSS.highlights.set(NAMES[name as keyof typeof sets], set);
    elsewhere?.(outside);
  };

  return {
    setStyle(tokens: PageStyle): void {
      sheet.replaceSync(highlightCss(tokens));
      if (!adopted) {
        adopt(sheet);
        adopted = true;
      }
    },
    draw(marks: PageMarks): void {
      const wanting = new Set<LemmaKey>();
      placed = marks.ignoredBy.length > 0 ? [] : placeAll(marks.marks, regions, fresh, (mark) => { if (mark.lemma !== null) wanting.add(mark.lemma); });
      unsure = [...wanting];
      paint();
      const target = revealing === null ? null : find(revealing.lookupId);
      if (target?.range) {
        revealing = null;
        show(target);
      }
    },
    /** A lookup made at `range`: its underline goes there while the page still holds it, even when another place on the page reads the same. */
    made(lookupId: LookupId, range: Range | null): void {
      if (range !== null) fresh.set(lookupId, range);
    },
    /** Draws the place of `lookupId` hot, and every other place at rest. */
    light(lookupId: LookupId | null): void {
      if (lookupId === lit) return;
      lit = lookupId;
      paint();
    },
    placed: (): readonly Placed[] => placed,
    unsure: (): readonly LemmaKey[] => unsure,
    underlined: (): number => placed.length,
    state(page: PageState['page']): PageState {
      const inPageOrder = [...placed].sort((a, b) => a.region - b.region || a.start - b.start);
      return { page, places: inPageOrder.map(({ mark }) => ({ lookupId: mark.lookupId })), focused };
    },
    focus(lookupId: LookupId): Placed | null {
      focused = { lookupId };
      paint();
      const target = find(lookupId);
      revealing = null;
      if (target?.range) show(target);
      else if (target !== null) {
        revealing = focused;
        regions.reveal(target.region);
      }
      return target;
    },
    unfocus(): void {
      if (focused === null && revealing === null) return;
      focused = null;
      revealing = null;
      paint();
    },
    at(x: number, y: number): (Placed & { range: Range }) | null {
      const caret = caretAt(x, y);
      for (const one of placed) {
        for (const range of one.range === null ? one.mirrors : [one.range, ...one.mirrors]) {
          // The caret does not reach into Meng's own shadow root (the text read in images): there the boxes alone decide.
          if (range.startContainer.getRootNode() === document && (caret === null || !range.isPointInRange(caret.node, caret.offset))) continue;
          for (const part of runsOf(range)) {
            for (const rect of part.getClientRects()) if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return { ...one, range };
          }
        }
      }
      return null;
    },
  };
}
export type Marker = ReturnType<typeof createMarker>;

/** Where `range` stands in `index`, when it still reads as `exact` there. */
function standsAt(index: TextIndex | null, range: Range, exact: string): [number, number] | null {
  if (index === null || !range.startContainer.isConnected || !range.endContainer.isConnected) return null;
  const start = offsetOf(index, range.startContainer, range.startOffset);
  const end = offsetOf(index, range.endContainer, range.endOffset);
  return start !== null && end !== null && index.text.slice(start, end) === exact ? [start, end] : null;
}
function placeAll(marks: readonly MarkView[], regions: Regions, fresh: ReadonlyMap<LookupId, Range>, unsure: (mark: MarkView) => void): Placed[] {
  const all = regions.all();
  const known = (mark: MarkView, region: number): [number, number] | null => {
    const range = fresh.get(mark.lookupId);
    return range === undefined || mark.anchor === null ? null : standsAt(all[region]?.index ?? null, range, mark.anchor.exact);
  };
  const found = findPlaces(marks, all.map((region) => region.text), regions.regionOf, unsure, known);
  return found.map((one) => {
    const region = all[one.region];
    const index = region?.index ?? null;
    const mirrors = (region?.mirrors ?? []).flatMap((mirror) => rangeOf(mirror, one.start, one.end) ?? []);
    return { ...one, range: index === null ? null : rangeOf(index, one.start, one.end), mirrors };
  });
}

export interface FoundPlace { region: number; start: number; end: number; mark: MarkView }
/** The looked-up place of each lookup, in the region its `pageIndex` names. `unsure` hears of each word read with no surface forms (`details: false`) whose
 *  saved quote is not on the page as it was saved and whose sentence is near enough for the forms of its lemma to find it still (`formsMayPlace`). `known`
 *  gives the place of a lookup that needs no search. */
export function findPlaces(
  marks: readonly MarkView[], texts: readonly string[], regionOf: (pageIndex: number | null) => number, unsure?: (mark: MarkView) => void,
  known?: (mark: MarkView, region: number) => [number, number] | null,
): FoundPlace[] {
  const found: FoundPlace[] = [];
  /** The words of each region, read the first time a mark there may want forms. */
  const words = new Map<number, Set<string>>();
  for (const mark of marks) {
    if (mark.anchor === null) continue;
    const region = regionOf(mark.pageIndex);
    const text = texts[region];
    if (text === undefined) continue;
    const stands = known?.(mark, region) ?? null;
    if (stands !== null) {
      found.push({ region, start: stands[0], end: stands[1], mark });
      continue;
    }
    const { at, exact } = placeQuote(text, { anchor: mark.anchor, sentence: mark.sentence, forms: mark.mode === 'word' ? mark.forms : [] });
    if (!exact && unsure !== undefined && mark.mode === 'word' && mark.lemma !== null && mark.forms.length === 0) {
      let here = words.get(region);
      if (here === undefined) words.set(region, here = wordSet(text));
      if (formsMayPlace(here, mark.sentence)) unsure(mark);
    }
    if (at !== null) found.push({ region, start: at[0], end: at[1], mark });
  }
  return found;
}
