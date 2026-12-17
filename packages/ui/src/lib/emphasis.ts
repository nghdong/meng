/** A stretch of an AI answer: bold where the model wrapped it in `**`. */
export type Run = { text: string; bold: boolean };

const MARKED = /\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*/g;

/** Splits an answer where the model marked emphasis with `**…**`, which models do without being asked, so a screen shows bold text and not the asterisks.
 *  A `**` with no partner on its line stays as written: mid-stream the closing pair has not arrived yet, and a lone pair may be the text itself. */
export function emphasisOf(text: string): Run[] {
  const runs: Run[] = [];
  let from = 0;
  for (const match of text.matchAll(MARKED)) {
    if (match.index > from) runs.push({ text: text.slice(from, match.index), bold: false });
    runs.push({ text: match[1]!, bold: true });
    from = match.index + match[0].length;
  }
  if (from < text.length || runs.length === 0) runs.push({ text: text.slice(from), bold: false });
  return runs;
}
