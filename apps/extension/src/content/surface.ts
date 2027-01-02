import type { Capture, PageRef, TextQuoteAnchor } from '@meng/domain';
import { LIMITS, newLookupId } from '@meng/domain';
import { controlAt, lineAround } from './control.ts';
import type { Reading } from './drawn.ts';
import { readPage } from './drawn.ts';
import { onEnd } from './life.ts';
import { PART, contextOf, sentenceAt } from './sentence.ts';
import type { Steps } from './turns.ts';
import { finish } from './turns.ts';
import { masked, pick } from './words.ts';

/** `captureSelection` clips every field to `LIMITS`. It returns null for a selection that is longer than `LIMITS.text`, in a password field, or that `pick` drops. */
export interface Surface {
  pageRef(): PageRef;
  captureSelection(range: Range): Capture | null;
  /** The part of a selection the card opens by, when it is not the whole selection: the piece on the first page of a selection over a PDF page break. */
  anchorOf?(range: Range): Range | null;
  /** `pageIndex` is the PDF page the anchor belongs to. Web pages ignore it. Null when the page no longer holds the place (`findQuote`). */
  locate(spot: Spot, pageIndex: number | null): Range | null;
}

export interface TextIndex { root: Node; text: string; nodes: Text[]; starts: number[] }
const BLOCK = /^(P|LI|TD|TH|DD|DT|BLOCKQUOTE|H[1-6]|PRE|ARTICLE|SECTION|DIV|BODY|FIGCAPTION|CAPTION)$/;
const BREAKS = /^(P|LI|TD|TH|DD|DT|BLOCKQUOTE|H[1-6]|PRE|ARTICLE|SECTION|DIV|BODY|FIGCAPTION|CAPTION|UL|OL|DL|TR|TABLE|THEAD|TBODY|TFOOT|HEADER|FOOTER|NAV|MAIN|ASIDE|FIGURE|FORM|FIELDSET|LEGEND|DETAILS|SUMMARY|ADDRESS|HR)$/;
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'TEMPLATE', 'SVG', 'MENG-ROOT']);
/** Whether a change only puts up or takes down something of Meng's own, such as the M dot, which the index does not hold. */
const isOwn = (record: MutationRecord): boolean => record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].every((node) => node.nodeName === 'MENG-ROOT');
export function bringsText(record: MutationRecord): boolean {
  const hasLetters = (node: Node): boolean => {
    const element = node.nodeType === 1 ? node as Element : node.nodeType === 3 ? node.parentElement ?? record.target as Element : null;
    return element !== null && !SKIP.has(element.tagName.toUpperCase()) && /\p{L}/u.test(node.textContent ?? '');
  };
  return record.type === 'characterData' ? hasLetters(record.target) : [...record.addedNodes, ...record.removedNodes].some(hasLetters);
}
/** How many nodes of the page, or words of its text, are read between two places to stop at. */
const STEP = 256;
/** The text of `root`, read in steps. Linear in the size of the page: the pieces are joined once at the end. Reading the end of a string that grows by `+=` flattens
 *  it each time, which made long pages quadratic. `shadow` names the closed shadow roots of Meng's own that hold text to index, such as the text read in images:
 *  the page cannot reach them. The page may change between two steps. Null when it moved or removed the very element being read, after which the walk would go
 *  on from the wrong place; any other change is for the next read. */
export function* readText(root: Node, shadow?: (element: Element) => ShadowRoot | null): Steps<TextIndex | null> {
  const nodes: Text[] = [];
  const starts: number[] = [];
  const parts: string[] = [];
  let length = 0;
  let endsInBreak = true;
  let lastBlock: Node | null = null;
  const add = (piece: string): void => {
    if (piece === '') return;
    parts.push(piece);
    length += piece.length;
    endsInBreak = piece.endsWith('\n');
  };
  const brk = (): void => {
    if (!endsInBreak) add('\n');
  };
  /** The elements the walk is in, each with the block and the parent it stands in. */
  const open: Array<{ element: Node; block: Node; parent: Node }> = [];
  let parent = root;
  let block = root;
  let child = root.firstChild as Node | null;
  /** Reads the next `STEP` nodes, and says whether the walk is over. A plain function, which V8 makes fast after a few calls, as it does not the body of a generator. */
  const step = (): boolean => {
    for (let left = STEP; left > 0; left--) {
      while (child === null) {
        const out = open.pop();
        if (out === undefined) return true;
        ({ block, parent } = out);
        child = out.element.nextSibling;
      }
      let inside: Node | null = null;
      if (child.nodeType === 3) {
        if (lastBlock !== null && lastBlock !== block) brk();
        lastBlock = block;
        nodes.push(child as Text);
        starts.push(length);
        add((child as Text).data);
      } else if (child.nodeType === 1) {
        const tag = (child as Element).tagName.toUpperCase();
        if (tag === 'BR') brk();
        else if (!SKIP.has(tag)) {
          const within: Node = shadow?.(child as Element) ?? child;
          inside = within.firstChild;
          if (inside !== null) {
            open.push({ element: child, block, parent });
            parent = within;
            if (BREAKS.test(tag)) block = child;
          }
        }
      }
      child = inside ?? child.nextSibling;
    }
    return false;
  };
  while (!step()) {
    yield;
    if ((child !== null && child.parentNode !== parent) || open.some((out) => out.element.parentNode !== out.parent)) return null;
  }
  return { root, text: parts.join(''), nodes, starts };
}
export const indexText = (root: Node, shadow?: (element: Element) => ShadowRoot | null): TextIndex => finish(readText(root, shadow))!;
/** The caret under a point, as a boundary point a `Range` accepts. Over an input or a textarea, Chrome answers the field with an offset into its value, which
 *  is not a boundary point of the field, and `isPointInRange` throws on it. Such a caret, and one on a doctype, is null. */
