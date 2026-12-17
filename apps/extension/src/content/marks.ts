import type { MarkView, PageMarks } from '@meng/client';
import type { LookupId } from '@meng/domain';
import type { PageStyle } from '@meng/ui/themes';
import type { PageState } from '../protocol.ts';
import type { TextIndex } from './surface.ts';
import { caretAt, findQuote, rangeOf } from './surface.ts';

/** A part of the surface searched on its own: the whole web page, or one page of a PDF. `index` is null while the part has no DOM (a PDF page
 *  outside the rendered ones), so its places are found and counted but have no range until it renders. */
export interface Region { text: string; index: TextIndex | null; mirrors?: readonly TextIndex[] }
/** Where the marker finds and shows places. `regionOf` maps a lookup's `pageIndex` to its region; `reveal` brings a region without DOM into view. */
export interface Regions { all(): Region[]; regionOf(pageIndex: number | null): number; reveal(region: number): void }

/** `occurrence` 0 is the place that was looked up, the only one drawn. 1 and up are the other places of the same word, found to be counted and visited from the side panel;
 *  `lookedUp` says another lookup already covers that place. `range` is null while the region has no DOM. `mirrors` are the same place in the region's mirrors (the other
 *  pane of a split PDF view), drawn too. */
export interface Placed { range: Range | null; mirrors: Range[]; region: number; start: number; end: number; mark: MarkView; occurrence: number; lookedUp: boolean }

const NAMES = { mark: 'meng-mark', pending: 'meng-pending', markHot: 'meng-mark-hot', pendingHot: 'meng-pending-hot', focus: 'meng-focus' } as const;
const line = (spec: PageStyle['mark']): string =>
  `text-decoration: underline ${spec.style} ${spec.color} ${spec.thickness}; text-underline-offset: 3px;${spec.background === undefined ? '' : ` background-color: ${spec.background};`}`;
/** The one sheet Meng adds to the page. The hot rules come after the resting ones, so a place in both draws hot. */
export const highlightCss = (tokens: PageStyle): string =>
  `::highlight(${NAMES.mark}) { ${line(tokens.mark)} } ::highlight(${NAMES.pending}) { ${line(tokens.pending)} } `
  + `::highlight(${NAMES.markHot}) { ${line(tokens.markHot)} } ::highlight(${NAMES.pendingHot}) { ${line(tokens.pendingHot)} } `
  + `::highlight(${NAMES.focus}) { background-color: ${tokens.focusBackground}; }`;

/** The lookup to draw hot. An open card wins over a place the pointer only passes, so its word stays marked while the reader moves to the card. */
export const litLookup = <T>(open: T | null, pointed: T | null): T | null => open ?? pointed;

export function createMarker(regions: Regions) {
  const sheet = new CSSStyleSheet();
  let adopted = false;
  let placed: Placed[] = [];
  let focused: PageState['focused'] = null;
  let revealing: PageState['focused'] = null;
  /** The lookup whose place draws hot: the one under the pointer, or the one whose card is open. */
  let lit: LookupId | null = null;
  const find = (lookupId: LookupId, occurrence: number): Placed | null => placed.find((one) => one.mark.lookupId === lookupId && one.occurrence === occurrence) ?? null;
  const show = (target: Placed): void => { target.range?.startContainer.parentElement?.scrollIntoView({ block: 'center' }); };

  const paint = (): void => {
    const sets = { mark: new Highlight(), pending: new Highlight(), markHot: new Highlight(), pendingHot: new Highlight() };
    for (const { range, mirrors, mark: view, occurrence } of placed) {
      if (occurrence !== 0) continue;
      const set = sets[view.lookupId === lit ? (view.pending ? 'pendingHot' : 'markHot') : (view.pending ? 'pending' : 'mark')];
      for (const one of range === null ? mirrors : [range, ...mirrors]) set.add(one);
    }
    for (const [name, set] of Object.entries(sets)) CSS.highlights.set(NAMES[name as keyof typeof sets], set);
    const target = focused === null ? null : find(focused.lookupId, focused.occurrence);
    CSS.highlights.set(NAMES.focus, target === null ? new Highlight() : new Highlight(...(target.range === null ? target.mirrors : [target.range, ...target.mirrors])));
  };

  return {
    setStyle(tokens: PageStyle): void {
      sheet.replaceSync(highlightCss(tokens));
      if (!adopted) {
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        adopted = true;
      }
    },
    draw(marks: PageMarks): void {
      placed = marks.ignoredBy.length > 0 ? [] : placeAll(marks.marks, regions);
      paint();
      const target = revealing === null ? null : find(revealing.lookupId, revealing.occurrence);
      if (target?.range) {
        revealing = null;
        show(target);
      }
    },
    /** Draws the place of `lookupId` hot, and every other place at rest. */
    light(lookupId: LookupId | null): void {
      if (lookupId === lit) return;
      lit = lookupId;
      paint();
    },
    placed: (): readonly Placed[] => placed,
    underlined: (): number => placed.filter((one) => one.occurrence === 0).length,
    state(page: PageState['page']): PageState {
      const places = new Map<LookupId, PageState['places'][number]>();
      const inPageOrder = [...placed].sort((a, b) => Number(a.occurrence !== 0) - Number(b.occurrence !== 0) || a.region - b.region || a.start - b.start);
      for (const { mark, occurrence, lookedUp } of inPageOrder) {
        const place = places.get(mark.lookupId) ?? { lookupId: mark.lookupId, here: false, others: 0, lookedUp: [] };
        if (occurrence === 0) place.here = true;
        else place.others++;
        if (lookedUp) place.lookedUp.push(occurrence);
        places.set(mark.lookupId, place);
      }
      return { page, places: [...places.values()], focused };
    },
    focus(lookupId: LookupId, occurrence: number): Placed | null {
      focused = { lookupId, occurrence };
      paint();
      const target = find(lookupId, occurrence);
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
      if (caret === null) return null;
      for (const one of placed) {
        if (one.occurrence !== 0) continue;
        for (const range of one.range === null ? one.mirrors : [one.range, ...one.mirrors]) {
          if (!range.isPointInRange(caret.node, caret.offset)) continue;
          for (const rect of range.getClientRects()) if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return { ...one, range };
        }
      }
      return null;
    },
  };
}
export type Marker = ReturnType<typeof createMarker>;

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function placeAll(marks: readonly MarkView[], regions: Regions): Placed[] {
  const all = regions.all();
  const found = findPlaces(marks, all.map((region) => region.text), regions.regionOf);
  return found.map((one) => {
    const region = all[one.region];
    const index = region?.index ?? null;
    const mirrors = (region?.mirrors ?? []).flatMap((mirror) => rangeOf(mirror, one.start, one.end) ?? []);
    return { ...one, range: index === null ? null : rangeOf(index, one.start, one.end), mirrors };
  });
}

