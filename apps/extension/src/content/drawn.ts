import { LIMITS } from '@meng/domain';
import { PART } from './sentence.ts';
import { INK, masked } from './words.ts';

/** A text to take a lookup from, and the selection in it. */
export interface Reading {
  text: string;
  start: number;
  end: number;
  /** The paragraph around the selection, or the paragraphs it runs over. */
  bounds: [number, number];
  /** Whether the lines of `text` are lines of code, each a sentence of its own. */
  code: boolean;
  /** Where the characters from `from` to `to` stand on the page. */
  place(from: number, to: number): { start: [Text, number]; end: [Text, number] };
}

/** One text node, the part of it that is read, and how it joins the text before it. */
interface Piece {
  node: Text;
  from: number;
  to: number;
  join: string;
  /** The page shows this text and keeps it from being selected: it is read only inside a sentence, as the name in "Ask @Linh whether …". */
  aside: boolean;
}
type Shows = 'no' | 'aside' | 'yes';
type Flow = 'none' | 'inline' | 'chip' | 'block';
/** What one capture learned of the elements it passed: each is measured once. */
interface Look {
  /** Reads text that is laid unseen or that cannot be selected, on a page where nothing of the selection is plain text. */
  loose: boolean;
  styles: Map<Element, CSSStyleDeclaration>;
  shows: Map<Element, Shows>;
  drawn: Map<Element, boolean>;
  cuts: Map<Element, boolean>;
  flows: Map<Element, Flow>;
  outside: Map<Element, 'never' | 'above' | 'no'>;
  breaks: Map<Element, string>;
  seen: Set<Element>;
  lines: Map<Element, boolean>;
  /** The note marks left out. */
  notes: Text[];
}

const NEVER = /^(script|style|noscript|textarea|input|select|option|template|svg|meng-root)$/i;
/** Meng's own subtitles keep every sentence of the video in the page and show one: the others are its context. */
const TRANSCRIPT = '.meng-yt-s';
/** Characters the reader does not see: soft hyphens, zero-width marks, and the private letters icon fonts draw. */
const UNSEEN = /[\u00ad\u200b-\u200d\u2060\ufeff\ue000-\uf8ff\u{f0000}-\u{10ffff}]/u;
/** How far around the selection its own block is read, and the blocks beside it. */
const NEAR = 2_100;
const BESIDE = LIMITS.neighbor + 50;
/** How many text nodes one capture may pass on each side, and inside the selection. */
const NODES = 1_500;
const SELECTED = 12_000;

/** `get(element)`, worked out once in a capture. */
function once<T>(known: Map<Element, T>, element: Element, get: () => T): T {
  let value = known.get(element);
  if (value === undefined) known.set(element, value = get());
  return value;
}
const styleOf = (look: Look, element: Element): CSSStyleDeclaration => once(look.styles, element, () => getComputedStyle(element));
let ruler: Range | null = null;
/** The one range that measures: a range left on the page costs it a little at each change. */
const measuring = (): Range => (ruler ??= document.createRange());
const rectOf = (node: Text, from: number, to: number): DOMRect => {
  const measure = measuring();
  measure.setStart(node, from);
  measure.setEnd(node, to);
  return measure.getBoundingClientRect();
};

/** Whether `element` or a box it sits in is shrunk to a pixel with the rest cut off, the way pages keep words for screen readers ("Message from …"). A box is
 *  cut only by those it is placed in: a fixed one by none, an absolute one by the nearest that is placed itself. */
