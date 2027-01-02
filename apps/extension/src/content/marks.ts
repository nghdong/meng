import type { MarkView, PageMarks } from '@meng/client';
import type { LemmaKey, LookupId } from '@meng/domain';
import type { PageStyle } from '@meng/ui/themes';
import type { PageState } from '../protocol.ts';
import { adopt, ended, onEnd } from './life.ts';
import type { TextIndex } from './surface.ts';
import { caretAt, formsMayPlace, isReady, offsetOf, placeQuote, rangeOf, readyFor, wordSet } from './surface.ts';
import type { Steps } from './turns.ts';
import { TURN_MS, nextTurn } from './turns.ts';

/** A part of the surface searched on its own: the whole web page, or one page of a PDF. `index` is null while the part has no DOM (a PDF page
 *  outside the rendered ones), so its places are found and counted but have no range until it renders. */
export interface Region { text: string; index: TextIndex | null; mirrors?: readonly TextIndex[] }
/** Where the marker finds and shows places. `all` reads the regions in steps. `regionOf` maps a lookup's `pageIndex` to its region; `reveal` brings a region
 *  without DOM into view. */
export interface Regions { all(): Steps<Region[]>; regionOf(pageIndex: number | null): number; reveal(region: number): void }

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
  let placed = new Map<LookupId, Placed>();
  /** The draw under way: `again` is what to do after the redraw that was asked for meanwhile. */
  let drawing: { marks: PageMarks; steps: Steps<void>; done: () => void; again: (() => void) | null } | null = null;
  /** Whether places changed since the last paint in a way to show before the draw is over. */
  let stale = false;
  const waiting: Array<() => void> = [];
  /** The lemmas of the marks of the last draw whose quote was not found as saved and that came with no surface forms. */
  let unsure: LemmaKey[] = [];
  let focused: PageState['focused'] = null;
  let revealing: PageState['focused'] = null;
  /** The lookup whose place draws hot: the one under the pointer, or the one whose card is open. */
  let lit: LookupId | null = null;
  /** Where the lookups made on this page since it opened were made. */
  const fresh = new Map<LookupId, Made>();
  const find = (lookupId: LookupId): Placed | null => placed.get(lookupId) ?? null;
  const show = (target: Placed): void => { target.range?.startContainer.parentElement?.scrollIntoView({ block: 'center' }); };

  onEnd(() => { for (const name of Object.values(NAMES)) CSS.highlights.delete(name); });
  const paint = (): void => {
    // Once a newer version took over, the names are its own.
    if (ended()) return;
    stale = false;
    const sets = { mark: new Highlight(), pending: new Highlight(), markHot: new Highlight(), pendingHot: new Highlight(), focus: new Highlight() };
    const outside: Elsewhere = Object.fromEntries(Object.values(NAMES).map((name) => [name, []]));
    const add = (name: keyof typeof sets, one: Range): void => {
      if (one.startContainer.getRootNode() === document) for (const part of runsOf(one)) sets[name].add(part);
      else outside[NAMES[name]]!.push(one);
    };
    for (const { range, mirrors, mark: view } of placed.values()) {
      const name = view.lookupId === lit ? (view.pending ? 'pendingHot' : 'markHot') : (view.pending ? 'pending' : 'mark');
      for (const one of range === null ? mirrors : [range, ...mirrors]) add(name, one);
    }
    const target = focused === null ? null : find(focused.lookupId);
    if (target !== null) for (const one of target.range === null ? target.mirrors : [target.range, ...target.mirrors]) add('focus', one);
    for (const [name, set] of Object.entries(sets)) CSS.highlights.set(NAMES[name as keyof typeof sets], set);
    elsewhere?.(outside);
  };

  /** Places `marks` one after the other. What the draw before placed stays there until this one is over, or finds its place, so a redraw does not blink. */
  function* place({ marks, ignoredBy }: PageMarks): Steps<void> {
    const shown = ignoredBy.length > 0 ? [] : marks;
    placed = new Map(shown.flatMap((mark) => {
      const before = find(mark.lookupId);
      return before === null ? [] : [[mark.lookupId, { ...before, mark }]];
    }));
    stale = true;
    const wanting = new Set<LemmaKey>();
    const found = new Set<LookupId>();
    for (const some of placeAll(shown, regions, fresh, (mark) => { if (mark.lemma !== null) wanting.add(mark.lemma); })) {
      for (const one of some ?? []) {
        const id = one.mark.lookupId;
        found.add(id);
        stale ||= !placed.has(id);
        placed.set(id, one);
      }
      yield;
    }
    // In the order of the marks, newest first: of two places over each other, the pointer gets the newer.
    placed = new Map(shown.flatMap(({ lookupId: id }) => (found.has(id) ? [[id, placed.get(id)!]] : [])));
    unsure = [...wanting];
  }
  const later = (): void => {
    const mine = drawing;
    nextTurn(() => { if (drawing === mine) turn(performance.now() + TURN_MS); });
  };
  /** Goes on with the draw under way until `until`, shows what it found, and leaves the rest for another turn. */
  const turn = (until: number): void => {
    const mine = drawing;
    if (mine === null || ended()) return;
    let over: boolean | undefined;
    do over = mine.steps.next().done; while (over !== true && performance.now() < until);
    if (over !== true) {
      if (stale) paint();
      later();
      return;
    }
    drawing = null;
    paint();
    const target = revealing === null ? null : find(revealing.lookupId);
    if (target?.range) {
      revealing = null;
      show(target);
    }
    mine.done();
    // Before the redraw that waits: on a page that always asks for one more, they would wait for ever.
    for (const run of waiting.splice(0)) run();
    // `done` may have begun a draw of newer marks.
    if (mine.again !== null && drawing === null) {
      drawing = { marks: mine.marks, steps: place(mine.marks), done: mine.again, again: null };
      later();
    }
  };
  /** Draws `marks` in turns of `TURN_MS`, the first one at once, and calls `done` when every place is found. Newer marks take the place of a draw under way, which
   *  then never ends; the same marks again, for a page that changed, wait for it, so a page that keeps changing still gets all its underlines. */
  const draw = (marks: PageMarks, done: () => void): void => {
    if (drawing?.marks === marks) drawing.again = done;
    else {
      drawing = { marks, steps: place(marks), done, again: null };
      turn(performance.now() + TURN_MS);
    }
  };
  /** Ends the draw under way now, for an answer that needs every place. */
  const settle = (): void => { while (drawing !== null && !ended()) turn(Infinity); };

  return {
    setStyle(tokens: PageStyle): void {
      sheet.replaceSync(highlightCss(tokens));
      if (!adopted) {
        adopt(sheet);
        adopted = true;
      }
    },
    draw,
    /** Runs `run` once every place is found: at once, or when the draw under way ends. */
    settled(run: () => void): void {
      if (drawing === null) run();
      else waiting.push(run);
    },
    /** A lookup made at `range`: its underline goes there while the page still holds it, even when another place on the page reads the same, and
     *  once the page drew that text again, as Meng PDF does far from the page in view, to the place nearest to where it stood. */
    made(lookupId: LookupId, range: Range | null): void {
      if (range !== null) fresh.set(lookupId, { range, near: null });
    },
    /** Draws the place of `lookupId` hot, and every other place at rest. */
    light(lookupId: LookupId | null): void {
      if (lookupId === lit) return;
      lit = lookupId;
      paint();
    },
    placed(): readonly Placed[] {
      settle();
      return [...placed.values()];
    },
    unsure: (): readonly LemmaKey[] => unsure,
    state(page: PageState['page']): PageState {
      settle();
      const inPageOrder = [...placed.values()].sort((a, b) => a.region - b.region || a.start - b.start);
      return { page, places: inPageOrder.map(({ mark }) => ({ lookupId: mark.lookupId })), focused };
    },
    focus(lookupId: LookupId): Placed | null {
      settle();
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
      for (const one of placed.values()) {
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

/** Where a lookup was made, and where that began in the text of its region when it was last found there. */
interface Made { range: Range; near: number | null }
/** Where `range` stands in `index`, when it still reads as `exact` there. */
function standsAt(index: TextIndex | null, range: Range, exact: string): [number, number] | null {
  if (index === null || !range.startContainer.isConnected || !range.endContainer.isConnected) return null;
  const start = offsetOf(index, range.startContainer, range.startOffset);
  const end = offsetOf(index, range.endContainer, range.endOffset);
  return start !== null && end !== null && index.text.slice(start, end) === exact ? [start, end] : null;
}
/** Without a lookup to place, the text of the page is not read at all. */
function* placeAll(marks: readonly MarkView[], regions: Regions, fresh: ReadonlyMap<LookupId, Made>, unsure: (mark: MarkView) => void): Steps<void, Placed[] | undefined> {
  if (!marks.some((mark) => mark.anchor !== null)) return;
  const all = yield* regions.all();
  const known: Known = (mark, region) => {
    const made = fresh.get(mark.lookupId);
    if (made === undefined || mark.anchor === null) return null;
    const at = standsAt(all[region]?.index ?? null, made.range, mark.anchor.exact);
    if (at !== null) made.near = at[0];
    return at ?? made.near;
  };
  for (const some of findPlaces(marks, all.map((region) => region.text), regions.regionOf, unsure, known)) {
    yield some?.map((one) => {
      const region = all[one.region];
      const index = region?.index ?? null;
      const mirrors = (region?.mirrors ?? []).flatMap((mirror) => rangeOf(mirror, one.start, one.end) ?? []);
      return { ...one, range: index === null ? null : rangeOf(index, one.start, one.end), mirrors };
    });
  }
}

export interface FoundPlace { region: number; start: number; end: number; mark: MarkView }
/** The place of a lookup that needs no search, or where it last stood, which the search goes by (`Spot.near`), or null. */
type Known = (mark: MarkView, region: number) => [number, number] | number | null;
/** How many lookups are placed between two places to stop at. */
const FEW = 4;
/** The looked-up place of each lookup, in the region its `pageIndex` names, a few at a time, and undefined at the other places to stop at. `unsure` hears, at the
 *  end, of each word read with no surface forms (`details: false`) whose saved quote is not on the page as it was saved and whose sentence is near enough for the
 *  forms of its lemma to find it still (`formsMayPlace`). `known` says what the page knows of a lookup's place. */
export function* findPlaces(
  marks: readonly MarkView[], texts: readonly string[], regionOf: (pageIndex: number | null) => number, unsure?: (mark: MarkView) => void,
  known?: Known,
): Steps<void, FoundPlace[] | undefined> {
  const moved: Array<{ region: number; mark: MarkView }> = [];
  /** The search that waits for its text to be made ready. */
  let next: [text: string, quotes: number] | null = null;
  let at = 0;
  const few = (): FoundPlace[] => {
    const found: FoundPlace[] = [];
    for (const end = Math.min(marks.length, at + FEW); at < end; at++) {
      const mark = marks[at]!;
      if (mark.anchor === null) continue;
      const region = regionOf(mark.pageIndex);
      const text = texts[region];
      if (text === undefined) continue;
      const told = known?.(mark, region) ?? null;
      let place = typeof told === 'number' ? null : told;
      if (place === null) {
        const forms = mark.mode === 'word' ? mark.forms : [];
        if (!isReady(text, 1 + forms.length)) {
          next = [text, 1 + forms.length];
          break;
        }
        const quote = placeQuote(text, { anchor: mark.anchor, sentence: mark.sentence, forms, ...(typeof told === 'number' ? { near: told } : {}) });
        place = quote.at;
        if (!quote.exact && mark.mode === 'word' && mark.lemma !== null && forms.length === 0) moved.push({ region, mark });
      }
      if (place !== null) found.push({ region, start: place[0], end: place[1], mark });
    }
    return found;
  };
  while (at < marks.length) {
    next = null;
    yield few();
    if (next !== null) yield* readyFor(...next as [string, number]);
  }
  if (unsure === undefined) return;
  const words = new Map<number, Set<string>>();
  for (const { region, mark } of moved) {
    let here = words.get(region);
    if (here === undefined) words.set(region, here = yield* wordSet(texts[region]!));
    if (formsMayPlace(here, mark.sentence)) unsure(mark);
  }
}
