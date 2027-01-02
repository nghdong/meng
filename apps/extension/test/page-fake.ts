/** A page small enough to test on: a tree of elements with the styles that matter, laid out on lines with every letter half as wide as it is high. A block and
 *  `br` start a new line, `margin` and `padding` take room on the line, and a line never wraps. It stands in for the parts of the DOM that `readPage` asks. */

type Style = Record<string, string>;
type Child = string | FakeElement;
/** A text, or an element: its tag, then its styles and what it holds. */
export type Tree = string | Branch;
type Branch = [string, ...(Style | string | Branch)[]];
const BLOCKS = new Set(['P', 'DIV', 'LI', 'UL', 'H1', 'H2', 'BLOCKQUOTE', 'PRE', 'HR', 'BODY', 'TD']);
const INHERITED = ['userSelect', 'visibility', 'fontSize', 'white-space-collapse', '-webkit-text-security', 'cursor', 'writingMode'];
const FIRST: Style = {
  userSelect: 'auto', visibility: 'visible', fontSize: '16px', 'white-space-collapse': 'collapse', '-webkit-text-security': 'none', cursor: 'auto', writingMode: 'horizontal-tb', position: 'static', float: 'none',
  overflow: 'visible', clipPath: 'none', clip: 'auto', verticalAlign: 'baseline', contentVisibility: 'visible', opacity: '1', marginLeft: '0px', marginRight: '0px', paddingLeft: '0px', paddingRight: '0px',
  borderLeftWidth: '0px', borderRightWidth: '0px',
};

