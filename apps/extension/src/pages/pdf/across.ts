import { MAX_PAGES } from './notes.ts';

/** The pages a selection runs over, in one pane, from the page of its start to the page of its end. */
export type PageSpan = { pane: number; from: number; to: number };
/** Whether a selection over `span` is one a highlight or a lookup takes: on one page, or on two pages that follow each other (`MAX_PAGES`). */
export const spanFits = (span: PageSpan): boolean => span.to >= span.from && span.to - span.from < MAX_PAGES;