export function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const caret = document.caretPositionFromPoint(x, y);
  if (caret === null) return null;
  const node = caret.offsetNode;
  if (node.nodeType === Node.DOCUMENT_TYPE_NODE) return null;
  const size = node instanceof CharacterData ? node.length : node.childNodes.length;
  return caret.offset <= size ? { node, offset: caret.offset } : null;
}
export function offsetOf(index: TextIndex, node: Node, offset: number): number | null {
  if (node.nodeType === Node.TEXT_NODE) {
    const at = index.nodes.indexOf(node as Text);
    return at === -1 ? null : index.starts[at]! + offset;
  }
  const probe = document.createRange();
  probe.setStart(node, offset);
  const tree = node.getRootNode();
  for (let i = 0; i < index.nodes.length; i++) {
    const text = index.nodes[i]!;
    // A text node in another tree (Meng's own shadow root) cannot be compared with the probe.
    if (text.getRootNode() === tree && probe.comparePoint(text, 0) >= 0) return index.starts[i]!;
  }
  return index.text.length;
}
/** The text node of `index` that holds the character at `at`, and the offset in it. As the end of a range (`isEnd`), a boundary between two nodes belongs to the
 *  first one; as the start, to the second. */
export function nodeAt(index: TextIndex, at: number, isEnd: boolean): [Text, number] | null {
  let low = 0;
  let high = index.nodes.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (index.starts[mid]! < at || (!isEnd && index.starts[mid] === at)) low = mid;
    else high = mid - 1;
  }
  const node = index.nodes[low];
  return node === undefined ? null : [node, Math.min(at - index.starts[low]!, node.data.length)];
}
export function rangeOf(index: TextIndex, start: number, end: number): Range | null {
  const from = nodeAt(index, start, false);
  const to = nodeAt(index, end, true);
  if (from === null || to === null) return null;
  const range = document.createRange();
  range.setStart(from[0], from[1]);
  range.setEnd(to[0], to[1]);
  return range;
}

export const clip = (text: string, limit: number): string => (text.length <= limit ? text : text.slice(0, limit));
export const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

const CONTROL = 'button, select, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"]';
/** Longer than this, a "button" is a card that holds text to read, as some feeds wrap whole posts in one. */
const CONTROL_LABEL = 80;
/** The page's own open shadow root that holds `node` (a web component, the code editor of MDN's "Try it"), or null. Meng's own roots are closed. */
export const pageShadowOf = (node: Node): ShadowRoot | null => {
  const root = node.getRootNode();
  return root instanceof ShadowRoot && root.mode === 'open' && root.host.isConnected ? root : null;
};
/** How deep `selectedRange` follows shadow roots inside shadow roots. */
export const SHADOW_DEPTH = 16;
type Boundary = Pick<AbstractRange, 'startContainer' | 'startOffset' | 'endContainer' | 'endOffset' | 'collapsed'>;
/** The range of the selection, followed into the page's open shadow roots. For a selection made inside one, `getRangeAt` answers a collapsed range at its
 *  host, and `getComposedRanges` (Chrome 137) answers the host again for a selection deeper than the roots it is given: each answer names the next root to
 *  give. On an older Chrome such a selection stays unread, as it was before. A closed shadow root stops the walk. */