class FakeNode {
  parentNode: FakeElement | null = null;
  readonly nodeType: number;
  constructor(nodeType: number) { this.nodeType = nodeType; }
  get parentElement(): FakeElement | null { return this.parentNode; }
  get childNodes(): FakeNode[] { return []; }
  get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }
  private beside(step: number): FakeNode | null {
    const all = this.parentNode?.childNodes ?? [];
    return all[all.indexOf(this) + step] ?? null;
  }
  get nextSibling(): FakeNode | null { return this.beside(1); }
  get previousSibling(): FakeNode | null { return this.beside(-1); }
  get isConnected(): boolean { return true; }
  getRootNode(): unknown { return globalThis.document; }
  contains(other: FakeNode | null): boolean {
    for (let at = other; at !== null; at = at.parentNode) if (at === this) return true;
    return false;
  }
  compareDocumentPosition(other: FakeNode): number { return order(this) < order(other) ? 4 : 2; }
}
export class FakeText extends FakeNode {
  readonly data: string;
  x: number[] = [];
  y = 0;
  constructor(data: string) { super(3); this.data = data; }
  get textContent(): string { return this.data; }
}
export class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly style: Style;
  readonly children: FakeElement[];
  readonly nodes: FakeNode[];
  readonly scrollLeft = 0;
  readonly scrollTop = 0;
  readonly isContentEditable = false;
  readonly shadowRoot = null;
  constructor(tag: string, style: Style, nodes: Child[]) {
    super(1);
    this.tagName = tag.toUpperCase();
    this.style = style;
    this.nodes = nodes.map((node) => (typeof node === 'string' ? new FakeText(node) : node));
    for (const node of this.nodes) node.parentNode = this;
    this.children = this.nodes.filter((node) => node instanceof FakeElement);
  }
  override get childNodes(): FakeNode[] { return this.nodes; }
  get textContent(): string { return this.nodes.map((node) => (node as FakeText | FakeElement).textContent).join(''); }
  get localName(): string { return this.tagName.toLowerCase(); }
  closest(selector: string): FakeElement | null {
    const wanted = selector.split(',').map((one) => one.trim());
    for (let at: FakeElement | null = this; at !== null; at = at.parentNode) if (wanted.includes(at.localName) || (at.style['role'] !== undefined && wanted.includes(`[role="${at.style['role']}"]`))) return at;
    return null;
  }
  querySelector(selector: string): FakeElement | null {
    const wanted = selector.split(',').map((one) => one.trim());
    return texts(this, (node) => node instanceof FakeElement && node !== this && wanted.includes(node.localName))[0] as FakeElement | undefined ?? null;
  }
  checkVisibility({ opacityProperty = false, visibilityProperty = false } = {}): boolean {
    if (visibilityProperty && styled(this)['visibility'] !== 'visible') return false;
    for (let at: FakeElement | null = this; at !== null; at = at.parentNode) if (styled(at)['display'] === 'none' || (opacityProperty && styled(at)['opacity'] === '0')) return false;
    return true;
  }
  getBoundingClientRect(): Box { return this.style['width'] === undefined ? boxOf(texts(this, isText) as FakeText[], 0, Infinity) : { ...boxOf([], 0, 0), width: 1, height: 1 }; }
}
interface Box { left: number; right: number; top: number; bottom: number; width: number; height: number }
const isText = (node: FakeNode): boolean => node instanceof FakeText;
const texts = (root: FakeNode, keep: (node: FakeNode) => boolean): FakeNode[] => [...(keep(root) ? [root] : []), ...root.childNodes.flatMap((node) => texts(node, keep))];
const top = (node: FakeNode): FakeNode => (node.parentNode === null ? node : top(node.parentNode));
const order = (node: FakeNode): number => texts(top(node), () => true).indexOf(node);
const styled = (element: FakeElement): Style => {
  const over = element.parentNode === null ? FIRST : styled(element.parentNode);
  const taken = Object.fromEntries(INHERITED.map((name) => [name, over[name]!]));
  return { ...FIRST, display: BLOCKS.has(element.tagName) ? 'block' : element.tagName.startsWith('R') ? 'ruby' : 'inline', ...taken, ...element.style };
};
const heightOf = (text: FakeText): number => parseFloat(styled(text.parentNode!)['fontSize']!);
function boxOf(nodes: FakeText[], from: number, to: number): Box {
  const boxes = nodes.filter((text) => text.x.length > 1).map((text, at) => ({
    left: text.x[at === 0 ? from : 0]!, right: text.x[Math.min(text.data.length, at === nodes.length - 1 ? to : text.data.length)]!, top: text.y - heightOf(text), bottom: text.y,
  }));
  if (boxes.length === 0) return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
  const box = { left: Math.min(...boxes.map((one) => one.left)), right: Math.max(...boxes.map((one) => one.right)), top: Math.min(...boxes.map((one) => one.top)), bottom: Math.max(...boxes.map((one) => one.bottom)) };
  return { ...box, width: box.right - box.left, height: box.bottom - box.top };
}
function lay(body: FakeElement): void {
  let [x, y] = [0, 100];
  const line = (): void => { [x, y] = [0, y + 40]; };
  const visit = (node: FakeNode): void => {
    if (node instanceof FakeText) {
      const wide = heightOf(node) / 2;
      const shift = styled(node.parentNode!)['textIndent'] === undefined ? 0 : -9999;
      node.y = y;
      node.x = Array.from({ length: node.data.length + 1 }, (_, at) => x + shift + at * wide);
      x += node.data.length * wide;
      return;
    }
    const element = node as FakeElement;
    const style = styled(element);
    if (style['display'] === 'none') return;
    if (element.tagName === 'BR') return line();
    const block = style['display'] === 'block' && style['position'] === 'static' && style['float'] === 'none';
    if (block) line();
    const at = (names: string[]): number => names.reduce((sum, name) => sum + parseFloat(style[name]!), 0);
    x += at(['marginLeft', 'borderLeftWidth', 'paddingLeft']);
    element.childNodes.forEach(visit);
    x += at(['marginRight', 'borderRightWidth', 'paddingRight']);
    if (block) line();
  };
  visit(body);
}
class FakeRange {
  startContainer: FakeNode; startOffset = 0; endContainer: FakeNode; endOffset = 0;
  constructor(body: FakeNode) { this.startContainer = this.endContainer = body; }
  setStart(node: FakeNode, offset: number): void { [this.startContainer, this.startOffset] = [node, offset]; }
  setEnd(node: FakeNode, offset: number): void { [this.endContainer, this.endOffset] = [node, offset]; }
  selectNodeContents(node: FakeNode): void { this.setStart(node, 0); this.setEnd(node, node.childNodes.length); }
  get commonAncestorContainer(): FakeNode {
    let at = this.startContainer;
    while (!at.contains(this.endContainer)) at = at.parentNode!;
    return at;
  }
  getBoundingClientRect(): Box {
    return this.startContainer instanceof FakeText ? boxOf([this.startContainer], this.startOffset, this.endOffset) : boxOf(texts(this.startContainer, isText) as FakeText[], 0, Infinity);
  }
  /** As in a browser, a range over more than one node also answers the boxes of the elements it holds whole (the style `box`: left, top, right, bottom). */
  getClientRects(): Box[] {
    const { startContainer: first, endContainer: last } = this;
    if (first === last) return [this.getBoundingClientRect()];
    return texts(top(first), (node) => this.comparePoint(node, 0) === 0 || node === first).flatMap((node) => {
      if (node instanceof FakeText) return node.x.length > 1 ? [boxOf([node], node === first ? this.startOffset : 0, node === last ? this.endOffset : Infinity)] : [];
      const edges = (node as FakeElement).style['box']?.split(',').map(Number);
      return edges === undefined ? [] : [{ left: edges[0]!, top: edges[1]!, right: edges[2]!, bottom: edges[3]!, width: edges[2]! - edges[0]!, height: edges[3]! - edges[1]! }];
    });
  }
  comparePoint(node: FakeNode, offset: number): number {
    const from = (other: FakeNode, at: number): number => order(node) - order(other) || offset - at;
    return from(this.startContainer, this.startOffset) < 0 ? -1 : from(this.endContainer, this.endOffset) > 0 ? 1 : 0;
  }
}
class FakeWalker {
  currentNode: FakeNode;
  readonly root: FakeNode;
  readonly show: number;
  readonly filter: ((node: FakeNode) => number) | undefined;
  constructor(root: FakeNode, show: number, filter?: (node: FakeNode) => number) { this.root = this.currentNode = root; [this.show, this.filter] = [show, filter]; }
  private all(): FakeNode[] {
    const visit = (node: FakeNode): FakeNode[] => {
      const shown = node !== this.root && (this.show === 4 ? node instanceof FakeText : node instanceof FakeElement);
      const answer = shown ? this.filter?.(node) ?? 1 : 3;
      return answer === 2 ? [] : [...(answer === 1 ? [node] : []), ...node.childNodes.flatMap(visit)];
    };
    return visit(this.root);
  }
  private step(next: FakeNode | undefined): FakeNode | null { return next === undefined ? null : (this.currentNode = next); }
  nextNode(): FakeNode | null { return this.step(this.all().find((node) => order(node) > order(this.currentNode))); }
  previousNode(): FakeNode | null { return this.step(this.all().filter((node) => order(node) < order(this.currentNode)).at(-1)); }
}

