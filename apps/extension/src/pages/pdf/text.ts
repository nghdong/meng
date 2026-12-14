/** One item of pdf.js `getTextContent` with `includeMarkedContent`: a run of text, or a marked-content marker with no `str`. */
export interface ContentItem { str?: string; hasEOL?: boolean; type?: string }

/** The text that `indexText` reads from the text layer pdf.js builds for these items: a span per non-empty run, and a line break after a run
 *  that ends a line. Read without the DOM, so every page can be searched and counted before it renders, at the same offsets it has once rendered. */
export function textOfContent(items: readonly ContentItem[]): string {
  let text = '';
  for (const item of items) {
    if (item.str === undefined) continue;
    text += item.str;
    if (item.hasEOL === true && text !== '' && !text.endsWith('\n')) text += '\n';
  }
  return text;
}