export function selectedRange(selection: Selection | null, make: () => Range = () => document.createRange()): Range | null {
  if (selection === null || selection.rangeCount === 0) return null;
  if (!selection.isCollapsed) return selection.getRangeAt(0);
  if (typeof selection.getComposedRanges !== 'function') return null;
  const roots: ShadowRoot[] = [];
  let at: Boundary = selection.getRangeAt(0);
  for (let depth = 0; depth < SHADOW_DEPTH; depth++) {
    const host = at.startContainer.childNodes[at.startOffset];
    const root = host instanceof Element ? host.shadowRoot : null;
    if (root === null || roots.includes(root)) return null;
    roots.push(root);
    const found = selection.getComposedRanges({ shadowRoots: roots })[0];
    if (found === undefined || found.collapsed) return null;
    const inner = found.startContainer.childNodes[found.startOffset];
    const justHost = inner instanceof Element && inner.shadowRoot !== null && found.endContainer === found.startContainer && found.endOffset === found.startOffset + 1;
    if (!justHost) {
      const range = make();
      range.setStart(found.startContainer, found.startOffset);
      range.setEnd(found.endContainer, found.endOffset);
      return range;
    }
    at = found;
  }
  return null;
}
const elementOf = (range: Pick<Range, 'commonAncestorContainer'>): Element | null => {
  const node = range.commonAncestorContainer;
  return node.nodeType === 1 ? node as Element : node.parentElement;
};
/** Whether a selection sits in a short control label, a button clicked twice by habit, where the M dot stands in the way. Alt+M still looks it up. */
export function quietAt(range: Pick<Range, 'commonAncestorContainer'>): boolean {
  const element = elementOf(range);
  if (element === null) return false;
  const control = element.closest(CONTROL);
  return control !== null && (control.textContent ?? '').trim().length <= CONTROL_LABEL;
}
/** Whether a selection sits in text the user can edit (`contenteditable`, as in Notion or a mail editor): the M dot shows there only after a mouse selection
 *  made a while after the last keystroke (`editingQuiet`). */
export const editableAt = (range: Pick<Range, 'commonAncestorContainer'>): boolean => (elementOf(range) as HTMLElement | null)?.isContentEditable === true;
/** How long after the last edit in a frame a selection in an editor or a field still counts as part of the writing: one selected to be retyped or deleted. */
export const EDIT_QUIET_MS = 4000;
/** Whether the M dot stays away from a selection in an editor or a field: one made with the keyboard is part of editing, and so is one made within
 *  `EDIT_QUIET_MS` of the last edit. A selection made with the mouse after a pause, to read, gets the dot. */
export const editingQuiet = (byPointer: boolean, now: number, lastEdit: number | null): boolean =>
  !byPointer || (lastEdit !== null && now - lastEdit < EDIT_QUIET_MS);
type Edges = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;
const within = (rects: Iterable<Edges>, x: number, y: number, room: number): boolean => {
  for (const rect of rects) if (x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - room && y <= rect.bottom + room) return true;
  return false;
};
/** The box around the letters a triple click took. Its range runs on to the next text the reader can select, so the boxes of the elements on the way, as wide as
 *  the window, and the text in them that is hidden or cannot be selected, are no part of the paragraph. */
function paragraphBox(range: Range): Edges {
  const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  const { startContainer: first, endContainer: last } = range;
  const part = document.createRange();
  walker.currentNode = first;
  for (let node = first.nodeType === 3 ? first : walker.nextNode(); node !== null && range.comparePoint(node, 0) < 1; node = walker.nextNode()) {
    const { length } = (node as Text).data;
    // A text right under a shadow root has no parent element.
    const style = node.parentElement === null ? null : getComputedStyle(node.parentElement);
    if (range.comparePoint(node, length) < 0 || style?.userSelect === 'none' || style?.visibility === 'hidden') continue;
    part.setStart(node, node === first ? range.startOffset : 0);
    part.setEnd(node, node === last ? range.endOffset : length);
    for (const rect of part.getClientRects()) {
      if (rect.width === 0) continue;
      box.left = Math.min(box.left, rect.left);
      box.right = Math.max(box.right, rect.right);
      box.top = Math.min(box.top, rect.top);
      box.bottom = Math.max(box.bottom, rect.bottom);
    }
  }
  return box;
}
/** How far above its first line and under its last a triple click still counts as on the paragraph: the room a tall line leaves around its letters. */
const LINE_ROOM = 16;
/** Whether a point lies on the text a double or triple click selected. Chrome answers a double click on a blank spot (the space between two words, the margin
 *  between paragraphs) with the word nearest to it, and the pointer then rests beside the selection, not on it. The boxes of a text hold its letters only, so
 *  a triple click also counts between two lines or after the end of a short one, where the element under the pointer holds the paragraph. An icon or an arrow
 *  near the text does not hold it: quick clicks there take the text too. The text of a field has no element of its own. `under` is where the mouse was released:
 *  looked for again a moment later, pdf.js may have laid its own element there. */
