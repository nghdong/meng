import type { Capture } from '@meng/domain';
import { LIMITS } from '@meng/domain';
import { pattern } from './words.ts';

/** Where sentences end, in text as the reader sees it: a line break of the page's source is a space there, `\n` is a line the page breaks on purpose, and
 *  `PART` parts two blocks. */

/** What stands between two blocks of a reading: no sentence runs over it. */
export const PART = '\u2029';
/** A stop with the closing quotes, brackets and note marks after it, before a space or the end; or a line break. */
const STOP = (): RegExp => /[.!?…][.!?…"'”’»)\]]*(?:\[[\p{L}\d ,–-]{1,20}\]|[¹²³⁰⁴-⁹])*(?=\s|$)|[\n\u2029]/gu;
const before = (words: string, flags: string): (() => RegExp) => pattern(`(?:^|[\\s("“‘[-])(?:${words})\\.$`, flags);
/** Titles and Latin forms: a name or more of the sentence follows. Their case counts: "ten ft.", "MS." and "San Jose, CA." end one. */
const LEADS = before('Mr|Mrs|Ms|Mx|Dr|Prof|Rev|Fr|Hon|Gen|Col|Lt|Capt|Sgt|Maj|Cmdr|Sen|Rep|Gov|Pres|St|Mt|Ft|[Vv]s|v|[Cc]f|[Ee]\\.g|[Ii]\\.e|[Vv]iz|ca|[Aa]pprox|a\\.k\\.a|Messrs', 'u');
/** These go on only before a number: Fig. 3, No. 5, p. 47, Jan. 5. */
const COUNTS = before('Figs?|Nos?|pp?|Vols?|Ch|Chap|Secs?|Eqs?|Art|Ex|Tab|Refs?|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|ver|est|c', 'i');
/** An initial, dotted letters (U.S., Ph.D.), a company: the next word decides. */
const EITHER = before('\\p{Lu}|(?:\\p{L}{1,2}\\.)+\\p{L}{1,2}|Inc|Ltd|Co|Corp|Bros|etc|Jr|Sr|[Dd]ept|Univ|Ave|Blvd|Rd|tbsp|tsp|oz|lb|min|max|et al', 'u');
const CLOSES = before('etc|[ap]\\.m', 'i');
/** Words that open a sentence far more often than they follow a name in it. */
const OPENS = pattern('^["\'“‘(\\[]*(?:The|An?|Its?|He|She|They|We|You|I|This|That|These|Those|There|Here|His|Her|Their|Our|My|Your|In|On|At|By|For|From|With|To|Of|As|If|When|While|Where|Why|How|What|Who|Which'
  + '|But|And|Or|So|Yet|Then|After|Before|Since|Although|Though|Because|However|Moreover|Also|Not?|Nobody|Some|Many|Most|All|Both|Each|Every|One|Other|Another|Is|Are|Was|Were|Do|Does|Did|Can|Could|Will|Would'
  + '|Should|Have|Has|Had|Let|Please|See|Now|Today|Once|Despite|During|Under|Over|Until|Unlike|Meanwhile|Instead|Indeed|Perhaps|Just|Even|Only|Such|Prior)\\b', 'u');
const VIETNAMESE = (): RegExp => /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
/** A line that ends in one of these words goes on in the next. */
const HANGS = /\s(?:the|an?|of|by|and|or|than|which|is|are)\s*$/;
/** A line shorter than this was not wrapped: its writer ended it there, as in a chat, a lyric or a list. */
const WRAPPED = 45;
const RELATIVE = /^(?:which|whose|whom)\b/;
/** Lines that go on in small letters to a full stop: whoever writes one ends a sentence with it, not with the line. */
const TO_STOP = (): RegExp => /^(?: *["'“‘([]*\p{Ll}[^\n\u2029.]*\n)* *["'“‘([]*\p{Ll}[^\n\u2029]*\.(?:\s|$)/u;
const SMALL_NEXT = (): RegExp => /^["'“‘([]*\p{Ll}/u;

/** Whether the line that ends at `at` was only wrapped there: the first word of the next line would not have fitted on it. The width is that of the widest
 *  line around, in letters. */
function wrapped(text: string, at: number, line: string, next: string): boolean {
  const near = text.slice(Math.max(0, at - 600), at + 600).split(/[\n\u2029]/);
  if (near.length < 3 && line.length < 60) return false;
  const width = Math.max(...near.map((one) => one.trimEnd().length));
  const first = next.trimStart().split(/\s/, 1)[0]!.length;
  return width >= 40 && width <= 130 && line.trimEnd().length + 1 + first > width;
}
/** Whether the line break at `at` parts two sentences. It does unless the line was plainly wrapped, as in a mail or in text pasted with its breaks. */
export function lineEnds(text: string, at: number): boolean {
  if (text[at] === PART) return true;
  const line = text.slice(Math.max(text.lastIndexOf('\n', at - 1), text.lastIndexOf(PART, at - 1)) + 1, at);
  const next = text.slice(at + 1, at + 1_000).split(/[\n\u2029]/, 1)[0]!;
  if (line.trim() === '' || next.trim() === '' || /[.!?…:]["'”’)\]]*\s*$/.test(line)) return true;
  // A translation set under its sentence.
  if (VIETNAMESE().test(line) !== VIETNAMESE().test(next)) return true;
  return !((SMALL_NEXT().test(next.trimStart()) && (line.trim().length >= WRAPPED || TO_STOP().test(text.slice(at + 1, at + 1_000)))) || RELATIVE.test(next.trimStart()) || /[,;–—-]\s*$/.test(line) || HANGS.test(line) || wrapped(text, at, line, next));
}
/** Whether `stop`, found at `at`, ends a sentence. It does unless there is a reason to doubt it. */
function stopEnds(text: string, at: number, stop: string): boolean {
  const next = text.slice(at + stop.length, at + stop.length + 40).trimStart();
  const head = text.slice(Math.max(0, at - 18), at + 1);
  if (SMALL_NEXT().test(next) && !/^\p{Ll}+\p{Lu}|^(?:https?|www)\b/u.test(next)) {
    // People who write in lower case still end their sentences, so a small letter next counts only after a stop that is doubtful by itself.
    if (/["'”’)\]]$|…|\.\./.test(stop)) return false;
    const word = /([\p{L}.]+)[.!?]$/u.exec(head)?.[1] ?? '';
    if (/[!?]/.test(stop)) return !/^\p{Lu}/u.test(word) || /^\p{Lu}+$/u.test(word);
    return !(LEADS().test(head) || COUNTS().test(head) || EITHER().test(head) || word.includes('.') || (word !== '' && !/[aeiouy]/i.test(word)));
  }
  if (!/^\.["'”’)\]]*$/.test(stop)) return true;
  if (stop === '.') {
    if (CLOSES().test(head)) return true;
    if (LEADS().test(head)) return /\bSt\.$/.test(head) && OPENS().test(next);
    if (EITHER().test(head)) return next === '' || OPENS().test(next);
  }
  return !(COUNTS().test(head) && /^["'“‘([]*(?:\d|[ivxlc]+\b)/i.test(next));
}
/** Farther than this from the word, no sentence is looked for: `LIMITS.sentence` would cut it anyway. */
const REACH = 3_000;
/** The sentence of `text` that holds the characters from `start` to `end`, or the sentences when they run over several. */
export function sentenceAt(text: string, start: number, end: number): [number, number] {
  let last = end;
  while (last > start && /\s/.test(text[last - 1]!)) last--;
  let from = Math.max(0, start - REACH);
  const stop = STOP();
  stop.lastIndex = from;
  for (let found = stop.exec(text); found !== null && found.index < last + REACH; found = stop.exec(text)) {
    const at = found.index + found[0].length;
    if (!(/[\n\u2029]/.test(found[0]) ? lineEnds(text, found.index) : stopEnds(text, found.index, found[0]))) continue;
    if (at <= start) from = at;
    else if (at >= last) return [from, at];
  }
  return [from, Math.min(text.length, last + REACH)];
}

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** `text`, its spaces squashed, cut to `limit` around the characters from `start` to `end`, between words. */
export function around(text: string, start: number, end: number, limit: number): string {
  const whole = flat(text);
  if (whole.length <= limit) return whole;
  const [head, own, tail] = [flat(text.slice(0, start)), text.slice(start, end), flat(text.slice(end))];
  const room = Math.max(0, limit - flat(own).length - 4);
  // What one side leaves free goes to the other.
  const left = Math.min(head.length, Math.max(Math.floor(room / 2), room - tail.length));
  const right = Math.min(tail.length, room - left);
  const opened = left === head.length ? head : `…${head.slice(head.length - left).replace(/^\S*\s/, '')}`;
  const closed = right === tail.length ? tail : `${tail.slice(0, right).replace(/\s\S*$/, '')}…`;
  return `${opened}${/\s$/.test(text.slice(0, start)) || /^\s/.test(own) ? ' ' : ''}${flat(own)}${/\s$/.test(own) || /^\s/.test(text.slice(end)) ? ' ' : ''}${closed}`.trim().slice(0, limit);
}

/** What a lookup of the characters from `start` to `end` of `text` says about where they stand: the sentence and the paragraph around them, cut around the word
 *  when they are too long, and the text on each side. `bounds` is the paragraph. In code, a line is a sentence. */
export function contextOf(text: string, start: number, end: number, bounds: [number, number] = [0, text.length], code = false): Capture['context'] {
  const paragraph = text.slice(...bounds);
  const [a, b] = [start - bounds[0], end - bounds[0]];
  const next = paragraph.indexOf('\n', b);
  const [from, to] = code ? [paragraph.lastIndexOf('\n', a - 1) + 1, next === -1 ? paragraph.length : next] : sentenceAt(paragraph, a, b);
  return {
    sentence: around(paragraph.slice(from, to), a - from, b - from, LIMITS.sentence),
    paragraph: around(paragraph, a, b, LIMITS.paragraph),
    before: flat(text.slice(Math.max(0, start - LIMITS.neighbor), start)).slice(-LIMITS.neighbor),
    after: flat(text.slice(end, end + LIMITS.neighbor)).slice(0, LIMITS.neighbor),
  };
}
