import type { Capture } from '@meng/domain';
import type { LookupSnapshot } from '../protocol.ts';

/** How much of the page's HTML the report may carry around the selection. */
export const SNAPSHOT_CHARS = 300;
const CLASS_CHARS = 60;
const [ELEMENT, TEXT] = [1, 3];
const WALK_CHARS = 20_000;
const VOID = new Set(['BR', 'HR', 'IMG', 'INPUT', 'WBR', 'AREA', 'COL', 'EMBED', 'SOURCE', 'TRACK']);
const SKIPPED = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'MENG-ROOT']);
/** Marks the selection inside the HTML, so a report shows where it began and ended among the tags. */
export const [OPEN, CLOSE] = ['⟦', '⟧'];

/** What the report page may attach of a lookup, only if the user turns it on there. `range` is the selection, before Meng snapped it to a word. */
export function snapshotOf(capture: Capture, range: Range | null, url: string): LookupSnapshot {
  return {
    at: Date.now(), selected: range === null ? capture.text : range.toString().slice(0, SNAPSHOT_CHARS), snapped: capture.text.slice(0, SNAPSHOT_CHARS),
    sentence: capture.context.sentence, anchor: capture.anchor, html: range === null ? '' : skeletonOf(range), url,
  };
}

/** The HTML around the selection with every attribute but `class` dropped, whitespace runs shown as one space, cut to `SNAPSHOT_CHARS` around the selection.
 *  It climbs from the selection to the first block that holds a few lines, so neighbouring list items or paragraphs show, as in the old "bullet" bug
 *  where `<li><p>length</p></li><li><p>File` read as "lengthFile". A passage across a long article climbs from where the selection starts.
 *  When the walk never reaches the selection it gives '', never HTML from elsewhere on the page. */
export function skeletonOf(range: Pick<Range, 'commonAncestorContainer' | 'startContainer' | 'startOffset' | 'endContainer' | 'endOffset'>): string {
  const ancestor = range.commonAncestorContainer;
  const start = (ancestor.textContent ?? '').length > WALK_CHARS ? range.startContainer : ancestor;
  let root: Element | null = start.nodeType === ELEMENT ? start as Element : start.parentElement;
  for (let up = 0; root !== null && up < 4 && (root.textContent ?? '').length < SNAPSHOT_CHARS && root.parentElement !== null && root.parentElement.tagName.toUpperCase() !== 'BODY'
    && (root.parentElement.textContent ?? '').length <= WALK_CHARS; up++) {
    root = root.parentElement;
  }
  if (root === null) return '';
  const parts: string[] = [];
  let size = 0;
  const push = (text: string): void => { parts.push(text); size += text.length; };
  const text = (node: Text): void => {
    const value = node.data;
    const cut = (from: number, to: number) => escape(value.slice(from, to).replace(/\s+/g, ' '));
    const opens = node === range.startContainer ? range.startOffset : -1;
    const closes = node === range.endContainer ? range.endOffset : -1;
    if (opens < 0 && closes < 0) return push(cut(0, value.length));
    const marks = [[opens, OPEN], [closes, CLOSE]].filter(([at]) => (at as number) >= 0) as Array<[number, string]>;
    let from = 0;
    for (const [at, mark] of marks) {
      push(cut(from, at));
      push(mark);
      from = at;
    }
    push(cut(from, value.length));
  };
  const walk = (node: Node): void => {
    if (size > WALK_CHARS) return;
    if (node.nodeType === TEXT) return text(node as Text);
    if (node.nodeType !== ELEMENT) return;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    const className = element.getAttribute('class')?.trim().replace(/\s+/g, ' ').slice(0, CLASS_CHARS) ?? '';
    push(`<${tag}${className === '' ? '' : ` class="${escape(className)}"`}>`);
    if (VOID.has(element.tagName.toUpperCase())) return;
    if (SKIPPED.has(element.tagName.toUpperCase())) push('…');
    else {
      const boundary = (at: number): void => {
        if (node === range.endContainer && at === range.endOffset) push(CLOSE);
        if (node === range.startContainer && at === range.startOffset) push(OPEN);
      };
      element.childNodes.forEach((child, at) => {
        boundary(at);
        walk(child);
      });
      boundary(element.childNodes.length);
    }
    push(`</${tag}>`);
  };
  walk(root);
  const html = parts.join('');
  return html.includes(OPEN) ? windowOf(html) : '';
}

function windowOf(html: string): string {
  if (html.length <= SNAPSHOT_CHARS) return html;
  const mark = html.indexOf(OPEN);
  const from = Math.max(0, Math.min(mark - Math.floor(SNAPSHOT_CHARS * 0.4), html.length - SNAPSHOT_CHARS));
  const to = from + SNAPSHOT_CHARS;
  return `${from > 0 ? '…' : ''}${html.slice(from, to)}${to < html.length ? '…' : ''}`;
}
const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