const build = (tree: Tree): Child => {
  if (typeof tree === 'string') return tree;
  const [tag, ...rest] = tree;
  const style = Object.assign({}, ...rest.filter((one) => typeof one === 'object' && !Array.isArray(one))) as Style;
  return new FakeElement(tag, style, rest.filter((one): one is string | Branch => typeof one === 'string' || Array.isArray(one)).map(build));
};
/** Runs `run` on a page made of `trees`. `select` answers the range from the first letter of `from` to the last of `to`, each looked for in one text node, and
 *  `tripleClick` the range Chrome makes: from `from` to the start of the next text, `to`. */
export function onPage<T>(trees: Tree[], run: (page: { body: HTMLElement; select: (from: string, to?: string) => Range; tripleClick: (from: string, to: string) => Range }) => T): T {
  const body = new FakeElement('body', {}, trees.map(build));
  lay(body);
  const document = {
    body, activeElement: body, createRange: () => new FakeRange(body), elementsFromPoint: () => [],
    createTreeWalker: (root: FakeNode, show: number, filter?: (node: FakeNode) => number) => new FakeWalker(root, show, filter),
  };
  const fakes = {
    document, Range: FakeRange, window: { scrollX: 0, scrollY: 0 }, NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 }, Node: Object.assign(FakeNode, { TEXT_NODE: 3 }), ShadowRoot: class {}, HTMLInputElement: class {}, Element: FakeElement,
    getComputedStyle: (element: FakeElement) => { const style = styled(element); return { ...style, getPropertyValue: (name: string) => style[name] ?? '' }; },
  };
  const saved = Object.fromEntries(Object.keys(fakes).map((name) => [name, (globalThis as Record<string, unknown>)[name]]));
  Object.assign(globalThis, fakes);
  try {
    const find = (part: string): FakeText => {
      const found = (texts(body, isText) as FakeText[]).find((text) => text.data.includes(part));
      if (found === undefined) throw new Error(`no text holds "${part}"`);
      return found;
    };
    return run({
      body: body as unknown as HTMLElement,
      select: (from, to = from) => {
        const range = new FakeRange(body);
        const [first, last] = [find(from), find(to)];
        range.setStart(first, first.data.indexOf(from));
        range.setEnd(last, last.data.indexOf(to) + to.length);
        return range as unknown as Range;
      },
      tripleClick: (from, to) => {
        const range = new FakeRange(body);
        range.setStart(find(from), 0);
        range.setEnd(find(to), 0);
        return range as unknown as Range;
      },
    });
  } finally {
    Object.assign(globalThis, saved);
  }
}
