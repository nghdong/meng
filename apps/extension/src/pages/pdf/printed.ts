import type { Reading } from '../../content/drawn.ts';
import { PART } from '../../content/sentence.ts';
import type { TextIndex } from '../../content/surface.ts';
import { nodeAt } from '../../content/surface.ts';
import { inScan } from './scan-layer.ts';

/** A PDF page read as it is printed. The file says only where each line stands, so what a paragraph is comes from the lines themselves: their letter height,
 *  the space between them and how far they run. */

/** One line of a column or of a table's cell: `text` from `at` in the page's raw text, its box on the page unturned, `top` growing downwards, whether it is
 *  set in letters of one width, and where in the page's text its note marks stand. */
export interface Line { text: string; at: number; left: number; right: number; top: number; height: number; code: boolean; notes: readonly [number, number][] }
/** A page: its raw text, as every saved place is found again in it, its lines and its height. */
export interface Sheet { text: string; lines: readonly Line[]; height: number }

/** Lines farther apart than this many letter heights are not one paragraph, unless the whole page is set that wide. */
const LEADING = 1.75;
/** How far above and below a line its column is looked at, in letter heights. */
const COLUMN = 12;
/** How far a line of text set ragged may stop before the edge of its column, in letter heights. */
const RAGGED = 6;
/** The share of a page at its head and at its foot that is its margin. */
const MARGIN = 0.12;
/** How many lines on the rest of a broken paragraph is looked for. */
const REACH = 90;
/** A space wider than this, in letter heights, parts two columns or two cells. */
const ASIDE = 2;
/** How many lines of other columns stand between two lines of one, at most. */
const ACROSS = 12;
const LABEL = /^(?:Fig(?:ure|\.)|Table|Listing|Algorithm)\s*\d/;
const LOWER = /^["'“‘([]*\p{Ll}/u;
const ENDS = /(?:[.!?:…]["'”’»)\]]*|[—–]["”])$/;
const BULLET = /^(?:[•●○◦▪■□►▶➤✓✔–—*·‣-]|\(?(?:\d{1,3}|[a-z])[.)])(?:\s|$)/u;
const TITLE = /(?:^|[\s("“‘])(?:Mrs?|Ms|Dr|Prof|St|Sr|Jr|vs|Fig|No|e\.g|i\.e|cf|al)\.$/;
/** Whether a line may be the last of its paragraph: it ends in a stop, and not in "Mr.". */
const hasEnded = (text: string): boolean => ENDS.test(text) && !TITLE.test(text);
/** A script that runs from right to left: its lines are full at the other edge. */
const LEFTWARD = /[\u0590-\u08ff]/;
/** A line that ends so has not ended its sentence. */
const OPEN = /(?:[,;]|[\p{L}\p{N}][-\u2010\u00ad])$/u;
/** A web address alone on its line, often set in letters of its own. */
const ADDRESS = /^\S*[/._]\S*[/._]\S*$/;
const HYPHEN = /[\p{L}\p{N}][-\u2010\u00ad]$/u;
/** Before these the hyphen is most often the word's own. */
const OWN_HYPHEN = /(?:^|[^\p{L}])(?:self|well|non)[-\u2010]$/iu;
/** Words of their own that also open longer ones: "with-holding", "under-stand". */
const PREFIX = /^(?:with|under|over|out|for|any|some|every|there|where|here|how|what|when|who|not|car|man|per|pro|con)$/;
/** The middle of a chain: "to" of "English-to-German". */
const LINK = /^(?:to|of|the|and|or|by|for)$/;
/** Before these the hyphen of a number stands for a word said later, or for a size: "6- to 8-inch", "10- by 12-foot". */
const RANGE = /^(?:and|or|to|by|through)\s/;
/** Before these the hyphen of a word may stand for one said later, as the hyphened word that soon follows says: "pre- and post-war". "Pri-" and "or" are one. */
const SHARED = /^(?:and|or)\s/;
const SAID_LATER = /^\S+(?: \S+){0,2} \S*\p{L}-\p{L}/u;
const LIGATURES: Readonly<Record<string, string>> = { ﬀ: 'ff', ﬁ: 'fi', ﬂ: 'fl', ﬃ: 'ffi', ﬄ: 'ffl', ﬅ: 'st', ﬆ: 'st' };
const plain = (text: string): string => text.replace(/[ﬀ-ﬆ]/g, (letter) => LIGATURES[letter] ?? letter);

const sameHeight = (a: Line, b: Line): boolean => Math.abs(a.height - b.height) <= 0.06 * Math.max(a.height, b.height);
/** The space from each line of `lines` to the next of its letter height right under it, the middle one: how wide the page is set. */
function leadingOf(lines: readonly Line[]): number {
  const steps: number[] = [];
  lines.forEach((line, i) => {
    const next = lines[i + 1];
    if (next !== undefined && sameHeight(line, next) && next.top > line.top && next.left < line.right) steps.push((next.top - line.top) / line.height);
  });
  steps.sort((a, b) => a - b);
  return steps[steps.length >> 1] ?? 0;
}
/** The letter height that most letters of `lines` have. */
function bodyOf(lines: readonly Line[]): number {
  const letters = new Map<number, number>();
  for (const { height, text } of lines) letters.set(Math.round(height * 10) / 10, (letters.get(Math.round(height * 10) / 10) ?? 0) + text.length);
  return [...letters].reduce((most, one) => (one[1] > most[1] ? one : most), [0, 0])[0]!;
}
/** Whether two lines stand in one column, however far apart. */
const overlap = (a: Line, b: Line): boolean => a.left < b.right && b.left < a.right;
/** The lines of the letter height of `line` around it in its column. */
const columnOf = (line: Line, lines: readonly Line[]): Line[] =>
  lines.filter((one) => sameHeight(one, line) && overlap(one, line) && Math.abs(one.top - line.top) < COLUMN * line.height);
/** Whether a line runs over most of its column. */
const spans = (line: Line, lines: readonly Line[]): boolean => {
  const column = columnOf(line, lines);
  return column.length > 2 && line.right - line.left > 0.8 * (Math.max(...column.map((one) => one.right)) - Math.min(...column.map((one) => one.left)));
};
/** Whether a column of a page holds text that runs over its lines, not a list or a table: a good part of its lines, or of the page's lines of that letter
 *  height, starts in lower case. */
function isProse(column: readonly Line[], page: readonly Line[]): boolean {
  const share = (lines: readonly Line[]): number => lines.filter((one) => LOWER.test(one.text)).length / Math.max(1, lines.length);
  const own = share(column);
  return own > 0.3 || (own > 0 && share(page.filter((one) => sameHeight(one, column[0]!))) > 0.3);
}
/** Where the lines of a column start that are not indented. */
function marginOf(column: readonly Line[]): number {
  const lefts = column.map((one) => one.left).sort((a, b) => a - b);
  return lefts.find((at, i) => (lefts[i + 1] ?? Infinity) - at < 0.2 * column[0]!.height) ?? lefts[0]!;
}
/** A title or a running head in capitals. */
const isCapitals = (text: string): boolean => /\p{Lu}{2}/u.test(text) && !/\p{Ll}/u.test(text);
/** Whether the first word of `next` would not have fitted on `line`. The widest line of a list says nothing of where its column ends: another line has to run
 *  as far. */
function isFull(line: Line, next: Line, column: readonly Line[]): boolean {
  const edge = Math.max(...column.map((one) => one.right));
  const first = (next.right - next.left) * (next.text.search(/\s|$/) / Math.max(1, next.text.length));
  return HYPHEN.test(line.text) || line.right + 0.25 * line.height + first > edge && column.some((one) => one !== line && edge - one.right < RAGGED * line.height);
}
const wordsOf = (line: Line): number => line.text.split(' ').length;
/** Whether `next` goes on from `line` right above it. `leading` and `body` are those of `lines`. */
function goesOn(line: Line, next: Line, { lines, leading, body }: { lines: readonly Line[]; leading: number; body: number }): boolean {
  const { height } = line;
  const step = next.top - line.top;
  // A short last line may end before the indented first one starts.
  const under = next.left < line.right && next.right > line.left - 4 * height;
  if (step <= 0 || step > height * Math.max(LEADING, Math.min(3, leading * 1.15))) return false;
  if (line.code || next.code || !under || !(sameHeight(line, next) || ADDRESS.test(line.text) || ADDRESS.test(next.text))) return false;
  if ((BULLET.test(next.text) && !(HYPHEN.test(line.text) && /^\d/.test(next.text))) || LEFTWARD.test(line.text) || (isCapitals(line.text) && !isCapitals(next.text))) return false;
  // A title of two lines breaks where it looks best.
  if (line.height > 1.15 * body) return !hasEnded(line.text);
  // Names one under the other, not a text.
  if (wordsOf(line) === 1 && wordsOf(next) === 1 && ![line, next].some((one) => HYPHEN.test(one.text)) && !hasEnded(next.text)) return false;
  const column = columnOf(line, lines);
  const starts = next.left - marginOf(column) > 0.8 * height || step > height * leading * 1.25;
  if (starts && (hasEnded(line.text) || (step > height * leading * 1.25 && !LOWER.test(next.text)))) return false;
  return LOWER.test(next.text) || isFull(line, next, column) && (OPEN.test(line.text) || isProse(column, lines));
}
/** Whether nothing of its paragraph can stand right above `line`, or right below it when `below`. */
const atEdge = (line: Line, lines: readonly Line[], leading: number, below: boolean): boolean =>
  !lines.some((one) => {
    const step = below ? one.top - line.top : line.top - one.top;
    return step > 0.5 * line.height && step < line.height * Math.max(LEADING, leading * 1.3) && (below || sameHeight(one, line)) && overlap(one, line);
  });
/** Whether a column that starts at `to` comes after one that ends at `line`, both on one page: below it or to its right. */
const comesAfter = (line: Line, to: Line): boolean => (overlap(line, to) ? to.top > line.top : to.left > line.left);

/** The lines of some pages that follow each other, in the order of their text: for each, the line its paragraph goes on in, or -1. A paragraph the foot of a
 *  column breaks off goes on at the head of a later one, over a footnote, a figure or the margins between them. */
function nextLines(sheets: readonly Sheet[], margin: readonly boolean[]): number[] {
  let count = 0;
  const all = sheets.flatMap((sheet) => {
    const lines = sheet.lines.filter(() => !margin[count++]);
    const page = { sheet, lines, leading: leadingOf(lines), body: bodyOf(lines) };
    return sheet.lines.map((line) => ({ line, ...page }));
  });
  const next = all.map(() => -1);
  const taken = new Set<number>();
  const link = (from: number, to: number): void => {
    next[from] = to;
    taken.add(to);
  };
  all.forEach((one, i) => {
    const { line, sheet, lines } = one;
    if (margin[i]) return;
    // The cell of a table and a page written row by row hold other columns between two lines of one.
    for (let j = i + 1; j < Math.min(all.length, i + ACROSS); j++) {
      if (all[j]!.sheet !== sheet) return;
      const to = all[j]!.line;
      if (!margin[j] && !taken.has(j) && goesOn(line, to, one) && (j === i + 1 || (wordsOf(line) > 2 && isFull(line, to, columnOf(line, lines))))) return link(i, j);
    }
  });
  all.forEach(({ line, sheet, lines, leading, body }, i) => {
    if (next[i] !== -1 || margin[i] || line.code || hasEnded(line.text) || LEFTWARD.test(line.text) || !atEdge(line, lines, leading, true)) return;
    // What breaks off is the text of the page, in the middle of a paragraph: a caption, a footnote or a lone line does not go on elsewhere.
    const cut = HYPHEN.test(line.text);
    if (line.height < 0.94 * body || !(cut || (wordsOf(line) > 3 && (taken.has(i) || spans(line, lines))))) return;
    const column = columnOf(line, lines);
    // The last line of text set ragged stops short of the edge, though its paragraph goes on.
    const reaches = Math.max(...column.map((one) => one.right)) - line.right < RAGGED * line.height;
    for (let j = i + 1; j < Math.min(all.length, i + REACH); j++) {
      const to = all[j]!;
      if (to.line.code || margin[j] || !sameHeight(line, to.line)) continue;
      const prose = isProse(columnOf(to.line, to.lines), to.lines);
      const isHead = !taken.has(j) && !BULLET.test(to.line.text) && !LABEL.test(to.line.text) && atEdge(to.line, to.lines, to.leading, false)
        && (to.sheet !== sheet || comesAfter(line, to.line)) && (to.line.right - to.line.left > 0.4 * (line.right - line.left) || hasEnded(to.line.text));
      const full = isFull(line, to.line, column);
      if (isHead && (LOWER.test(to.line.text) ? full || reaches || to.sheet !== sheet : full && prose && isProse(column, lines))) return link(i, j);
      // Another paragraph of the text starts here, so this one ended.
      if (next[j]! !== -1 && prose) return;
    }
  });
  return next;
}

/** A note mark, and what it stands after: the 2 of m² is none. */
const NOTE = /^(?:\[?[\d,–\-\s*†‡§¶]{1,9}\]?|[a-z])$/u;
const AFTER_WORD = /(?:\p{L}{3}[.,;:!?"'”’)]*|[.!?]["”’)]*)$/u;
/** A page number, its digits as `#`. */
const NUMBER = /^\W*(?:page )?#(?: ?(?:of|\/) ?#)?\W*$/i;
/** For each line of `sheets`, whether it only stands in the margin of its page: a page number, a running head. Such a line is smaller than the text of the page,
 *  in capitals, or stands on another page too, its number aside. */
function marginLines(sheets: readonly Sheet[]): boolean[] {
  const bare = (text: string): string => text.replace(/\d+|\b[ivxl]+\b/gi, '#').replace(/\s+/g, ' ');
  const isOut = (line: Line, sheet: Sheet): boolean => line.top < MARGIN * sheet.height || line.top + line.height > (1 - MARGIN) * sheet.height;
  const outer = sheets.map((sheet) => new Set(sheet.lines.filter((line) => isOut(line, sheet)).map((line) => bare(line.text))));
  return sheets.flatMap((sheet, at) => {
    const body = bodyOf(sheet.lines);
    const isMargin = (line: Line): boolean => isOut(line, sheet)
      && (line.height < 0.94 * body || NUMBER.test(bare(line.text)) || isCapitals(line.text) || outer.some((one, i) => i !== at && one.has(bare(line.text))));
    // A footnote may reach into the margin: only lines with none of their own above or below them, out of the margin, count.
    return sheet.lines.map((line) => isMargin(line) && !sheet.lines.some((one) =>
      !isMargin(one) && sameHeight(one, line) && overlap(one, line) && Math.abs(one.top - line.top) < LEADING * line.height));
  });
}

/** What stands between two lines of one paragraph: a space, or nothing after a hyphen, which goes too when it only cuts a word. Whether it does is read from
 *  `words`, the words of the pages: "mixed-" and "mode" are words of their own there, "instruc-" and "tion" are not. In a chain of words only the two around
 *  the cut say so: "self-atten-" and "tion" are one, "out-of-" and "vocabulary" are not. */
function seam(line: string, next: string, words: ReadonlySet<string>): '' | ' ' | 'cut' {
  if (line.endsWith('\u00ad')) return 'cut';
  if (line.endsWith('/')) return '';
  if (!HYPHEN.test(line) || !/^[\p{L}\p{N}]/u.test(next)) return ' ';
  // Only letters are cut: "34-layer", "ResNet-34".
  if (/\p{N}.$/u.test(line)) return RANGE.test(next) ? ' ' : '';
  if (/^\p{N}/u.test(next)) return '';
  const [chain, rest] = [/[\p{L}-]*$/u.exec(line.slice(0, -1))![0].toLowerCase(), /^\p{L}+(?:-\p{L}+)*/u.exec(next)![0].toLowerCase()];
  const [head, tail] = [chain.slice(chain.lastIndexOf('-') + 1), rest.split('-')[0]!];
  if (words.has(chain + tail) || words.has(head + tail)) return 'cut';
  if (SHARED.test(next) && (words.has(head) || SAID_LATER.test(next))) return ' ';
  if (/[/@:]\S*$/.test(line) || OWN_HYPHEN.test(line) || !/^\p{Ll}/u.test(next)) return '';
  if (words.has(`${chain}-${tail}`) || words.has(`${chain}-${rest}`)) return '';
  if ((head !== chain && LINK.test(head)) || (tail !== rest && LINK.test(tail) && (tail !== 'to' || head.length > 3 || words.has(head) || rest.endsWith(`-${head}`)))) return '';
  return head.length > 2 && tail.length > 2 && !PREFIX.test(head) && words.has(head) && words.has(tail) ? '' : 'cut';
}

interface Layout { sheets: readonly Sheet[]; margin: boolean[]; next: number[]; words: ReadonlySet<string> }
/** What the pages read last are made of: a reader looks up many words of the same pages. */
let latest: Layout | null = null;
function layoutOf(sheets: readonly Sheet[]): Layout {
  if (latest?.sheets.length === sheets.length && latest.sheets.every((sheet, i) => sheet === sheets[i])) return latest;
  const margin = marginLines(sheets);
  const words = new Set(sheets.flatMap((sheet) => plain(sheet.text).toLowerCase().match(/(?<![\p{L}\u00ad\u2010-])\p{L}+(?:-\p{L}+)*(?![\p{L}\u00ad\u2010-])/gu) ?? []));
  return latest = { sheets, margin, next: nextLines(sheets, margin), words };
}

/** Reads the characters from `start` to `end`, offsets in the raw texts of `sheets` one after the other, as they are printed. What stands between two halves of a
 *  paragraph and what stands in the margins is left out, unless the selection starts or ends in it. */
export function readLines(sheets: readonly Sheet[], start: number, end: number): Omit<Reading, 'place'> & { at: number[] } {
  const raw = sheets.map((sheet) => sheet.text).join('');
  const lines: { from: number; to: number; notes: readonly [number, number][] }[] = [];
  let base = 0;
  for (const sheet of sheets) {
    sheet.lines.forEach((line, i) => {
      const to = sheet.lines[i + 1]?.at ?? sheet.text.length;
      lines.push({ from: base + line.at, to: base + to, notes: line.notes.map((note) => [base + note[0], base + note[1]]) });
    });
    base += sheet.text.length;
  }
  const { margin, next, words } = layoutOf(sheets);
  const opens = start + Math.max(0, raw.slice(start, end).search(/\S/));
  const closes = start + raw.slice(start, end).trimEnd().length;
  const lineOf = (offset: number): number => Math.max(0, lines.findLastIndex((line) => line.from <= offset));
  // The paragraphs the selection starts and ends in, whole; then the others, where they do not cut into those.
  const kept = new Set<number>();
  for (const one of [lineOf(opens), lineOf(Math.max(opens, closes - 1))]) {
    let head = one;
    for (let before = next.lastIndexOf(head); before !== -1; before = next.lastIndexOf(head)) head = before;
    for (let i = head; i !== -1; i = next[i]!) kept.add(i);
  }
  const left = new Set<number>(margin.flatMap((is, i) => (is && !kept.has(i) ? [i] : [])));
  const leave = (from: number): void => {
    for (let i = from + 1; i < next[from]!; i++) if (!kept.has(i)) left.add(i);
  };
  for (const i of kept) leave(i);
  next.forEach((to, i) => {
    if (to > i + 1 && !left.has(i) && !kept.has(i) && ![...kept].some((one) => one > i && one < to)) leave(i);
  });
  let text = '';
  const at: number[] = [];
  const add = (piece: string, from: number): void => {
    text += piece;
    for (let k = 0; k < piece.length; k++) at.push(from);
  };
  let last = -1;
  const touched = ([from, to]: readonly [number, number]): boolean => (opens >= from && opens < to) || (closes > from && closes <= to);
  lines.forEach(({ from, to, notes }, i) => {
    const marks = notes.filter((one) => !touched(one));
    if (left.has(i)) return;
    const own = raw.slice(from, to);
    const lead = own.length - own.trimStart().length;
    const body = own.trim();
    if (last !== -1) {
      const join = next[last] === i ? seam(text.slice(-60), plain(body), words) : PART;
      if (join === 'cut') {
        text = text.slice(0, -1);
        at.pop();
      } else add(join, from);
    }
    for (let k = 0; k < body.length; k++) {
      const letter = body[k]!;
      if (marks.some(([a, b]) => from + lead + k >= a && from + lead + k < b)) continue;
      if (letter !== '\u00ad' || k === body.length - 1) add(LIGATURES[letter] ?? letter, from + lead + k);
    }
    last = i;
  });
  const find = (offset: number): number => {
    const found = at.findIndex((one) => one >= offset);
    return found === -1 ? text.length : found;
  };
  const [first, final] = [find(opens), find(closes)];
  const until = text.indexOf(PART, final);
  return { text, at, start: first, end: final, bounds: [text.lastIndexOf(PART, first) + 1, until === -1 ? text.length : until], code: false };
}

/** The lines of a page, from its runs of letters: a line ends where the page's text breaks, and where it steps aside to another column or cell. */
export function segments(text: string, runs: readonly Line[]): Line[] {
  const lines: Line[][] = [];
  let line: Line[] = [];
  const shown = runs.filter((run) => run.text.trim() !== '');
  const breaks = (i: number): boolean => i <= 0 || i >= shown.length || text.slice(shown[i - 1]!.at, shown[i]!.at).includes('\n');
  const gap = (i: number): number => shown[i]!.left - shown[i - 1]!.right;
  // A line stretched to the edge of its column has the same wide space between all its words.
  const stretched = (i: number): boolean => {
    const beside = [i - 1, i + 1].filter((one) => !breaks(one));
    return beside.length > 0 && beside.every((one) => Math.abs(gap(one) - gap(i)) < 0.05 * gap(i));
  };
  shown.forEach((run, i) => {
    const last = line[line.length - 1];
    const parted = last !== undefined && (breaks(i) || (run.right < last.left && !LEFTWARD.test(run.text)) || (gap(i) > ASIDE * run.height && !stretched(i))
      || Math.abs(run.top + run.height - last.top - last.height) > (sameHeight(run, last) ? 0.6 : 1.2) * Math.min(run.height, last.height));
    if (last === undefined || parted) lines.push(line = [run]);
    else line.push(run);
  });
  const body = bodyOf(runs);
  return lines.map((parts) => {
    // A note mark, a big first letter or an address set in other letters does not say how high the line is.
    const set = parts.filter((part) => Math.abs(part.height - body) < 0.1).reduce((sum, part) => sum + part.text.length, 0);
    const height = set >= 10 ? body : bodyOf(parts);
    const own = parts.filter((part) => Math.abs(part.height - height) < 0.1);
    const main = own.reduce((most, part) => (part.text.length > most.text.length ? part : most));
    const notes = parts.flatMap((part, i): [number, number][] => {
      const before = parts.slice(0, i).findLast((one) => own.includes(one));
      const raised = part.height < 0.85 * height && part.top + part.height < main.top + 0.95 * height;
      const isNote = raised && NOTE.test(part.text.trim()) && AFTER_WORD.test(before?.text.trimEnd() ?? '');
      return isNote ? [[part.at, part.at + part.text.length]] : [];
    });
    const first = parts[0]!;
    const end = parts[parts.length - 1]!;
    return {
      text: plain(text.slice(first.at, end.at + end.text.length)).replace(/\s+/g, ' ').trim(), at: first.at, height, top: main.top,
      left: Math.min(...parts.map((part) => part.left)), right: Math.max(...parts.map((part) => part.right)), code: main.code, notes,
    };
  });
}

const sheets = new WeakMap<TextIndex, { size: string; sheet: Sheet }>();
/** The lines of a page as its text layer places them, measured once for each zoom and turn. `index` is the text of `layer`, the text layer. */
function sheetOf(index: TextIndex, layer: HTMLElement): Sheet {
  const page = layer.getBoundingClientRect();
  const turn = Number(layer.getAttribute('data-main-rotation') ?? 0);
  const size = `${page.width} ${page.height} ${turn}`;
  const kept = sheets.get(index);
  if (kept?.size === size) return kept.sheet;
  const runs: Line[] = [];
  const scanned: Line[] = [];
  index.nodes.forEach((node, i) => {
    const span = node.parentElement;
    if (span === null || node.data.trim() === '') return;
    const box = span.getBoundingClientRect();
    // The page may be turned; its lines are read as they stand on it upright.
    const [left, top, width, height] = turn === 90 ? [box.top - page.top, page.right - box.right, box.height, box.width]
      : turn === 180 ? [page.right - box.right, page.bottom - box.bottom, box.width, box.height]
        : turn === 270 ? [page.bottom - box.bottom, box.left - page.left, box.height, box.width]
          : [box.left - page.left, box.top - page.top, box.width, box.height];
    const run = { text: node.data, at: index.starts[i]!, left, right: left + width, top, height, code: span.style.fontFamily.includes('monospace'), notes: [] };
    runs.push(run);
    if (inScan(span)) scanned.push(run);
  });
  // The box of a word read in a picture is as tall as its own letters: "on" is lower than "high". The words of one size of print take one height.
  const middle = scanned.map((run) => run.height).sort((a, b) => a - b)[scanned.length >> 1] ?? 0;
  for (const run of scanned) {
    if (run.height < 0.6 * middle || run.height > 1.6 * middle) continue;
    run.top += run.height - middle;
    run.height = middle;
  }
  const sheet = { text: index.text, lines: segments(index.text, runs), height: turn === 90 || turn === 270 ? page.width : page.height };
  sheets.set(index, { size, sheet });
  return sheet;
}

/** Reads a selection on pages that follow each other, from `start` in the text of page `home` to `end` in that of page `last`, both places in `pages`. The
 *  place it gives is the part on page `home`, where a lookup is saved. */
export function readPrinted(pages: readonly { index: TextIndex; layer: HTMLElement }[], [home, start]: [number, number], [last, end]: [number, number]): Reading {
  const base = (page: number): number => pages.slice(0, page).reduce((sum, one) => sum + one.index.text.length, 0);
  const read = readLines(pages.map(({ index, layer }) => sheetOf(index, layer)), base(home) + start, base(last) + end);
  const { index } = pages[home]!;
  const on = read.at.map((one) => one - base(home));
  return {
    ...read,
    place(from, to) {
      let [a, b] = [from, to];
      while (a < b - 1 && on[a]! < 0) a++;
      while (b > a + 1 && on[b - 1]! >= index.text.length) b--;
      return { start: nodeAt(index, on[a]!, false)!, end: nodeAt(index, on[b - 1]! + 1, true)! };
    },
  };
}
