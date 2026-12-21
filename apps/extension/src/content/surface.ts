import type { Capture, PageRef, TextQuoteAnchor } from '@meng/domain';
import { LIMITS, newLookupId } from '@meng/domain';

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
export function bringsText(record: MutationRecord): boolean {
  const hasLetters = (node: Node): boolean => {
    const element = node.nodeType === 1 ? node as Element : node.nodeType === 3 ? node.parentElement ?? record.target as Element : null;
    return element !== null && !SKIP.has(element.tagName.toUpperCase()) && /\p{L}/u.test(node.textContent ?? '');
  };
  return record.type === 'characterData' ? hasLetters(record.target) : [...record.addedNodes, ...record.removedNodes].some(hasLetters);
}
/** Linear in the size of the page: the pieces are joined once at the end. Reading the end of a string that grows by `+=` flattens it each time, which made long pages
 *  quadratic. `shadow` names the closed shadow roots of Meng's own that hold text to index, such as the text read in images: the page cannot reach them. */
export function indexText(root: Node, shadow?: (element: Element) => ShadowRoot | null): TextIndex {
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
  const visit = (node: Node, block: Node): void => {
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
      if (child.nodeType === 3) {
        if (lastBlock !== null && lastBlock !== block) brk();
        lastBlock = block;
        nodes.push(child as Text);
        starts.push(length);
        add((child as Text).data);
      } else if (child.nodeType === 1) {
        const tag = (child as Element).tagName.toUpperCase();
        if (SKIP.has(tag)) continue;
        if (tag === 'BR') {
          brk();
          continue;
        }
        const own = shadow?.(child as Element) ?? null;
        visit(own ?? child, BREAKS.test(tag) ? child : block);
      }
    }
  };
  visit(root, root);
  return { root, text: parts.join(''), nodes, starts };
}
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