export function onSelection(text: Pick<Range, 'getClientRects' | 'getBoundingClientRect'>, clicks: number, x: number, y: number, under?: EventTarget | null): boolean {
  if (within(text.getClientRects(), x, y, 1)) return true;
  if (clicks < 3) return false;
  if (!(text instanceof Range)) return within([text.getBoundingClientRect()], x, y, LINE_ROOM);
  return under instanceof Node && under.contains(text.startContainer) && within([paragraphBox(text)], x, y, LINE_ROOM);
}
/** Keys that move or grow a selection. Any other key, with Shift held to type a capital, leaves it where it was. */
export const movesSelection = (key: string): boolean => /^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(key);
/** Where each anchor cut on this page was cut. Of two copies of a sentence, the anchor alone does not tell which one the reader looked up. */
const taken = new WeakMap<TextQuoteAnchor, Range>();
export const takenAt = (anchor: TextQuoteAnchor | null): Range | null => (anchor === null ? null : taken.get(anchor) ?? null);

/** A selection in the text read in an image, read from its index: the block around its start is its paragraph. */
function readRaw(all: TextIndex, range: Range): Reading | null {
  const start = offsetOf(all, range.startContainer, range.startOffset);
  const end = offsetOf(all, range.endContainer, range.endOffset);
  if (start === null || end === null || end <= start) return null;
  const opens = start + (all.text.slice(start, end).search(/\S/) + 1 || 1) - 1;
  const first = nodeAt(all, opens, false);
  if (first === null) return null;
  let block: Element | null = first[0].parentElement;
  while (block !== null && !BLOCK.test(block.tagName.toUpperCase())) block = block.parentElement;
  let [from, to] = [all.nodes.indexOf(first[0]), all.nodes.indexOf(first[0])];
  while (block?.contains(all.nodes[from - 1] ?? null)) from--;
  while (block?.contains(all.nodes[to + 1] ?? null)) to++;
  const bounds: [number, number] = block === null ? [0, all.text.length] : [all.starts[from]!, Math.max(end, all.starts[to]! + all.nodes[to]!.data.length)];
  return { text: all.text, start, end, bounds, code: false, place: (a, b) => ({ start: nodeAt(all, a, false)!, end: nodeAt(all, b, true)! }) };
}

/** How far the text around an anchor may be cut on each side: `LIMITS.anchorContext`, or up to text drawn as dots, which is kept nowhere. Null when the anchor
 *  itself runs over such text. */
function plainAround({ text, nodes, starts }: TextIndex, start: number, end: number): [number, number] | null {
  let [from, to] = [Math.max(0, start - LIMITS.anchorContext), Math.min(text.length, end + LIMITS.anchorContext)];
  for (let at = 0; at < nodes.length && starts[at]! < to; at++) {
    const parent = nodes[at]!.parentElement;
    const ends = starts[at]! + nodes[at]!.data.length;
    if (ends <= from || parent === null || /^(none)?$/.test(getComputedStyle(parent).getPropertyValue('-webkit-text-security'))) continue;
    if (ends <= start) from = ends;
    else if (starts[at]! >= end) to = starts[at]!;
    else return null;
  }
  return [from, to];
}

