/** YouTube's captions, joined back into sentences. YouTube cuts captions into lines of a few words wherever the line is full, so one sentence lies across several
 *  lines and a line holds the end of one sentence and the start of the next. Meng shows, replays and looks up by the sentence instead.
 *  This file is pure: it reads the `json3` captions and the track list, and touches neither the DOM nor the network. */

/** One event of the `json3` captions. A track heard by a machine has one `segs` entry per word, with the word's offset in the event; a written track has one
 *  entry per cue. An `aAppend` event only ends a line. */
export interface CaptionEvent { tStartMs?: number; dDurationMs?: number; aAppend?: number; segs?: Array<{ utf8?: string; tOffsetMs?: number }> }
/** `opens`: a speaker mark stood before the word, so it starts a sentence whatever the punctuation says. */
export interface Word { text: string; from: number; to: number; opens: boolean }
export interface Timed { from: number; to: number; text: string }
/** What shows at one time: at most two lines of about `LINE` characters. `vietnamese` is the translation of its sentence, or of its part of a long one. */
export interface Unit { from: number; to: number; lines: string[]; vietnamese: string | null }
/** A sentence, or two short ones said in one breath. Its text is one block of the page, so a lookup's context is the whole sentence. */
export interface Sentence { from: number; to: number; units: Unit[] }

export const LINE = 42;
const UNIT = 2 * LINE;
/** A sentence longer than this is cut at its longest pause: the lookup's context has a limit, and nobody holds eighty words in mind. */
const MOST_WORDS = 60;

const ZERO_WIDTH = /[\u200b-\u200f\u2028\u202a-\u202e\u2060\ufeff]/g;
/** `[Music]`, `[Applause]`, `(Laughter)` and music notes say what is heard, not what is said. `[ __ ]`, a word YouTube bleeped, stays, and so does a spoken aside in
 *  brackets, which does not read like a label: one or two words, the first with a capital. */
const NOISE = /\[[^\]]*\p{L}[^\]]*\]|\((?!I\b)\p{Lu}\p{Ll}+(?: \p{Ll}+)?\)|[♪♫]+/gu;
const DASH_AT_START = /^\s*[-–—]\s+/;
const ONLY_PUNCTUATION = /^[.,!?;:…]+$/;

export function wordsOf(events: readonly CaptionEvent[]): Word[] {
  const words: Array<Word & { alone: boolean }> = [];
  let opens = false;
  for (const event of events) {
    if (event.segs === undefined || typeof event.tStartMs !== 'number') continue;
    const start = event.tStartMs;
    const end = start + (event.dDurationMs ?? 0);
    const segs = event.segs.map((seg) => ({ text: (seg.utf8 ?? '').replace(ZERO_WIDTH, ''), at: start + (seg.tOffsetMs ?? 0) }));
    for (let s = 0; s < segs.length; s++) {
      const until = Math.max(segs[s]!.at, s + 1 < segs.length ? segs[s + 1]!.at : end);
      const whole = segs[s]!.text;
      const span = until - segs[s]!.at;
      let lineAt = 0;
      for (const line of whole.split('\n')) {
        const said = line.replace(NOISE, (noise) => ' '.repeat(noise.length));
        const dash = DASH_AT_START.exec(said)?.[0].length ?? 0;
        if (dash > 0) opens = true;
        const tokens = [...said.slice(dash).matchAll(/\S+/g)];
        for (const token of tokens) {
          let text = token[0];
          if (text.startsWith('>>')) {
            opens = true;
            text = text.replace(/^>+/, '');
            if (text === '') continue;
          }
          const last = words.at(-1);
          if (ONLY_PUNCTUATION.test(text) && last !== undefined) {
            last.text += text;
            continue;
          }
          // A machine-heard word is alone in its entry and starts with it; the words of a written cue are spread over the cue by their place in it.
          const alone = whole.trim() === token[0];
          const at = lineAt + dash + token.index;
          words.push({
            text, opens, alone,
            from: alone ? segs[s]!.at : Math.round(segs[s]!.at + span * (at / whole.length)),
            to: alone ? until : Math.round(segs[s]!.at + span * ((at + token[0].length) / whole.length)),
          });
          opens = false;
        }
        lineAt += line.length + 1;
      }
    }
  }
  // A word heard by a machine carries only its start. It ends where the next one starts, and no later than a word of its length takes to say.
  return words.map(({ alone, ...word }, at) => {
    const next = words[at + 1]?.from ?? Infinity;
    const to = alone ? Math.min(next, word.from + Math.max(400, 90 * word.text.length)) : Math.min(word.to, Math.max(next, word.from));
    return { ...word, to: Math.max(to, word.from) };
  });
}