/** The looked-up place of each lookup, in the region its `pageIndex` names, then every other place of the same words (`otherPlaces`). */
export function findPlaces(marks: readonly MarkView[], texts: readonly string[], regionOf: (pageIndex: number | null) => number): OtherPlace[] {
  const exact: OtherPlace[] = [];
  for (const mark of marks) {
    if (mark.anchor === null) continue;
    const region = regionOf(mark.pageIndex);
    const text = texts[region];
    if (text === undefined) continue;
    const at = findQuote(text, { anchor: mark.anchor, sentence: mark.sentence, forms: mark.mode === 'word' ? mark.forms : [] });
    if (at !== null) exact.push({ region, start: at[0], end: at[1], mark, occurrence: 0, lookedUp: false });
  }
  return [...exact, ...otherPlaces(marks, texts, overlapping(exact))];
}

/** The lookups whose place overlaps a span, for `otherPlaces`. Each region's places are sorted by start, and a query walks back from the last place
 *  that starts before the span's end only as far as the longest place reaches: a page with 500 lookups and 7,000 other places compared every pair. */
export function overlapping(places: readonly OtherPlace[]): (region: number, start: number, end: number) => LookupId[] {
  const byRegion = new Map<number, { sorted: OtherPlace[]; longest: number }>();
  for (const one of places) {
    const entry = byRegion.get(one.region) ?? { sorted: [], longest: 0 };
    entry.sorted.push(one);
    entry.longest = Math.max(entry.longest, one.end - one.start);
    byRegion.set(one.region, entry);
  }
  for (const entry of byRegion.values()) entry.sorted.sort((a, b) => a.start - b.start);
  return (region, start, end) => {
    const entry = byRegion.get(region);
    if (entry === undefined) return [];
    const { sorted, longest } = entry;
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (sorted[mid]!.start < end) low = mid + 1;
      else high = mid;
    }
    const found: LookupId[] = [];
    for (let at = low - 1; at >= 0 && sorted[at]!.start + longest > start; at--) if (start < sorted[at]!.end) found.push(sorted[at]!.mark.lookupId);
    return found;
  };
}

export interface OtherPlace { region: number; start: number; end: number; mark: MarkView; occurrence: number; lookedUp: boolean }
/** Every whole-word match, in page order, of the forms of each word lookup. A match counts for every word lookup that has its form, so two lookups of one word in two
 *  sentences each count all the other places. `coveredBy` names the lookups whose looked-up place overlaps a match: a lookup skips its own place, and for the others
 *  that place is `lookedUp`, so the side panel can step onto it without offering to look it up again. */
export function otherPlaces(marks: readonly MarkView[], texts: readonly string[], coveredBy: (region: number, start: number, end: number) => readonly LookupId[]): OtherPlace[] {
  const byForm = new Map<string, MarkView[]>();
  for (const mark of marks) {
    if (mark.mode !== 'word') continue;
    for (const form of new Set([mark.text, ...mark.forms].map((one) => one.toLowerCase()))) byForm.set(form, [...(byForm.get(form) ?? []), mark]);
  }
  if (texts.length === 0 || byForm.size === 0) return [];
  const pattern = new RegExp(`(?<![\\p{L}\\p{M}])(${[...byForm.keys()].sort((a, b) => b.length - a.length).map(escape).join('|')})(?![\\p{L}\\p{M}])`, 'giu');
  const counts = new Map<LookupId, number>();
  const found: OtherPlace[] = [];
  for (const [region, text] of texts.entries()) {
    for (const match of text.matchAll(pattern)) {
      const end = match.index + match[0].length;
      const covered = coveredBy(region, match.index, end);
      for (const mark of byForm.get(match[0].toLowerCase()) ?? []) {
        if (covered.includes(mark.lookupId)) continue;
        const occurrence = (counts.get(mark.lookupId) ?? 0) + 1;
        counts.set(mark.lookupId, occurrence);
        found.push({ region, start: match.index, end, mark, occurrence, lookedUp: covered.length > 0 });
      }
    }
  }
  return found;
}