/** With `version`, the caller says when the text under `root` changed, and the surface watches nothing itself. */
/** `read` reads a selection in text Meng laid out itself, such as a PDF page, whose elements say nothing of what is a line or a paragraph. */
/** `dirty` says that text the observer cannot see changed: the text of a closed shadow root that `shadow` names. */
export function textSurface(
  root: () => Element,
  page: () => PageRef,
  options: { snapToWord: () => boolean; changed?: (records: MutationRecord[]) => void; version?: () => number; shadow?: (element: Element) => ShadowRoot | null; read?: (range: Range) => Reading | null },
): Surface & { index(): TextIndex; reading(): Steps<TextIndex>; dirty(): void } {
  let cached: { root: Element; index: TextIndex; version: number } | null = null;
  let version = 0;
  const current = options.version ?? (() => version);
  if (options.version === undefined) {
    const observer = new MutationObserver((records) => {
      if (!records.every(isOwn)) version++;
      options.changed?.(records);
    });
    onEnd(() => observer.disconnect());
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }
  /** The index, read in steps. A text that changed meanwhile is not kept for the next read. A page that takes the walk's place away again and again is read in one go. */
  function* reading(): Steps<TextIndex> {
    for (let tries = 0; ; tries++) {
      const at = root();
      const version = current();
      if (cached?.root === at && cached.version === version) return cached.index;
      const steps = readText(at, options.shadow);
      const index = tries < 3 ? yield* steps : finish(steps);
      if (index === null) continue;
      cached = { root: at, index, version };
      return index;
    }
  }
  const index = (): TextIndex => finish(reading());
  return {
    pageRef: page,
    index,
    reading,
    dirty: () => { version++; },
    captureSelection(range) {
      const field = document.activeElement;
      if (field instanceof HTMLInputElement && field.type === 'password') return null;
      // A selection in an open shadow root of the page is read in that root, which the page's index does not walk into.
      const shadowRoot = pageShadowOf(range.commonAncestorContainer);
      const all = shadowRoot === null ? index() : indexText(shadowRoot);
      // The text read in an image is laid out in a closed shadow root of Meng's own.
      const inImage = shadowRoot === null && range.commonAncestorContainer.getRootNode() instanceof ShadowRoot;
      const reading = options.read !== undefined ? options.read(range) : inImage ? readRaw(all, range) : readPage(range, shadowRoot ?? root());
      if (reading === null) return null;
      const { text: read, bounds, code } = reading;
      const opens = (at: number): boolean => read.slice(sentenceAt(read, reading.start, reading.end)[0], at).trim() === '';
      const picked = pick(read, reading.start, reading.end, options.snapToWord(), opens);
      if (picked === null) return null;
      const [from, to] = picked;
      const text = read.slice(from, to).replaceAll(PART, '\n').trim();
      if (text.length > LIMITS.text) return null;
      const place = reading.place(from, to);
      if (controlAt(place.start[0], lineAround(read.replaceAll(PART, '\n'), from))) return null;
      // The anchor is cut from the raw text of the page, in which every saved place is found again, whatever the reading left out between its ends.
      const start = offsetOf(all, ...place.start);
      const end = offsetOf(all, ...place.end);
      if (start === null || end === null || end <= start) return null;
      const at = Date.now();
      const ref = page();
      const exact = all.text.slice(start, end);
      const around = plainAround(all, start, end);
      const anchor = exact.length > LIMITS.text || around === null ? null : { exact, prefix: all.text.slice(around[0], start), suffix: all.text.slice(end, around[1]) };
      const spot = rangeOf(all, start, end);
      if (spot !== null && anchor !== null) taken.set(anchor, spot);
      return {
        id: newLookupId(at as never), text,
        context: contextOf(read, from, to, bounds, code),
        page: ref.kind === 'web' ? { ...ref, url: clip(ref.url, LIMITS.url), title: clip(ref.title, LIMITS.title) } : { ...ref, title: clip(ref.title, LIMITS.title) },
        anchor,
        capturedAt: at as never,
      };
    },
    locate(spot) {
      const all = index();
      const at = findQuote(all.text, spot);
      return at === null ? null : rangeOf(all, at[0], at[1]);
    },
  };
}

/** What `locate` looks for: the anchor saved at lookup time, the sentence around it, and the other surface forms of its lemma (empty in passage mode).
 *  `near`: where the quote began in the text when it was saved, which tells apart the places that read the same. */
export interface Spot { anchor: TextQuoteAnchor; sentence: string; forms: readonly string[]; near?: number }

const fold = (text: string): string => text.replace(/\s+/g, ' ').toLowerCase();
/** Whether a character is a letter or a mark set on one. */
const isLetter = (char: string): boolean => /[A-Za-z\x10-\x16]/.test(masked(char));
/** The code point that ends just before `at`, or '' at the start. */
const pointBefore = (text: string, at: number): string => {
  if (at <= 0) return '';
  const pair = at >= 2 && /[\uDC00-\uDFFF]/.test(text[at - 1]!) && /[\uD800-\uDBFF]/.test(text[at - 2]!);
  return text.slice(pair ? at - 2 : at - 1, at);
};
const pointAt = (text: string, at: number): string => {
  const point = text.codePointAt(at);
  return point === undefined ? '' : String.fromCodePoint(point);
};
/** The letters whose lower case and whose case-insensitive match disagree (ſ matches s, µ matches μ, ϐ matches β, a final ς matches σ, İ grows when lowered),
 *  and Σ, which lowers to ς or σ by its place in a word. Found by testing every code point against `toLowerCase` and the `iu` flags. */
const FOLDS_APART = (): RegExp => /[\u00b5\u0130\u017f\u0345\u03a3\u03c2\u03d0\u03d1\u03d5\u03d6\u03f0\u03f1\u03f5\u1c80-\u1c88\u1e9b\u1fbe]/u;
/** After this many quotes searched in one text, the text gets an index of its words: a page draws all its lookups in one text. */
const INDEX_AFTER = 16;
/** How much of a text is `masked` in one step: a long page in Vietnamese or Chinese takes 10 to 16 ms whole. */
const PIECE = 8192;
/** The text searched last: in lower case, or null when it holds a letter of `FOLDS_APART`; how many quotes were searched in it; and, after `INDEX_AFTER`,
 *  where each run of letters (a word) starts, by its lower case. */
let searched: { text: string; lower: string | null; count: number; words: Map<string, number[]> | null } | null = null;
/** Whether `quotes` more searches in `text` have all they need. */
export const isReady = (text: string, quotes: number): boolean =>
  searched?.text === text && (searched.count + quotes <= INDEX_AFTER || searched.words !== null || searched.lower === null);