const END = /[.!?…]+["'”’)\]]*$/;
const ABBREVIATION = /^(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|no|inc|ltd|e\.g|i\.e|u\.s|u\.k|a\.m|p\.m|[a-z])\.$/i;
const LOWER_START = /^["'“‘(]*\p{Ll}/u;
const UPPER_START = /^["'“‘(]*\p{Lu}/u;
const ends = (word: Word): boolean => END.test(word.text) && !ABBREVIATION.test(word.text);

/** Old machine-heard tracks have no punctuation at all (two full stops in 2,300 words); newer ones and written ones do. */
export const punctuated = (words: readonly Word[]): boolean => words.length > 0 && words.filter(ends).length * 150 >= words.length;

/** The silence before word `at`, with what the word before it takes to say taken off its start-to-start distance. */
const pause = (words: readonly Word[], at: number): number => words[at]!.from - words[at - 1]!.from - 65 * words[at - 1]!.text.length;

/** Where sentences start, by the punctuation. A full stop before a lower-case word is an abbreviation or an ellipsis, in a track that writes its sentences with capitals. */
function byPunctuation(words: readonly Word[]): number[] {
  let capitals = 0;
  let after = 0;
  for (let at = 1; at < words.length; at++) {
    if (!ends(words[at - 1]!)) continue;
    after++;
    if (UPPER_START.test(words[at]!.text)) capitals++;
  }
  const cased = capitals * 2 >= after;
  const starts = [0];
  for (let at = 1; at < words.length; at++) {
    if (words[at]!.opens || (ends(words[at - 1]!) && !(cased && LOWER_START.test(words[at]!.text)))) starts.push(at);
  }
  return starts;
}
/** Where sentences start in a track with no punctuation, when nothing better is known: at the long pauses. */
function byPauses(words: readonly Word[]): number[] {
  const starts = [0];
  for (let at = 1; at < words.length; at++) if (words[at]!.opens || pause(words, at) >= 500) starts.push(at);
  return starts;
}
/** Where sentences start in a track with no punctuation, guided by a translation that has it: YouTube translates such a track sentence by sentence, so each translated
 *  sentence's start names a sentence start here, to about a second. The start is the pause nearest to 0.6 s after it, long pauses first. On a 15-minute speech with
 *  written captions to compare with, two starts in three fell on the right word and most of the rest one word early. */
function byGuide(words: readonly Word[], guide: readonly number[]): number[] {
  /** The best start for a sentence the translation starts at `time`, among the words before `before`. */
  const near = (time: number, before: number): number => {
    let best = -1;
    let bestScore = -Infinity;
    for (let at = 1; at < before && words[at]!.from <= time + 2600; at++) {
      if (words[at]!.from < time - 900) continue;
      const gap = pause(words, at);
      if (gap < 150) continue;
      const score = gap - 0.5 * Math.abs(words[at]!.from - time - 600);
      if (score > bestScore) {
        bestScore = score;
        best = at;
      }
    }
    return best;
  };
  const picks = guide.slice(1).map((time) => near(time, words.length));
  // Two short sentences in a row ("Thank you. Thank you very much.") reach for the same pause: the first of them takes the pause before it.
  for (let at = picks.length - 2; at >= 0; at--) if (picks[at] !== -1 && picks[at] === picks[at + 1]) picks[at] = near(guide[at + 1]!, picks[at]!);
  const starts = new Set([0, ...picks.filter((pick) => pick !== -1)]);
  for (let at = 1; at < words.length; at++) if (words[at]!.opens) starts.add(at);
  return [...starts].sort((a, b) => a - b);
}
/** Cuts `[from, to)` at its longest pause until no part holds more than `MOST_WORDS`. */
function capped(words: readonly Word[], from: number, to: number): number[] {
  if (to - from <= MOST_WORDS) return [from];
  let best = from + 1;
  for (let at = from + 8; at < to - 8; at++) if (pause(words, at) > pause(words, best) || best < from + 8) best = at;
  return [...capped(words, from, best), ...capped(words, best, to)];
}

const CLAUSE_END = /[,;:—–]["'”’)]*$/;
const CONJUNCTIONS = new Set(['and', 'but', 'or', 'so', 'because', 'that', 'which', 'who', 'when', 'where', 'while', 'if', 'although', 'though', 'since', 'unless', 'until', 'before', 'after', 'than', 'as', 'then']);
const PREPOSITIONS = new Set(['to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'about', 'into', 'over', 'by', 'like', 'through', 'between', 'without', 'under', 'against', 'during', 'around']);
/** Words that belong with the word after them: a line does not end on one. */
const LEADING = new Set(['a', 'an', 'the', 'my', 'your', 'his', 'her', 'our', 'their', 'its', 'this', 'these', 'those', 'is', 'are', 'was', 'were', 'be', 'been', 'am', "i'm", 'very', 'not', ...CONJUNCTIONS, ...PREPOSITIONS]);
const bare = (word: Word): string => word.text.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}']+$/gu, '');
/** How well the text breaks before word `at`: after a clause's punctuation, before a word that opens a clause, at a pause, and not between a word and the one it leads. */
function breakScore(words: readonly Word[], at: number): number {
  const before = words[at - 1]!;
  const word = bare(words[at]!);
  return (END.test(before.text) ? 4 : CLAUSE_END.test(before.text) ? 3 : 0)
    + (CONJUNCTIONS.has(word) ? 2 : PREPOSITIONS.has(word) ? 1 : 0)
    + Math.min(2, Math.max(0, pause(words, at)) / 300)
    - (LEADING.has(bare(before)) && !CLAUSE_END.test(before.text) && !END.test(before.text) ? 3 : 0);
}
const textOf = (words: readonly Word[], from: number, to: number): string => words.slice(from, to).map((word) => word.text).join(' ');
/** Lengths of `words[0..at)` joined by spaces, so the length of any stretch is one subtraction. */
function lengths(words: readonly Word[]): number[] {
  const sums = [0];
  for (const word of words) sums.push(sums.at(-1)! + word.text.length + 1);
  return sums;
}

function linesOf(words: readonly Word[], from: number, to: number, sums: readonly number[]): string[] {
  const total = sums[to]! - sums[from]! - 1;
  if (total <= LINE) return [textOf(words, from, to)];
  let best = -1;
  let bestScore = -Infinity;
  for (let at = from + 1; at < to; at++) {
    const left = sums[at]! - sums[from]! - 1;
    const right = total - left - 1;
    const over = Math.max(0, left - LINE) + Math.max(0, right - LINE);
    const score = breakScore(words, at) - 4 * (Math.abs(left - right) / total) - over;
    if (score > bestScore) {
      bestScore = score;
      best = at;
    }
  }
  return best === -1 ? [textOf(words, from, to)] : [textOf(words, from, best), textOf(words, best, to)];
}
function unitsOf(words: readonly Word[], from: number, to: number, sums: readonly number[]): Unit[] {
  const units: Unit[] = [];
  let start = from;
  while (start < to) {
    const rest = sums[to]! - sums[start]! - 1;
    let end = to;
    if (rest > UNIT) {
      const target = rest / Math.ceil(rest / (UNIT - 8));
      let bestScore = -Infinity;
      end = start + 1;
      for (let at = start + 1; at < to; at++) {
        const left = sums[at]! - sums[start]! - 1;
        if (left > UNIT) break;
        const score = left < 16 || rest - left < 12 ? -100 + left : breakScore(words, at) - 4 * (Math.abs(left - target) / target);
        if (score > bestScore) {
          bestScore = score;
          end = at;
        }
      }
    }
    units.push({ from: words[start]!.from, to: words[end - 1]!.to, lines: linesOf(words, start, end, sums), vietnamese: null });
    start = end;
  }
  return units;
}

/** `guide`: the starts of a translation's sentences, used only when `words` has no punctuation of its own. */
export function sentencesOf(words: readonly Word[], guide: readonly number[] | null = null): Sentence[] {
  if (words.length === 0) return [];
  const rough = punctuated(words) ? byPunctuation(words) : guide !== null && guide.length > 1 ? byGuide(words, guide) : byPauses(words);
  const starts = rough.flatMap((start, at) => capped(words, start, rough[at + 1] ?? words.length));
  const sums = lengths(words);
  // Short sentences said in one breath ("Thank you. Thank you.") show together: one flashing by alone cannot be read, let alone clicked.
  const blocks: Array<[number, number]> = [];
  for (let at = 0; at < starts.length; at++) {
    const from = starts[at]!;
    const to = starts[at + 1] ?? words.length;
    const last = blocks.at(-1);
    if (last !== undefined && !words[from]!.opens && sums[to]! - sums[last[0]]! - 1 <= LINE && words[from]!.from - words[last[1] - 1]!.to < 800) last[1] = to;
    else blocks.push([from, to]);
  }
  return blocks.map(([from, to]) => ({ from: words[from]!.from, to: words[to - 1]!.to, units: unitsOf(words, from, to, sums) }));
}

/** A translated track as sentences. Its words carry times spread over the original's lines, good to about half a second. */
export function timedSentences(words: readonly Word[]): Timed[] {
  const out: Timed[] = [];
  let from = 0;
  for (let at = 0; at < words.length; at++) {
    if (at + 1 < words.length && !END.test(words[at]!.text)) continue;
    out.push({ from: words[from]!.from, to: words[at]!.to, text: textOf(words, from, at + 1) });
    from = at + 1;
  }
  return out;
}

const overlap = (a: { from: number; to: number }, b: { from: number; to: number }): number => Math.min(a.to, b.to) - Math.max(a.from, b.from);
/** A translation this long takes more than two lines under the subtitle, so a long sentence's translation is dealt out over its units. */
const MOST_VIETNAMESE = 110;
/** Cuts `text` into `shares.length` parts of about those shares, after a comma where one is near, else at a space. Null when a part would be a scrap. */
function dealt(text: string, shares: readonly number[]): string[] | null {
  const parts: string[] = [];
  let from = 0;
  let sum = 0;
  for (const share of shares.slice(0, -1)) {
    sum += share;
    const ideal = Math.round(text.length * sum);
    const reach = Math.round(text.length * 0.12);
    let cut = -1;
    for (let at = Math.max(from + 1, ideal - reach); at <= Math.min(text.length - 1, ideal + reach); at++) {
      if (text[at] !== ' ') continue;
      const comma = /[,;:]/.test(text[at - 1]!);
      const better = cut === -1 || (comma && !/[,;:]/.test(text[cut - 1]!)) || (comma === /[,;:]/.test(text[cut - 1]!) && Math.abs(at - ideal) < Math.abs(cut - ideal));
      if (better) cut = at;
    }
    if (cut === -1 || cut - from < 12) return null;
    parts.push(text.slice(from, cut));
    from = cut + 1;
  }
  if (text.length - from < 12) return null;
  return [...parts, text.slice(from)];
}
/** Gives each sentence the translation of the same stretch of the video. A translated sentence goes to the sentence it overlaps most. A sentence left with none (the
 *  translation joined it to its neighbour) shows the one it lies under. */
export function withVietnamese(sentences: readonly Sentence[], vietnamese: readonly Timed[]): Sentence[] {
  const given: string[][] = sentences.map(() => []);
  let at = 0;
  for (const one of vietnamese) {
    while (at + 1 < sentences.length && sentences[at]!.to <= one.from) at++;
    let best = at;
    for (let next = at; next < sentences.length && sentences[next]!.from < one.to; next++) if (overlap(sentences[next]!, one) > overlap(sentences[best]!, one)) best = next;
    if (sentences.length > 0 && overlap(sentences[best]!, one) > -1500) given[best]!.push(one.text);
  }
  let under = 0;
  return sentences.map((sentence, index) => {
    let text = given[index]!.join(' ');
    if (text === '') {
      while (under + 1 < vietnamese.length && vietnamese[under]!.to <= sentence.from) under++;
      const cover = vietnamese[under];
      if (cover !== undefined && overlap(cover, sentence) * 2.5 >= sentence.to - sentence.from) text = cover.text;
    }
    if (text === '') return { ...sentence, units: sentence.units.map((unit) => ({ ...unit, vietnamese: null })) };
    const whole = sentence.to - sentence.from || 1;
    const parts = sentence.units.length > 1 && text.length > MOST_VIETNAMESE
      ? dealt(text, sentence.units.map((unit, order) => ((sentence.units[order + 1]?.from ?? sentence.to) - (order === 0 ? sentence.from : unit.from)) / whole))
      : null;
    return { ...sentence, units: sentence.units.map((unit, order) => ({ ...unit, vietnamese: parts?.[order] ?? text })) };
  });
}

/** The unit to show at `time`, as an index into `units`, or -1 in a silence. A unit shows a little before its first word, and stays until the next one when that comes
 *  within two seconds, else for 0.7 s after its last word. */
export function unitAt(units: readonly { from: number; to: number }[], time: number): number {
  let low = 0;
  let high = units.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (units[middle]!.from - 120 <= time) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  if (found === -1) return -1;
  const { to } = units[found]!;
  const next = (units[found + 1]?.from ?? Infinity) - 120;
  return time < (next <= to + 2000 ? Math.max(next, to) : to + 700) ? found : -1;
}

/** One caption track of the player's list. `kind` is `asr` for a track heard by a machine. */
export interface CaptionTrack { baseUrl: string; languageCode: string; kind: string | null; translatable: boolean }
export interface TrackList { videoId: string; live: boolean; tracks: CaptionTrack[] }
/** What the page-world script answers is the page's word, so every field is checked, and a track's address must be YouTube's own caption endpoint. */
export function trackListOf(value: unknown, origin: string): TrackList | null {
  if (typeof value !== 'object' || value === null) return null;
  const { videoId, live, tracks } = value as { videoId?: unknown; live?: unknown; tracks?: unknown };
  if (typeof videoId !== 'string' || !Array.isArray(tracks)) return null;
  return {
    videoId, live: live === true,
    tracks: (tracks as unknown[]).flatMap((one) => {
      const { baseUrl, languageCode, kind, translatable } = (typeof one === 'object' && one !== null ? one : {}) as Record<string, unknown>;
      if (typeof baseUrl !== 'string' || typeof languageCode !== 'string') return [];
      let url: URL;
      try {
        url = new URL(baseUrl, origin);
      } catch {
        return [];
      }
      if (url.origin !== origin || url.pathname !== '/api/timedtext' || url.searchParams.get('v') !== videoId) return [];
      return [{ baseUrl: url.href, languageCode, kind: typeof kind === 'string' ? kind : null, translatable: translatable === true }];
    }),
  };
}
/** The English to show: a written track before a machine-heard one. The Vietnamese is the video's own written Vietnamese track when it has one, which a person wrote
 *  (`vietnamese`). Otherwise it is YouTube's translation (`translated`), taken from the machine-heard track when there is one, because YouTube translates that one
 *  sentence by sentence and a written one cue by cue, which is the half-sentence translation Meng exists to avoid. */
export function pickTracks(tracks: readonly CaptionTrack[]): { english: CaptionTrack; translated: CaptionTrack | null; vietnamese: CaptionTrack | null } | null {
  const english = tracks.filter((track) => /^en(-|$)/i.test(track.languageCode));
  const written = english.find((track) => track.kind !== 'asr');
  const heard = english.find((track) => track.kind === 'asr') ?? tracks.find((track) => track.kind === 'asr');
  const shown = written ?? heard;
  if (shown === undefined || !/^en(-|$)/i.test(shown.languageCode)) return null;
  const source = [heard, shown].find((track) => track?.translatable === true) ?? null;
  return { english: shown, translated: source, vietnamese: tracks.find((track) => /^vi(-|$)/i.test(track.languageCode) && track.kind !== 'asr') ?? null };
}
/** A track's own address answers with an empty body. The player's request for its captions carries the proof YouTube asks for (`pot` and its companions), so the
 *  address to read is the track's, with every parameter of the player's request that the track's lacks. */
export function captionsUrl(track: CaptionTrack, playerUrl: string, translateTo: string | null): string {
  const url = new URL(track.baseUrl);
  const TRACK_OWN = new Set(['lang', 'kind', 'name', 'tlang', 'variant', 'fmt', 'v']);
  for (const [name, value] of new URL(playerUrl).searchParams) if (!TRACK_OWN.has(name) && !url.searchParams.has(name)) url.searchParams.set(name, value);
  url.searchParams.set('fmt', 'json3');
  if (translateTo === null) url.searchParams.delete('tlang');
  else url.searchParams.set('tlang', translateTo);
  return url.href;
}
/** The video a watch page shows, or null on any other page of YouTube (the home page, a channel, Shorts, an embed). */
export function watchId(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.hostname !== 'www.youtube.com' || url.pathname !== '/watch') return null;
  const id = url.searchParams.get('v');
  return id !== null && /^[\w-]{6,20}$/.test(id) ? id : null;
}
