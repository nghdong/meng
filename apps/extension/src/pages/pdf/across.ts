import { MAX_PAGES } from './notes.ts';

/** Text that runs on over a page break: a sentence, or a word a hyphen cut at the foot of a page ("re- / silient"). */

/** A hyphen, a non-breaking hyphen or a soft hyphen at the end of a word. */
const CUT = /(\p{L})[-\u2010\u2011\u00ad]$/u;

/** A line in a page's margin that a sentence over the break skips: a page number at the foot ("12", "- 12 -", "Page 12", "xiv"), and at the head a short
 *  line that does not go on in lower case (a running head, a chapter title), up to `MARGIN_LINES` lines each. */
const PAGE_NUMBER = /^[\s\-\u2013\u2014]*(?:page\s+)?(?:\d{1,4}|(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3}))[\s\-\u2013\u2014]*$/iu;
const SHORT = /^\S+(?:\s+\S+){0,4}$/u;
const MARGIN_LINES = 2;
const leading = (text: string, at: number): number => at + (text.slice(at).length - text.slice(at).trimStart().length);
/** Where the text at the foot of a page ends, page numbers below it left out: an offset in `foot`. */
export function footEnd(foot: string): number {
  let end = foot.trimEnd().length;
  for (let dropped = 0; dropped < MARGIN_LINES; dropped++) {
    const lineStart = foot.lastIndexOf('\n', end - 1) + 1;
    if (lineStart === 0 || !PAGE_NUMBER.test(foot.slice(lineStart, end))) break;
    end = foot.slice(0, lineStart).trimEnd().length;
  }
  return end;
}
/** Where the text at the head of a page starts, a page number or a short title line above it left out: an offset in `head`. */
export function headStart(head: string): number {
  let start = leading(head, 0);
  for (let dropped = 0; dropped < MARGIN_LINES; dropped++) {
    const lineEnd = head.indexOf('\n', start);
    if (lineEnd === -1) break;
    const line = head.slice(start, lineEnd).trim();
    if (!PAGE_NUMBER.test(line) && (line.length > 40 || !SHORT.test(line) || /^\p{Ll}/u.test(line) || CUT.test(line))) break;
    start = leading(head, lineEnd + 1);
  }
  return start;
}

/** The text of the foot of one page and the head of the next as one text, the lines in the margins between them left out (`footEnd`, `headStart`): a word a
 *  hyphen cut at the break is whole again when the next page goes on in lower case, and otherwise the two meet with a space. Spaces at the break are dropped. */
export function joinPages(foot: string, head: string): string {
  const end = foot.slice(0, footEnd(foot)).trimEnd();
  const start = head.slice(headStart(head)).trimStart();
  if (end === '') return start;
  if (start === '') return end;
  if (CUT.test(end) && /^\p{Ll}/u.test(start)) return end.slice(0, -1) + start;
  return `${end} ${start}`;
}

/** The pages a selection runs over, in one pane, from the page of its start to the page of its end. */
export type PageSpan = { pane: number; from: number; to: number };
/** Whether a selection over `span` is one a highlight or a lookup takes: on one page, or on two pages that follow each other (`MAX_PAGES`). */
export const spanFits = (span: PageSpan): boolean => span.to >= span.from && span.to - span.from < MAX_PAGES;