/** Makes `searched` ready for `quotes` more searches in `text`, in steps. */
export function* readyFor(text: string, quotes: number): Steps {
  if (searched?.text !== text) {
    const lower = text.toLowerCase();
    searched = { text, lower: lower.length === text.length && !FOLDS_APART().test(text) ? lower : null, count: 0, words: null };
    yield;
  }
  if (isReady(text, quotes) || searched?.lower == null) return;
  const words = new Map<string, number[]>();
  const seen = searched;
  const { lower } = searched;
  let plain = '';
  for (let to = 0; to < lower.length; yield) {
    const from = to;
    to += PIECE;
    if (lower.codePointAt(to - 1)! > 0xffff) to++;
    plain += masked(lower.slice(from, to));
  }
  let read = 0;
  for (const { 0: { length }, index } of plain.matchAll(/[A-Za-z\x10-\x16\x19]+/g)) {
    const word = lower.slice(index, index + length);
    const starts = words.get(word);
    if (starts === undefined) words.set(word, [index]);
    else starts.push(index);
    if (++read % STEP === 0) yield;
  }
  seen.words = words;
}
const searchIn = (text: string): NonNullable<typeof searched> => {
  if (!isReady(text, 1)) finish(readyFor(text, 1));
  searched!.count++;
  return searched!;
};
/** Where a match of a quote whose first word is `first` (lower case) can start, from `from` on, in order. A match that may not start inside a word starts
 *  where a run of letters does, and that run is the letters `first` starts with: all of `first` when the quote goes on after it or may not end inside a word.
 *  Otherwise every place `first` stands. */
function* startsOf(seen: NonNullable<typeof searched>, lower: string, first: string, open: [boolean, boolean], more: boolean): Generator<number, void, number> {
  const lead = first.slice(0, masked(first).search(/[^A-Za-z\x10-\x16\x19]|$/));
  const whole = lead.length < first.length || more || !open[1];
  if (seen.words !== null && !open[0] && lead !== '' && whole) {
    const starts = seen.words.get(lead) ?? [];
    let from = 0;
    for (let at = 0; at < starts.length; at++) if (starts[at]! >= from) from = yield starts[at]!;
    return;
  }
  let from = 0;
  for (let at = lower.indexOf(first, from); at !== -1; at = lower.indexOf(first, from)) from = yield at;
}
/** Every match of `quote` in `text`, case and whitespace aside. `open[0]` lets a match start inside a word, `open[1]` lets it end inside one.
 *  The word edges are tested here, not by look-arounds in the pattern: V8 takes about 0.25 ms to compile each `[\p{L}\p{M}]` look-around, and a page with
 *  500 lookups compiled a thousand of them each time it drew. A start refused at an edge is tried again one code point later, as the look-behind did.
 *  The pattern runs only where the quote's first word stands in the lower-case text (`indexOf`): scanning a 70,000-word page with a case-insensitive Unicode
 *  pattern for each of 500 lookups took about 100 ms in one task. A match always starts with the first word, so the matches are the same, in the same order.
 *  A quote of one word, as most are, needs no pattern there: V8 would build one for each.
 *  A text or a quote with a letter of `FOLDS_APART` is scanned with the pattern alone.
 *  The next match starts after this one, or, with `over`, may start inside it: a quote that repeats itself ("10 10" in "10 10 10") has places over each other. */
function* quoteMatches(text: string, quote: string, open: [boolean, boolean], over = false): Generator<[number, number]> {
  const words = quote.trim().split(/\s+/).filter((part) => part !== '');
  if (words.length === 0) return;
  const source = words.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const edges = (start: number, end: number): boolean =>
    (open[0] || !isLetter(pointBefore(text, start))) && (open[1] || !isLetter(pointAt(text, end)));
  const seen = searchIn(text);
  const { lower } = seen;
  if (lower === null || FOLDS_APART().test(quote)) {
    const pattern = new RegExp(source, 'giu');
    for (let found = pattern.exec(text); found !== null; found = pattern.exec(text)) {
      const start = found.index;
      const end = start + found[0].length;
      const fits = edges(start, end);
      if (fits) yield [start, end];
      if (!fits || over) pattern.lastIndex = start + pointAt(text, start).length;
    }
    return;
  }
  const first = words[0]!.toLowerCase();
  const starts = startsOf(seen, lower, first, open, words.length > 1);
  let pattern: RegExp | null = null;
  for (let next = starts.next(0); !next.done; ) {
    const start = next.value;
    let end = start + first.length;
    if (words.length > 1) {
      pattern ??= new RegExp(source, 'yiu');
      pattern.lastIndex = start;
      end = pattern.test(text) ? pattern.lastIndex : -1;
    } else if (!lower.startsWith(first, start)) end = -1;
    if (end !== -1 && edges(start, end)) {
      yield [start, end];
      next = starts.next(over ? start + pointAt(text, start).length : end);
    } else next = starts.next(start + (end === -1 ? 1 : pointAt(text, start).length));
  }
}
/** 1 for equal strings, 0 for strings with nothing in common, from the edit distance. */
export function likeness(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return 1 - row[b.length]! / Math.max(a.length, b.length);
}
/** At least `likeness(a, b)`, in time linear in their lengths: an edit changes the count of at most one character on each side, so the edit distance is at least
 *  the larger of the two sums of what one string has more of than the other. */
