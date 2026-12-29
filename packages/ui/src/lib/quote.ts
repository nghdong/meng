/** The most characters of a looked-up text that a question or a label quotes. */
const QUOTE_MAX = 40;
/** A passage longer than this shows only its start where it stands beside its translation, with a button for the rest. */
export const LONG_PASSAGE = 240;

/** The start of a looked-up text, enough to tell which one it is: a passage runs to 3,000 characters, and a question that quotes it whole pushes its own
 *  buttons off the screen. It ends at a word, or inside one that is too long to leave out. */
export function quoteOf(text: string, max = QUOTE_MAX): string {
  const line = text.replace(/\s+/gu, ' ').trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max + 1);
  const space = cut.lastIndexOf(' ');
  const kept = space >= max / 2 ? cut.slice(0, space) : cut.slice(0, max).replace(/[\uD800-\uDBFF]$/u, '');
  return `${kept.replace(/[\s.,;:–—-]+$/u, '')}…`;
}