const cutOff = (look: Look, element: Element | null): boolean => element !== null && element !== document.body && once(look.cuts, element, () => {
  const style = styleOf(look, element);
  if (/^(inline|contents)$/.test(style.display)) return cutOff(look, element.parentElement);
  const box = style.overflow === 'visible' ? null : element.getBoundingClientRect();
  const { position } = style;
  if ((box !== null && (box.width <= 1 || box.height <= 1)) || /^(inset\(50%|circle\(0)/.test(style.clipPath)
    || (position === 'absolute' && /^rect\((0px|1px),? \1,? \1,? \1\)$/.test(style.clip))) return true;
  if (position === 'fixed') return false;
  let holder = element.parentElement;
  if (position === 'absolute') while (holder !== null && styleOf(look, holder).position === 'static') holder = holder.parentElement;
  return cutOff(look, holder);
});
/** Whether `element` stands in one whose text is never read, or in the reading set above a word (`ruby`). */
const outsideOf = (look: Look, element: Element): 'never' | 'above' | 'no' => once(look.outside, element, () => {
  const over = element.parentElement === null ? 'no' : outsideOf(look, element.parentElement);
  return over !== 'no' ? over : NEVER.test(element.tagName) ? 'never' : /^r[tp]$/i.test(element.tagName) ? 'above' : 'no';
});
/** Whether the page draws `element`. One with `display: contents` has no box, and its text shows as that of the element around it. */
const rendered = (look: Look, element: Element): boolean => once(look.drawn, element, () => {
  const style = styleOf(look, element);
  if (style.contentVisibility === 'hidden') return false;
  if (element.checkVisibility({ opacityProperty: !look.loose, visibilityProperty: true })) return true;
  return style.display === 'contents' && style.visibility === 'visible' && element.parentElement !== null && rendered(look, element.parentElement);
});
/** Whether the page shows the text of `element`, and lets the reader select it. The reading set above a word is not part of its line. */
const showsOf = (look: Look, element: Element): Shows => once(look.shows, element, () => {
  const style = styleOf(look, element);
  const outside = outsideOf(look, element);
  if (outside === 'never' || !/^(none)?$/.test(style.getPropertyValue('-webkit-text-security'))) return 'no';
  if ((!rendered(look, element) || cutOff(look, element)) && element.closest(TRANSCRIPT) === null) return 'no';
  if (look.loose) return 'yes';
  if (outside === 'above') return 'no';
  if (style.userSelect !== 'none') return 'yes';
  return element.closest('button, [role="button"], [aria-hidden="true"]') === null ? 'aside' : 'no';
});
/** Whether `name` stands alone in the element that gives `element` its font, as the name of an icon does. */
function alone(look: Look, element: Element, name: string): boolean {
  const { fontFamily } = styleOf(look, element);
  for (let over: Element | null = element; over !== null && styleOf(look, over).fontFamily === fontFamily; over = over.parentElement) {
    if (over.textContent.trim() !== name) return false;
  }
  return true;
}
/** Whether the letters of `node` take room on the page: not squeezed to nothing, not pushed off its edge, and not an icon drawn from the letters of its name.
 *  The texts of one box stand together, so one of them on the page answers for the rest. */
function inked(look: Look, { node, from, to }: Piece): boolean {
  const parent = node.parentElement;
  if (parent === null || !/\S/.test(node.data.slice(from, to))) return true;
  const style = styleOf(look, parent);
  const size = parseFloat(style.fontSize);
  if (size === 0) return false;
  let holder = parent;
  while (holder.parentElement !== null && styleOf(look, holder).display === 'inline' && styleOf(look, holder).position === 'static') holder = holder.parentElement;
  const name = node.data.trim();
  const icon = /^[a-z][a-z0-9_]{3,}$/.test(name) && alone(look, parent, name);
  if (look.seen.has(holder) && !icon) return true;
  const box = rectOf(node, from, to);
  if (box.width === 0 || box.height === 0) return parent.closest(TRANSCRIPT) !== null;
  if (look.loose) return true;
  let [right, bottom] = [box.right + window.scrollX, box.bottom + window.scrollY];
  if (right <= 0 || bottom <= 0) {
    // Text scrolled out of a box of its own is still on the page.
    for (let element: Element | null = parent; element !== null && element !== document.documentElement; element = element.parentElement) {
      right += element.scrollLeft;
      bottom += element.scrollTop;
    }
    if (right <= 0 || bottom <= 0) return false;
  }
  if (icon && style.writingMode.startsWith('horizontal') && box.width <= size * 1.6 && box.width < size * (0.1 + 0.16 * name.length) && measuring().getClientRects().length === 1) return false;
  look.seen.add(holder);
  return true;
}
/** How many characters of `piece` a reading holds: the spaces of the HTML's own lines are one. */
const lengthOf = ({ node, from, to }: Piece): number => node.data.slice(from, to).replace(/\s+/g, ' ').length;
const readable = (look: Look, piece: Piece): boolean => {
  const parent = piece.node.parentElement;
  const shows = parent === null ? 'yes' : showsOf(look, parent);
  piece.aside = shows === 'aside';
  if (shows === 'no' || !inked(look, piece)) return false;
  if (!isNote(look, piece.node)) return true;
  look.notes.push(piece.node);
  return false;
};

/** Elements of a line that a page may still show as blocks, such as a formula set in the middle of a sentence. The words around decide if the sentence goes on. */
const IN_LINE = /^(A|B|CITE|CODE|EM|FONT|I|LABEL|MARK|MATH|SMALL|SPAN|STRONG|SUB|SUP|U)$/i;
const LIST_ITEM = /^(P|LI|TD|TH|DD|DT|H[1-6]|BLOCKQUOTE|PRE)$/;
/** How `element` sits in the text around it: in the line, as a box in the line (a chip: what is in it does not break the line around it), or as a block. */
const flowOf = (look: Look, element: Element): Flow => once(look.flows, element, () => {
  const { display } = styleOf(look, element);
  if (display === 'none') return 'none';
  if (/^(inline|contents|ruby.*|.*math)$/.test(display)) return 'inline';
  return !display.startsWith('inline-') || LIST_ITEM.test(element.tagName) || tall(look, element) ? 'block' : 'chip';
});
/** Whether a box in the line holds several lines of text of its own, such as the columns of a page set side by side. */
function tall(look: Look, element: Element): boolean {
  if (element.tagName !== 'DIV' && ![...element.children].some((child) => /^(block|flex|grid|table|list-item)$/.test(styleOf(look, child).display))) return false;
  const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, (node) => (/\S/.test((node as Text).data) ? 1 : 3));
  const first = texts.nextNode() as Text | null;
  if (first === null) return false;
  const measure = measuring();
  measure.selectNodeContents(element);
  return measure.getBoundingClientRect().height > rectOf(first, 0, first.data.length).height * 1.8 || first.data.trim().length > 120;
}
const outOfFlow = (look: Look, element: Element): boolean => /^(absolute|fixed)$/.test(styleOf(look, element).position);

const CAPITAL = /^\s*["“‘]?[A-Z\x10\x15]\x19?\s*$/;
const breakOf = (look: Look, element: Element): string =>
  (IN_LINE.test(element.tagName) && element.parentElement !== null && !/flex|grid/.test(styleOf(look, element.parentElement).display) ? '\n' : PART);
const stronger = (a: string, b: string): string => (a === PART || b === PART ? PART : a || b);
/** How an element between two texts, with none of the reading in it, breaks the line: not at all, as `br` does, or as a block does. */
const breaksOf = (look: Look, element: Element): string => once(look.breaks, element, () => {
  const flow = flowOf(look, element);
  if (element.tagName === 'BR') return flow === 'none' ? '' : '\n';
  if (flow === 'none' || flow === 'chip' || NEVER.test(element.tagName) || outOfFlow(look, element) || styleOf(look, element).float !== 'none') return '';
  return flow === 'block' ? breakOf(look, element) : [...element.children].reduce((all, child) => stronger(all, breaksOf(look, child)), '');
});
/** The box in the line that holds `node`, when it is drawn as a box of its own: a tag, a key. */
const tagOf = (look: Look, node: Text, common: Node): Element | null => {
  for (let element = node.parentElement; element !== null && element !== common; element = element.parentElement) {
    if (flowOf(look, element) === 'chip' && parseFloat(styleOf(look, element).paddingLeft) > 0) return element;
  }
  return null;
};
/** How `next` joins `last`, the text before it: '' when the page draws them as one, a space, a new line in the same block, or `PART`. `spaced` says that a white
 *  space stands between them in the page, which needs no measuring. */
function joinOf(look: Look, last: Text, next: Text, spaced = false): string {
  if (last.nextSibling === next) return '';
  let common: Node = last.parentNode!;
  while (!common.contains(next)) common = common.parentNode!;
  let boxed = false;
  let line = '';
  let breaks = 0;
  for (const side of [last, next]) {
    let broken = '';
    let near: Node = side;
    /** What stands beside the way up from the text to the element that holds both. */
    const pass = (): void => {
      for (let beside = side === last ? near.nextSibling : near.previousSibling; beside !== null && !beside.contains(side === last ? next : last); beside = side === last ? beside.nextSibling : beside.previousSibling) {
        if (beside.nodeType !== 1) continue;
        broken = stronger(broken, breaksOf(look, beside as Element));
        if ((beside as Element).tagName === 'BR') breaks++;
      }
    };
    for (let element = side.parentElement; element !== null && element !== common; element = element.parentElement) {
      if (side === last && styleOf(look, element).float !== 'none' && CAPITAL.test(masked(element.textContent))) return '';
      pass();
      const flow = flowOf(look, element);
      if (flow === 'chip') [boxed, broken] = [true, ''];
      else if (flow !== 'inline') broken = stronger(broken, breakOf(look, element));
      near = element;
    }
    if (side === last) pass();
    line = stronger(line, broken);
  }
  if (line !== '') return line === '\n' && breaks > 1 ? '\n\n' : line;
  if (boxed && tagOf(look, last, common) !== null && tagOf(look, next, common) !== null) return '\n';
  if (spaced || /\s$/.test(last.data) || /^\s/.test(next.data)) return '';
  if (last.parentElement?.closest('del') !== next.parentElement?.closest('del') && next.parentElement?.closest('ins') !== null) return ' ';
  return gapOf(look, last, next, common, boxed);
}
/** The space the page draws between two texts with no space of their own: one word may run over a link or a bold letter, and two words may stand in two boxes. */
function gapOf(look: Look, last: Text, next: Text, common: Node, boxed: boolean): string {
  const end = last.data.length;
  const a = rectOf(last, Math.max(0, end - (/[\udc00-\udfff]$/.test(last.data) ? 2 : 1)), end);
  const b = rectOf(next, 0, /^[\ud800-\udbff]/.test(next.data) ? 2 : 1);
  if (a.width === 0 || b.width === 0) return '';
  const [before, after] = [styleOf(look, last.parentElement!), styleOf(look, next.parentElement!)];
  if (!before.writingMode.startsWith('horizontal')) return '';
  const size = parseFloat(before.fontSize);
  // A capital set much larger than the letters after it is the first letter of their word.
  if (CAPITAL.test(masked(last.data)) && size >= parseFloat(after.fontSize) * 1.5 && /^[A-Za-z\x10-\x15]/.test(masked(next.data))) return '';
  if (b.top >= a.bottom - a.height / 2 || b.bottom <= a.top) return boxed ? ' ' : '';
  let gap = b.left - a.right;
  // The padding of a box around bare text, as of `code`, is not a space: "<code>map</code>s".
  if (!boxed && (last.parentNode === common || next.parentNode === common)) {
    for (const [side, edge] of [[last, 'Right'], [next, 'Left']] as const) {
      for (let element = side.parentElement; element !== null && element !== common; element = element.parentElement) {
        const style = styleOf(look, element);
        gap -= parseFloat(style[`padding${edge}`]) + parseFloat(style[`border${edge}Width`]);
      }
    }
  }
  return gap <= Math.min(size, parseFloat(after.fontSize)) * 0.14 || /^[.,;:!?)\]}’”]/.test(next.data) || /[([{“‘]$/.test(last.data) ? '' : ' ';
}

const NOTE = /^(?:\[(?:[A-Za-z\x10-\x15\d ,–-]\x19?){1,18}\]|[\d,–\-\s*†‡§]{1,9}|[a-z])$/;
/** Whether `node` is a note mark: raised, short, and a link or in brackets, or after a word. The 2 of m² and the 6 of 10⁶ are none. */
function isNote(look: Look, node: Text): boolean {
  const own = node.data.trim();
  if (own.length > 20 || !/^(?:[^A-Za-z\x10-\x15]+|[a-z\x11\x14]\x19?|\[.*|note \d+)$/.test(masked(own))) return false;
  const link = /^([#¶§]|\d{1,3})$/.test(own) ? node.parentElement?.closest('a') ?? null : null;
  // The mark a heading links to itself with, and a number linked right after a word or its stop.
  if (link !== null && link.textContent.trim() === own && (!/\d/.test(own) || /[A-Za-z\x10-\x15\x19.!?”"]$/.test(masked(link.previousSibling?.textContent ?? '')))) return true;
  let raised = node.parentElement;
  for (let up = 0; raised !== null && raised.tagName !== 'SUP' && styleOf(look, raised).verticalAlign !== 'super'; raised = raised.parentElement) {
    if (++up > 3 || flowOf(look, raised) === 'block') return false;
  }
  if (raised === null) return false;
  const all = raised.textContent.trim();
  if (!NOTE.test(masked(all))) return false;
  return all.startsWith('[') || raised.querySelector('a') !== null || raised.closest('a') !== null
    || /(?:(?:[A-Za-z\x10-\x15]\x19?){3}[.,;:!?"'”’)]*|[.!?]["”’)]*)$/.test(masked((raised.previousSibling?.textContent ?? '').trimEnd()));
}

const keepsLines = (look: Look, { parentElement }: Text): boolean => parentElement !== null
  && once(look.lines, parentElement, () => /^(preserve|preserve-breaks|break-spaces)$/.test(styleOf(look, parentElement).getPropertyValue('white-space-collapse')));
/** The first text node at or after a boundary point, and the offset in it. */
function firstText(walker: TreeWalker, container: Node, offset: number): [Text, number] | null {
  if (container.nodeType === 3) return [container as Text, offset];
  let node: Node | null = container.childNodes[offset] ?? null;
  for (let up: Node | null = container; node === null && up !== null && up !== walker.root; up = up.parentNode) node = up.nextSibling;
  if (node === null) return null;
  walker.currentNode = node;
  const text = (node.nodeType === 3 ? node : walker.nextNode()) as Text | null;
  return text === null ? null : [text, 0];
}

/** Settles the texts that are not plainly part of the line: one the reader cannot select stays only where the line runs through it, and one that floats beside
 *  the line (a pull quote, a tooltip) goes when the line runs on past it. */
function settle(look: Look, pieces: Piece[], opens: Piece, inky: (piece: Piece) => boolean): Piece[] {
  const known = new Map<Element, Element | null>();
  const floats = (element: Element | null): Element | null => (element === null ? null : once(known, element, () => {
    if (element.contains(opens.node)) return null;
    return outOfFlow(look, element) || styleOf(look, element).float !== 'none' ? element : floats(element.parentElement);
  }));
  const inLine = (join: string): boolean => join === '' || join === ' ';
  const out: Piece[] = [];
  let last: Piece | null = null;
  for (let at = 0; at < pieces.length; at++) {
    const piece = pieces[at]!;
    if (!inky(piece)) {
      out.push(piece);
      continue;
    }
    if (piece.aside) {
      const next = pieces.slice(at + 1).find((one) => inky(one) && !one.aside);
      if (last === null || next === undefined || !inLine(joinOf(look, last.node, piece.node)) || !inLine(joinOf(look, piece.node, next.node))) continue;
      piece.join = joinOf(look, last.node, piece.node);
      next.join = joinOf(look, piece.node, next.node);
    } else if (!inLine(piece.join) && last !== null) {
      const beside = floats(piece.node.parentElement);
      const past = beside === null ? undefined : pieces.slice(at + 1).find((one) => inky(one) && !beside.contains(one.node));
      if (past !== undefined && inLine(joinOf(look, last.node, past.node))) {
        past.join = joinOf(look, last.node, past.node);
        at = pieces.indexOf(past) - 1;
        continue;
      }
    }
    out.push(piece);
    last = piece;
  }
  return out;
}

/** The text of the page around `range` as the reader sees it, with the way back to the page: what is drawn and can be selected, a space where one is drawn,
 *  a new line where the page breaks one, `PART` between blocks. The page's index (`indexText`) stays the raw text of the HTML, in which saved places are
 *  found again. Null when the reader sees nothing of the selection, or it is longer than `LIMITS.text`. A page may lay its text unseen over a picture of it, and
 *  a selection of such text is read all the same, unless the caller asks for text that is seen (`seen`). */
export function readPage(range: Range, root: Node, seen = false): Reading | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const first = firstText(walker, range.startContainer, range.startOffset);
  if (first === null) return null;
  // The first text the selection does not reach. Comparing each text with the range would count its siblings each time.
  const past = range.endContainer.nodeType === 3 ? null : firstText(walker, range.endContainer, range.endOffset)?.[0] ?? null;
  const chosen: Piece[] = [];
  walker.currentNode = first[0];
  for (let node: Text | null = first[0]; node !== null && node !== past; node = walker.nextNode() as Text | null) {
    const piece: Piece = { node, from: node === first[0] ? first[1] : 0, to: node === range.endContainer ? range.endOffset : node.data.length, join: '', aside: false };
    if (piece.from < piece.to) chosen.push(piece);
    if (chosen.length > SELECTED) return null;
    if (node === range.endContainer) break;
  }
  const look: Look = {
    loose: false, styles: new Map(), shows: new Map(), drawn: new Map(), cuts: new Map(), flows: new Map(), outside: new Map(), breaks: new Map(), seen: new Set(), lines: new Map(), notes: [],
  };
  const ink = (piece: Piece): boolean => INK.test(masked(piece.node.data.slice(piece.from, piece.to)));
  const take = (): Piece[] | null => {
    const kept: Piece[] = [];
    let length = 0;
    /** Text that cannot be selected counts too, against a wider limit: `settle` looks at each piece from each other one. */
    let every = 0;
    for (const piece of chosen) {
      if (!readable(look, piece)) continue;
      kept.push(piece);
      const own = lengthOf(piece);
      if ((every += own) > LIMITS.text * 3 || (!piece.aside && (length += own) > LIMITS.text * 1.5)) return null;
    }
    return kept;
  };
  let taken = take();
  if (taken !== null && !taken.some((piece) => ink(piece) && !piece.aside)) {
    if (seen) return null;
    Object.assign(look, { loose: true, shows: new Map(), drawn: new Map() });
    taken = take();
  }
  if (taken === null) return null;
  const inky = (piece: Piece): boolean => /\S/.test(piece.node.data.slice(piece.from, piece.to));
  const plain = (piece: Piece): boolean => inky(piece) && !piece.aside;
  while (taken.length > 0 && !plain(taken[0]!)) taken.shift();
  while (taken.length > 0 && !plain(taken.at(-1)!)) taken.pop();
  const opens = taken[0];
  const closes = taken.at(-1);
  if (opens === undefined || closes === undefined) return null;
  const [from, to] = [opens.from, closes.to];

  // The rest of the first and the last node belongs to the reading too, as far as a sentence or a paragraph can reach.
  const pieces = taken.map((piece) => ({ ...piece, from: 0, to: piece.node.data.length }));
  pieces[0]!.from = Math.max(0, from - NEAR);
  pieces.at(-1)!.to = Math.min(closes.node.data.length, to + NEAR);
  /** Reads on from the selection, one way, until the block and what stands beside it are long enough. */
  const walk = (step: 1 | -1): void => {
    const edge = step === 1 ? pieces.at(-1)! : pieces[0]!;
    walker.currentNode = edge.node;
    let near = edge;
    let length = step === 1 ? edge.to - to : from - edge.from;
    let parted = false;
    let spaced = false;
    for (let passed = 0; passed < NODES && length < (parted ? BESIDE : NEAR); passed++) {
      const node = (step === 1 ? walker.nextNode() : walker.previousNode()) as Text | null;
      if (node === null) return;
      const size = node.data.length;
      const piece: Piece = { node, from: step === 1 ? 0 : Math.max(0, size - NEAR), to: step === 1 ? Math.min(size, NEAR) : size, join: '', aside: false };
      if (!readable(look, piece)) continue;
      if (step === 1) pieces.push(piece);
      else pieces.unshift(piece);
      if (!plain(piece)) {
        spaced ||= !piece.aside;
        continue;
      }
      const join = step === 1 ? joinOf(look, near.node, node, spaced) : joinOf(look, node, near.node, spaced);
      spaced = false;
      (step === 1 ? piece : near).join = join;
      if (join === PART) parted = true;
      near = piece;
      length += lengthOf(piece);
    }
  };
  for (let at = 1, last = 0; at < pieces.length; at++) {
    if (!plain(pieces[at]!)) continue;
    pieces[at]!.join = joinOf(look, pieces[last]!.node, pieces[at]!.node, pieces.slice(last + 1, at).some((piece) => !piece.aside));
    last = at;
  }
  walk(-1);
  walk(1);
  return assemble(look, settle(look, pieces, opens, inky), [opens.node, from], [closes.node, to]);
}

/** What lines of code hold and lines of a letter or a manual, set in `pre` too, do not. */
const CODE = /[{};=]\s*$|\w\(\)|\w\([^)]*["',=(]|^\s*(?:[$#>]|\/\/)\s/m;
/** The pieces as one text, each character with its place on the page. */
function assemble(look: Look, pieces: readonly Piece[], from: [Text, number], to: [Text, number]): Reading {
  const out: string[] = [];
  const owners: number[] = [];
  const raws: number[] = [];
  const put = (char: string, owner: number, raw: number): void => {
    const last = out.at(-1);
    if (/\s/.test(char)) {
      // One mark parts two words: the strongest of those that meet there.
      if (last === undefined) return;
      if (/\s/.test(last)) {
        if (char === PART || (char === '\n' && last === ' ')) out[out.length - 1] = char;
        // A blank line stays: the writer left it between two thoughts.
        if (char !== '\n' || last !== '\n' || out.at(-2) === '\n') return;
      }
    }
    out.push(char);
    owners.push(owner);
    raws.push(raw);
  };
  let start = -1;
  let end = 0;
  const [opens, closes] = [pieces.findIndex((piece) => piece.node === from[0]), pieces.findIndex((piece) => piece.node === to[0])];
  pieces.forEach((piece, owner) => {
    const lines = keepsLines(look, piece.node);
    for (const char of piece.join) put(char, owner - 1, pieces[owner - 1]?.to ?? 0);
    for (let raw = piece.from; raw < piece.to; raw++) {
      const char = piece.node.data[raw]!;
      if (UNSEEN.test(char)) continue;
      if (/[\ud800-\udbff]/.test(char) && UNSEEN.test(piece.node.data.slice(raw, raw + 2))) {
        raw++;
        continue;
      }
      // The space before a note mark that was left out does not stand before the stop after it.
      if (/[.,;:!?]/.test(char) && out.at(-1) === ' ' && look.notes.some((note) => (pieces[owners.at(-1)!]!.node.compareDocumentPosition(note) & 4) !== 0 && (note.compareDocumentPosition(piece.node) & 4) !== 0)) {
        out.pop();
        owners.pop();
        raws.pop();
      }
      if (owner === opens && raw >= from[1] && start === -1 && !/\s/.test(char)) start = out.length;
      put(/\s/.test(char) ? (char === '\n' && lines ? '\n' : ' ') : char, owner, raw);
      if (owner === closes && raw < to[1]) end = out.length;
    }
  });
  const text = out.join('');
  start = Math.max(0, start);
  const after = text.indexOf(PART, end);
  const bounds: [number, number] = [text.lastIndexOf(PART, start) + 1, after === -1 ? text.length : after];
  const parent = from[0].parentElement;
  return {
    text, start, end, bounds,
    code: parent !== null && keepsLines(look, from[0]) && parent.closest('pre, code') !== null && CODE.test(text.slice(...bounds)),
    place: (a, b) => ({ start: [pieces[owners[a]!]!.node, raws[a]!], end: [pieces[owners[b - 1]!]!.node, raws[b - 1]! + 1] }),
  };
}

/** The text the reader sees before and after `element`, such as a picture in an article. */
export function besideOf(element: Element, root: Node): { before: string; after: string } {
  const range = document.createRange();
  for (const step of [1, -1]) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    walker.currentNode = element;
    for (let passed = 0; passed < NODES; passed++) {
      const node = (step === 1 ? walker.nextNode() : walker.previousNode()) as Text | null;
      if (node === null) break;
      if (element.contains(node) || !INK.test(masked(node.data))) continue;
      const near = Math.min(node.data.length, 200);
      range.setStart(node, step === 1 ? 0 : node.data.length - near);
      range.setEnd(node, step === 1 ? near : node.data.length);
      const reading = readPage(range, root, true);
      if (reading !== null) return { before: reading.text.slice(0, step === 1 ? reading.start : reading.end), after: reading.text.slice(step === 1 ? reading.start : reading.end) };
    }
  }
  return { before: '', after: '' };
}