export function likenessAtMost(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const counts = new Map<number, number>();
  for (let i = 0; i < a.length; i++) counts.set(a.charCodeAt(i), (counts.get(a.charCodeAt(i)) ?? 0) + 1);
  for (let i = 0; i < b.length; i++) counts.set(b.charCodeAt(i), (counts.get(b.charCodeAt(i)) ?? 0) - 1);
  let more = 0;
  let fewer = 0;
  for (const count of counts.values()) {
    if (count > 0) more += count;
    else fewer -= count;
  }
  return 1 - Math.max(more, fewer) / Math.max(a.length, b.length);
}
const WORDS = (): RegExp => /[\p{L}\p{M}\p{N}'’]+/gu;
const wordsOf = (text: string): string[] => text.toLowerCase().match(WORDS()) ?? [];
/** The share of the words of the sentence (`words`, of a sentence `length` long) found in the text around the candidate. */
const sentenceScore = (text: string, start: number, end: number, length: number, words: readonly string[]): number => {
  if (words.length === 0) return 0;
  const near = new Set(wordsOf(text.slice(Math.max(0, start - length), end + length)));
  return words.filter((word) => near.has(word)).length / words.length;
};
/** The lowest score at which `findQuote` still places a mark. Below it, the page has changed too much and no place is better than a wrong one. */
export const QUOTE_THRESHOLD = 0.6;
const FORM_PENALTY = 0.9;
/** How many candidates, the best by `edgeMatch`, get the full score. A short word looked up on a long page can match thousands of times. */
const SHORTLIST = 16;

const SPACE = /\s/;
/** How many characters of `folded` match the text going away from `from` in direction `step`, a run of whitespace counting as one space. */
const edgeMatch = (text: string, from: number, step: 1 | -1, folded: string): number => {
  let i = step === 1 ? from : from - 1;
  let matched = 0;
  while (matched < folded.length && i >= 0 && i < text.length) {
    const want = folded[step === 1 ? matched : folded.length - 1 - matched]!;
    const have = text[i]!;
    if (SPACE.test(have)) {
      if (want !== ' ') break;
      while (i >= 0 && i < text.length && SPACE.test(text[i]!)) i += step;
    } else {
      if (have.toLowerCase() !== want) break;
      i += step;
    }
    matched++;
  }
  return matched;
};

/**
 * Finds the place of a lookup in `text`, as [start, end], or null. Every match of the quote, case and whitespace aside, is a candidate. It may cut a
 * word only where the saved quote did, so the quote "vote" does not match inside "votes". So is every
 * whole-word match of another form of the lemma. A candidate whose surroundings match the saved prefix and suffix exactly is the place. Otherwise the
 * candidates that match them furthest are scored by how much the text around them looks like the prefix and suffix, and how many words of the saved
 * sentence are near them. A candidate below `QUOTE_THRESHOLD` is never returned. Of places that are as good, the one nearest to `near` is it, or the first
 * one without it.
 */
export function findQuote(text: string, spot: Spot): [number, number] | null {
  return placeQuote(text, spot).at;
}
/** Where each place begins at which `text` holds the quote of `anchor`, whatever stands around it. */
export const copiesOf = (text: string, anchor: TextQuoteAnchor): number[] => [...quoteMatches(text, anchor.exact, openOf(anchor), true)].map(([start]) => start);
/** The words of a text, for `formsMayPlace`, read in steps. */
export function* wordSet(text: string): Steps<Set<string>> {
  const words = new Set<string>();
  let read = 0;
  for (const [word] of text.toLowerCase().matchAll(WORDS())) {
    words.add(word);
    if (++read % STEP === 0) yield;
  }
  return words;
}
/** Whether another form of the lemma could still place a lookup on a text whose words are `words`. A form's candidate scores at most `FORM_PENALTY` times
 *  0.6 for its prefix and suffix plus 0.4 for the share of the sentence's words near it, and no more of them can be near it than are in the whole text: with
 *  too few of them anywhere, no candidate reaches `QUOTE_THRESHOLD`, as in a frame that holds none of the page's sentences. */
export function formsMayPlace(words: ReadonlySet<string>, sentence: string): boolean {
  if (sentence.trim() === '') return true;
  const wanted = wordsOf(sentence);
  if (wanted.length === 0) return true;
  const share = wanted.filter((word) => words.has(word)).length / wanted.length;
  return FORM_PENALTY * (0.6 + 0.4 * share) >= QUOTE_THRESHOLD;
}
/** Whether the saved quote starts, and ends, inside a word. */
const openOf = ({ prefix, suffix }: TextQuoteAnchor): [boolean, boolean] => [isLetter(prefix.slice(-1)), isLetter(suffix.slice(0, 1))];
/** Whether `text` reads at `start` just as the anchor was saved, letter for letter, its prefix and suffix included. */
const standsThere = (text: string, { exact, prefix, suffix }: TextQuoteAnchor, start: number): boolean =>
  exact !== '' && start >= prefix.length && text.startsWith(prefix + exact + suffix, start - prefix.length);
/** `findQuote`, and whether the place is the saved quote with its saved prefix and suffix around it. Such a place is found before any other form of the lemma
 *  is tried, so the forms change nothing for it: a mark read without forms needs them only when `exact` is false. */
export function placeQuote(text: string, spot: Spot): { at: [number, number] | null; exact: boolean } {
  const { anchor, sentence, near } = spot;
  // Most often the text is as it was: no search is needed.
  if (near !== undefined && standsThere(text, anchor, near)) return { at: [near, near + anchor.exact.length], exact: true };
  const far = (start: number): number => (near === undefined ? start : Math.abs(start - near));
  const quotes: { quote: string; open: [boolean, boolean]; weight: number }[] = [
    { quote: anchor.exact, open: openOf(anchor), weight: 1 },
  ];
  const seen = new Set([fold(anchor.exact).trim()]);
  for (const form of spot.forms) {
    const folded = fold(form).trim();
    if (seen.has(folded)) continue;
    seen.add(folded);
    quotes.push({ quote: form, open: [false, false], weight: FORM_PENALTY });
  }
  const candidates: { start: number; end: number; weight: number; edge: number }[] = [];
  // Folded at the first match: in a frame, most lookups of the page have none.
  let sides: { prefix: string; suffix: string } | null = null;
  for (const { quote, open, weight } of quotes) {
    let same: [number, number] | null = null;
    for (const [start, end] of quoteMatches(text, quote, open, near !== undefined)) {
      sides ??= { prefix: fold(anchor.prefix).trimStart(), suffix: fold(anchor.suffix).trimEnd() };
      const { prefix, suffix } = sides;
      const edge = edgeMatch(text, start, -1, prefix) + edgeMatch(text, end, 1, suffix);
      if (weight === 1 && edge === prefix.length + suffix.length && (edge > 0 || sentence.trim() === '')) {
        // The places come in order: past `near`, none is nearer.
        if (same === null || far(start) < far(same[0])) same = [start, end];
        if (near === undefined || start >= near) break;
      } else if (same === null) candidates.push({ start, end, weight, edge });
    }
    if (same !== null) return { at: same, exact: true };
  }
  if (sides === null) return { at: null, exact: false };
  const { prefix, suffix } = sides;
  candidates.sort((a, b) => b.edge * b.weight - a.edge * a.weight || far(a.start) - far(b.start) || a.start - b.start);
  let best: [number, number] | null = null;
  let bestScore = QUOTE_THRESHOLD;
  const sentenceWords = sentence.trim() === '' ? null : wordsOf(sentence);
  for (const { start, end, weight } of candidates.slice(0, SHORTLIST)) {
    const inSentence = sentenceWords === null ? null : sentenceScore(text, start, end, sentence.length, sentenceWords);
    const before = fold(text.slice(Math.max(0, start - anchor.prefix.length * 2 - 8), start)).slice(-prefix.length);
    const after = fold(text.slice(end, end + anchor.suffix.length * 2 + 8)).slice(0, suffix.length);
    const scoreBy = (measure: (a: string, b: string) => number): number => {
      const sides = [prefix.trim() === '' ? null : measure(prefix, before), suffix.trim() === '' ? null : measure(suffix, after)].filter((one) => one !== null);
      const around = sides.length === 0 ? null : sides.reduce((sum, one) => sum + one, 0) / sides.length;
      const context = around === null ? inSentence ?? 1 : inSentence === null ? around : 0.6 * around + 0.4 * inSentence;
      return context * weight;
    };
    // The edit distances only when the bound says the candidate could still win: in a frame, most candidates are the word used elsewhere.
    const most = scoreBy(likenessAtMost);
    if (most < bestScore || (most === bestScore && best !== null)) continue;
    const score = scoreBy(likeness);
    if (score > bestScore || (best === null && score === bestScore)) {
      best = [start, end];
      bestScore = score;
    }
  }
  return { at: best, exact: false };
}
