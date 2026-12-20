import { MAX_PAGES } from './notes.ts';

/** Text that runs on over a page break: a sentence, or a word a hyphen cut at the foot of a page ("re- / silient"). */

/** A hyphen, a non-breaking hyphen or a soft hyphen at the end of a word. */
const CUT = /(\p{L})[-\u2010\u2011\u00ad]$/u;

/** The text of the foot of one page and the head of the next as one text: a word a hyphen cut at the break is whole again when the next page goes on in
 *  lower case, and otherwise the two meet with a space. Spaces at the break are dropped. */
export function joinPages(foot: string, head: string): string {
  const end = foot.trimEnd();
  const start = head.trimStart();
  if (end === '') return start;
  if (start === '') return end;
  if (CUT.test(end) && /^\p{Ll}/u.test(start)) return end.slice(0, -1) + start;
  return `${end} ${start}`;
}

/** The pages a selection runs over, in one pane, from the page of its start to the page of its end. */
export type PageSpan = { pane: number; from: number; to: number };
/** Whether a selection over `span` is one a highlight or a lookup takes: on one page, or on two pages that follow each other (`MAX_PAGES`). */
export const spanFits = (span: PageSpan): boolean => span.to >= span.from && span.to - span.from < MAX_PAGES;