const LETTER = /[\p{L}\p{M}'’-]/u;
const LATIN = /\p{Script=Latin}/u;
export const clip = (text: string, limit: number): string => (text.length <= limit ? text : text.slice(0, limit));
export const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

export function snap(text: string, start: number, end: number): [number, number] {
  let from = start;
  let to = end;
  while (from > 0 && LETTER.test(text[from - 1]!)) from--;
  while (to < text.length && LETTER.test(text[to]!)) to++;
  return [from, to];
}
const lettersIn = (text: string): number => text.match(/\p{L}/gu)?.length ?? 0;
/** One token that reads as a link, an e-mail address, a path or code, which people select to copy, not to learn. */
export const looksLikeCode = (text: string): boolean =>
  !/\s/.test(text) && (/^(https?:\/\/|www\.)/i.test(text) || /^[^@]+@[^@]+\.\p{L}{2,}$/u.test(text) || /[\\_{}<>=|`]|:\/\/|\(\)|\/[^/]*\//.test(text));
/** Whether the selection from `from` to `to`, its spaces trimmed, was most likely made by mistake: it holds no letter or digit (a double click on the space between
 *  two words, on a comma or on a blank line), or it is one letter dragged inside a longer word (a click whose mouse moved a little). */
export function stray(text: string, from: number, to: number): boolean {
  const own = text.slice(from, to);
  if (!/[\p{L}\p{N}]/u.test(own)) return true;
  if (lettersIn(own) !== 1 || /[^\p{L}\p{M}]/u.test(own)) return false;
  const [wordFrom, wordTo] = snap(text, from, to);
  return lettersIn(text.slice(wordFrom, wordTo)) > 1;
}
/** The part of `text` from `start` to `end` that a lookup takes, or null for a `stray` selection, one with no Latin letter, or a link, an e-mail address or code.
 *  With `snapToWord`, a selection that cuts a word grows to the whole word, but only from letters it holds itself, so a space never grows into the next word. */
export function pick(text: string, start: number, end: number, snapToWord: boolean): [number, number] | null {
  let from = start;
  let to = end;
  while (from < to && /\s/.test(text[from]!)) from++;
  while (to > from && /\s/.test(text[to - 1]!)) to--;
  if (stray(text, from, to) || !LATIN.test(text.slice(from, to))) return null;
  if (snapToWord) [from, to] = snap(text, from, to);
  return looksLikeCode(text.slice(from, to)) ? null : [from, to];
}
const CONTROL = 'button, select, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"]';
/** The page's own controls and notices: menus, lists of choices, tooltips, toolbars, combo boxes, and alerts and status lines such as "Conversation archived"
 *  (`floatingControlAt` catches the ones with no role). Their words are gone a moment later, so no lookup is made there, not even with Alt+M. The quick lookup
 *  box takes such a word. */
export const MENU = '[role="menu"], [role="menubar"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="listbox"], [role="option"], '
  + '[role="tooltip"], [role="toolbar"], [role="combobox"], [role="alert"], [role="status"]';
/** A dialog: its paragraphs are read (terms, a long warning) and look up, but its title and labels do not (`labelLike`). */
export const DIALOG = 'dialog, [role="dialog"], [role="alertdialog"]';
/** Longer than this, a "button" is a card that holds text to read, as some feeds wrap whole posts in one. */
const CONTROL_LABEL = 80;
/** The page's own open shadow root that holds `node` (a web component, the code editor of MDN's "Try it"), or null. Meng's own roots are closed. */
export const pageShadowOf = (node: Node): ShadowRoot | null => {
  const root = node.getRootNode();
  return root instanceof ShadowRoot && root.mode === 'open' && root.host.isConnected ? root : null;
};
/** How deep `selectedRange` follows shadow roots inside shadow roots. */
const SHADOW_DEPTH = 16;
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
/** Whether a selection that starts on `line`, inside a dialog when `inDialog`, is taken for the dialog's title, a label or a button, and not looked up. Text the
 *  user writes is never a label: the body of a mail composed in Gmail sits in a dialog, and its lines are short. */
export const dialogLabel = (inDialog: boolean, editable: boolean, line: string): boolean => inDialog && !editable && labelLike(line);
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
/** Whether a point lies on the text a double or triple click selected. Chrome answers a double click on a blank spot (the space between two words, the margin
 *  between paragraphs) with the word nearest to it, and the pointer then rests beside the selection, not on it. */
export function onSelection(rects: Iterable<{ left: number; right: number; top: number; bottom: number }>, x: number, y: number, slack = 1): boolean {
  for (const rect of rects) if (x >= rect.left - slack && x <= rect.right + slack && y >= rect.top - slack && y <= rect.bottom + slack) return true;
  return false;
}
/** Keys that move or grow a selection. Any other key, with Shift held to type a capital, leaves it where it was. */
export const movesSelection = (key: string): boolean => /^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(key);
/** The sentence of `text` that holds the characters from `start` to `end`, its spaces squashed. */
export const sentenceAround = (text: string, start: number, end: number): string => {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const opened = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '), before.lastIndexOf('\n'));
  const closes = after.search(/[.!?](\s|$)|\n/);
  return squash(text.slice(opened === -1 ? 0 : opened + 1, closes === -1 ? text.length : end + closes + 1));
};

/** Whether `text` is out of sight: not rendered, or inside a box shrunk to a pixel with its overflow cut, the way pages keep words for screen readers
 *  ("Message from …", "Edited"). Chrome lets a double click or a drag take such words, and the reader never saw them. */
export function hiddenAt(text: Text): boolean {
  const parent = text.parentElement;
  if (parent === null) return false;
  if (typeof parent.checkVisibility === 'function' && !parent.checkVisibility({ visibilityProperty: true })) return true;
  for (let element: Element | null = parent; element !== null && element !== document.body; element = element.parentElement) {
    const box = element.getBoundingClientRect();
    if ((box.width <= 1 || box.height <= 1) && getComputedStyle(element).overflow !== 'visible') return true;
  }
  return false;
}

/** Longer than this, a line is text to read, not a command, a label or a notice. */
const COMMAND_TEXT = 60;
/** Longer than this, a floating layer holds content (a card, a dialog with a story), not a menu. */
const LAYER_TEXT = 400;
const lineFits = (line: string): boolean => squash(line).length <= COMMAND_TEXT;
/** Longer than this, a fixed layer nobody clicks is a small window (a chat box), not a toast. */
const NOTICE_TEXT = 160;
/** Whether a line whose text is `item`, inside a floating layer whose text, line by line as `indexText` breaks it, is `layer`, reads as one command of a menu or
 *  a toast: short, in a short layer where every line is short too. A card with a link over a paragraph is not a menu. `layer` is null when no layer floats.
 *  A line nobody clicks counts only in a `notice` layer (fixed to the window, with no field to type in) of a toast's length, since short captions, labels and
 *  the first lines of a chat window float too. */
export const commandLike = (item: string, clickable: boolean, layer: string | null, notice = false): boolean =>
  (clickable || notice) && layer !== null && lineFits(item) && squash(layer).length <= (clickable ? LAYER_TEXT : NOTICE_TEXT) && layer.split('\n').every(lineFits);
/** Whether `line`, the line of a dialog that holds the word, is a title, a label or a button rather than a sentence: short, with no full stop at its end. */
export const labelLike = (line: string): boolean => lineFits(line) && !/[.!?…]["'”’)]*$/u.test(squash(line));
/** The line of `text` that holds the character at `at`. */
export const lineAround = (text: string, at: number): string => {
  const end = text.indexOf('\n', at);
  return text.slice(text.lastIndexOf('\n', at - 1) + 1, end === -1 ? text.length : end);
};
/** A menu built of plain `div`s, with no `role` (`MENU` catches the others), or a toast: a short line inside a short layer that floats over the page, clicked
 *  (position absolute or fixed) or not (position fixed, as toasts and popovers are). Video captions float too, and a layer near a `video` is a player's, never a
 *  menu here. */
export function floatingControlAt(text: Text): boolean {
  const item = text.parentElement;
  if (item === null) return false;
  const clickable = getComputedStyle(item).cursor === 'pointer';
  for (let element: Element | null = item; element !== null && element !== document.body; element = element.parentElement) {
    const position = getComputedStyle(element).position;
    if (position !== 'absolute' && position !== 'fixed') continue;
    if (!clickable && position !== 'fixed') return false;
    for (let near = element.parentElement, up = 0; near !== null && up < 3; near = near.parentElement, up++) if (near.querySelector('video') !== null) return false;
    if ((element.textContent ?? '').length > LAYER_TEXT * 2) return false;
    const notice = position === 'fixed' && element.querySelector('input, textarea, [contenteditable]') === null;
    return commandLike(item.textContent ?? '', clickable, indexText(element).text, notice);
  }
  return false;
}

/** With `version`, the caller says when the text under `root` changed, and the surface watches nothing itself. */
/** `dirty` says that text the observer cannot see changed: the text of a closed shadow root that `shadow` names. */
export function textSurface(
  root: () => Element,
  page: () => PageRef,
  options: { snapToWord: () => boolean; changed?: (records: MutationRecord[]) => void; version?: () => number; shadow?: (element: Element) => ShadowRoot | null },
): Surface & { index(): TextIndex; dirty(): void } {
  let cached: { root: Element; index: TextIndex; version: number } | null = null;
  let version = 0;
  const current = options.version ?? (() => version);
  if (options.version === undefined) {
    new MutationObserver((records) => {
      version++;
      options.changed?.(records);
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }
  const index = (): TextIndex => {
    const at = root();
    if (cached === null || cached.root !== at || cached.version !== current()) cached = { root: at, index: indexText(at, options.shadow), version: current() };
    return cached.index;
  };
  return {
    pageRef: page,
    index,
    dirty: () => { version++; },
    captureSelection(range) {
      const field = document.activeElement;
      if (field instanceof HTMLInputElement && field.type === 'password') return null;
      // A selection in an open shadow root of the page is read in that root, which the page's index does not walk into.
      const shadowRoot = pageShadowOf(range.commonAncestorContainer);
      const all = shadowRoot === null ? index() : indexText(shadowRoot);
      const start = offsetOf(all, range.startContainer, range.startOffset);
      const end = offsetOf(all, range.endContainer, range.endOffset);
      if (start === null || end === null || end <= start) return null;
      const picked = pick(all.text, start, end, options.snapToWord());
      if (picked === null) return null;
      const [from, to] = picked;
      const text = all.text.slice(from, to).trim();
      if (text.length > LIMITS.text) return null;
      // The sentence is read around the first letter taken, not around the start of the range: a selection dragged from the end of one line starts in that
      // line's block, and its word then got the sentence of the line above.
      const first = nodeAt(all, from, false);
      if (first === null || hiddenAt(first[0]) || first[0].parentElement?.closest(MENU) != null || floatingControlAt(first[0])) return null;
      const parent = first[0].parentElement;
      if (dialogLabel(parent?.closest(DIALOG) != null, parent?.isContentEditable === true, lineAround(all.text, from))) return null;
      let block: Element | null = first[0].parentElement;
      while (block !== null && !BLOCK.test(block.tagName.toUpperCase())) block = block.parentElement;
      const blockIndex = block === null ? null : indexText(block);
      const inBlock = blockIndex === null ? null : offsetOf(blockIndex, first[0], first[1]);
      const paragraphText = blockIndex?.text ?? all.text;
      const local = inBlock ?? from;
      const at = Date.now();
      const ref = page();
      return {
        id: newLookupId(at as never), text,
        context: {
          sentence: clip(sentenceAround(paragraphText, local, local + (to - from)), LIMITS.sentence),
          paragraph: clip(squash(paragraphText), LIMITS.paragraph),
          before: squash(all.text.slice(Math.max(0, from - LIMITS.neighbor), from)).slice(-LIMITS.neighbor),
          after: clip(squash(all.text.slice(to, to + LIMITS.neighbor)), LIMITS.neighbor),
        },
        page: ref.kind === 'web' ? { ...ref, url: clip(ref.url, LIMITS.url), title: clip(ref.title, LIMITS.title) } : { ...ref, title: clip(ref.title, LIMITS.title) },
        anchor: { exact: all.text.slice(from, to), prefix: all.text.slice(Math.max(0, from - LIMITS.anchorContext), from), suffix: all.text.slice(to, to + LIMITS.anchorContext) },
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

/** What `locate` looks for: the anchor saved at lookup time, the sentence around it, and the other surface forms of its lemma (empty in passage mode). */
export interface Spot { anchor: TextQuoteAnchor; sentence: string; forms: readonly string[] }

const fold = (text: string): string => text.replace(/\s+/g, ' ').toLowerCase();
const LETTER_AT_EDGE = /[\p{L}\p{M}]/u;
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
const FOLDS_APART = /[\u00b5\u0130\u017f\u0345\u03a3\u03c2\u03d0\u03d1\u03d5\u03d6\u03f0\u03f1\u03f5\u1c80-\u1c88\u1e9b\u1fbe]/u;
const LETTERS = /[\p{L}\p{M}]+/gu;
const LEAD = /^[\p{L}\p{M}]+/u;
/** After this many quotes searched in one text, the text gets an index of its words: a page draws all its lookups in one text. */
const INDEX_AFTER = 16;
/** The text searched last: in lower case, or null when it holds a letter of `FOLDS_APART`; how many quotes were searched in it; and, after `INDEX_AFTER`,
 *  where each run of letters (a word) starts, by its lower case. */
let searched: { text: string; lower: string | null; count: number; words: Map<string, number[]> | null } | null = null;
const searchIn = (text: string): NonNullable<typeof searched> => {
  if (searched?.text !== text) {
    const lower = text.toLowerCase();
    searched = { text, lower: lower.length === text.length && !FOLDS_APART.test(text) ? lower : null, count: 0, words: null };
  }
  if (++searched.count > INDEX_AFTER && searched.words === null && searched.lower !== null) {
    const words = new Map<string, number[]>();
    for (const run of searched.lower.matchAll(LETTERS)) {
      const starts = words.get(run[0]);
      if (starts === undefined) words.set(run[0], [run.index]);
      else starts.push(run.index);
    }
    searched.words = words;
  }
  return searched;
};
/** Where a match of a quote whose first word is `first` (lower case) can start, from `from` on, in order. A match that may not start inside a word starts
 *  where a run of letters does, and that run is the letters `first` starts with: all of `first` when the quote goes on after it or may not end inside a word.
 *  Otherwise every place `first` stands. */
function* startsOf(seen: NonNullable<typeof searched>, lower: string, first: string, open: [boolean, boolean], more: boolean): Generator<number, void, number> {
  const lead = LEAD.exec(first)?.[0] ?? '';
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
 *  A text or a quote with a letter of `FOLDS_APART` is scanned with the pattern alone. */
function* quoteMatches(text: string, quote: string, open: [boolean, boolean]): Generator<[number, number]> {
  const words = quote.trim().split(/\s+/).filter((part) => part !== '');
  if (words.length === 0) return;
  const source = words.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const edges = (start: number, end: number): boolean =>
    (open[0] || !LETTER_AT_EDGE.test(pointBefore(text, start))) && (open[1] || !LETTER_AT_EDGE.test(pointAt(text, end)));
  const seen = searchIn(text);
  const { lower } = seen;
  if (lower === null || FOLDS_APART.test(quote)) {
    const pattern = new RegExp(source, 'giu');
    for (let found = pattern.exec(text); found !== null; found = pattern.exec(text)) {
      const start = found.index;
      const end = start + found[0].length;
      if (edges(start, end)) yield [start, end];
      else pattern.lastIndex = start + pointAt(text, start).length;
    }
    return;
  }
  const starts = startsOf(seen, lower, words[0]!.toLowerCase(), open, words.length > 1);
  let pattern: RegExp | null = null;
  for (let next = starts.next(0); !next.done; ) {
    const start = next.value;
    pattern ??= new RegExp(source, 'yiu');
    pattern.lastIndex = start;
    const found = pattern.exec(text);
    const end = found === null ? -1 : start + found[0].length;
    if (found !== null && edges(start, end)) {
      yield [start, end];
      next = starts.next(end);
    } else next = starts.next(start + (found === null ? 1 : pointAt(text, start).length));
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
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{M}\p{N}'’]+/gu) ?? [];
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
 * sentence are near them. A candidate below `QUOTE_THRESHOLD` is never returned.
 */
export function findQuote(text: string, spot: Spot): [number, number] | null {
  return placeQuote(text, spot).at;
}
/** The words of a text, for `formsMayPlace`. */
export const wordSet = (text: string): Set<string> => new Set(wordsOf(text));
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
/** `findQuote`, and whether the place is the saved quote with its saved prefix and suffix around it. Such a place is found before any other form of the lemma
 *  is tried, so the forms change nothing for it: a mark read without forms needs them only when `exact` is false. */
export function placeQuote(text: string, spot: Spot): { at: [number, number] | null; exact: boolean } {
  const { anchor, sentence } = spot;
  const quotes: { quote: string; open: [boolean, boolean]; weight: number }[] = [
    { quote: anchor.exact, open: [LETTER_AT_EDGE.test(anchor.prefix.slice(-1)), LETTER_AT_EDGE.test(anchor.suffix.slice(0, 1))], weight: 1 },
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
    for (const [start, end] of quoteMatches(text, quote, open)) {
      sides ??= { prefix: fold(anchor.prefix).trimStart(), suffix: fold(anchor.suffix).trimEnd() };
      const { prefix, suffix } = sides;
      const edge = edgeMatch(text, start, -1, prefix) + edgeMatch(text, end, 1, suffix);
      if (weight === 1 && edge === prefix.length + suffix.length && (edge > 0 || sentence.trim() === '')) return { at: [start, end], exact: true };
      candidates.push({ start, end, weight, edge });
    }
  }
  if (sides === null) return { at: null, exact: false };
  const { prefix, suffix } = sides;
  candidates.sort((a, b) => b.edge * b.weight - a.edge * a.weight || a.start - b.start);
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
