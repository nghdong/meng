import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CaptionEvent, Sentence } from '../src/content/captions.ts';
import { pageAddress } from '../src/content/address.ts';
import { LINE, NUDGE, PAGE, SNAP, captionsUrl, dropAt, holds, languageName, offerOf, pagesOf, pickTracks, punctuated, sentencesOf, timedSentences, trackListOf, unitAt, watchId, withVietnamese, wordsOf } from '../src/content/captions.ts';

/** A machine-heard track the way YouTube sends it: lines of `perLine` words, one `segs` entry per word with its offset, and an `aAppend` event after each line.
 *  A `|` in `text` is a silence of `pauseMs`. Each word takes 300 ms. */
function heard(text: string, perLine = 6, startMs = 1000, pauseMs = 1200): CaptionEvent[] {
  const events: CaptionEvent[] = [];
  let at = startMs;
  let line: Array<{ utf8: string; at: number }> = [];
  const flush = (): void => {
    if (line.length === 0) return;
    const from = line[0]!.at;
    events.push({ tStartMs: from, dDurationMs: 4000, segs: line.map((seg, order) => ({ utf8: order === 0 ? seg.utf8 : ` ${seg.utf8}`, ...(order === 0 ? {} : { tOffsetMs: seg.at - from }) })) });
    events.push({ tStartMs: at, dDurationMs: 2000, aAppend: 1, segs: [{ utf8: '\n' }] });
    line = [];
  };
  for (const token of text.split(/\s+/)) {
    if (token === '|') {
      at += pauseMs;
      continue;
    }
    line.push({ utf8: token, at });
    at += 300;
    if (line.length === perLine) flush();
  }
  flush();
  return events;
}
/** A written track: one event per cue, the whole cue in one `segs` entry, lines parted by a newline. */
const written = (cues: Array<[number, number, string]>): CaptionEvent[] => cues.map(([from, to, utf8]) => ({ tStartMs: from, dDurationMs: to - from, segs: [{ utf8 }] }));
const textOf = (sentence: Sentence): string => sentence.units.flatMap((unit) => unit.lines).join(' ');

test('a sentence cut over three caption lines comes back as one sentence, and a line that holds two sentences is parted', () => {
  const events = heard('The river was low that summer, and the boats stayed tied to the old stone wall. Nobody minded. We walked across the dry bed every evening to buy bread.');
  const words = wordsOf(events);
  assert.equal(words.length, 29);
  assert.ok(punctuated(words));
  const sentences = sentencesOf(words);
  assert.deepEqual(sentences.map(textOf), [
    'The river was low that summer, and the boats stayed tied to the old stone wall.',
    'Nobody minded.',
    'We walked across the dry bed every evening to buy bread.',
  ]);
  assert.equal(sentences[0]!.from, 1000);
  assert.equal(sentences[1]!.from, 1000 + 16 * 300);
});

test('a unit is at most two lines of about 42 characters, broken where a clause ends, and a long sentence takes several units', () => {
  const words = wordsOf(heard('When the rain finally came, it fell for nine days without a break, and the river that everyone had laughed at in July rose over the wall, through the market, and into the cellar of the bakery where we bought our bread.'));
  const [sentence] = sentencesOf(words);
  assert.ok(sentence!.units.length >= 3);
  for (const unit of sentence!.units) {
    assert.ok(unit.lines.length <= 2);
    for (const line of unit.lines) assert.ok(line.length <= LINE + 6, line);
  }
  assert.deepEqual(sentence!.units[0]!.lines, ['When the rain finally came,', 'it fell for nine days without a break,']);
  const articles = sentence!.units.flatMap((unit) => unit.lines).filter((line) => /\b(the|a|of|to|in)$/.test(line));
  assert.deepEqual(articles, [], 'no line ends on a word that leads the next one');
  assert.equal(sentence!.units[0]!.from, sentence!.from);
  assert.equal(sentence!.units.at(-1)!.to, sentence!.to);
});

test('an abbreviation and a full stop before a lower-case word do not end a sentence; a speaker mark does', () => {
  const words = wordsOf(heard('We met Dr. Lan at the station e.g. the old one near the bridge >> and who paid for the tickets? >> I did.'));
  assert.deepEqual(sentencesOf(words).map(textOf), ['We met Dr. Lan at the station e.g. the old one near the bridge', 'and who paid for the tickets?', 'I did.']);
});

test('what is heard and not said is dropped: [Music], [Applause], (Laughter), music notes; a bleeped word stays', () => {
  const words = wordsOf(heard('[Music] Good evening everyone. [Applause] That was a [ __ ] long ♪ week.'));
  assert.equal(words.map((word) => word.text).join(' '), 'Good evening everyone. That was a [ __ ] long week.');
  const talk = wordsOf(written([[0, 2000, '(Laughter) There is a difference.'], [2000, 4000, '(Music ends)\nIt works (I think) on Mondays.'], [4000, 5000, '(Cười)'], [5000, 7000, 'Cảm ơn (Vỗ tay) các bạn.']]));
  assert.equal(talk.map((word) => word.text).join(' '), 'There is a difference. It works (I think) on Mondays. Cảm ơn các bạn.', 'a label in round brackets goes, a spoken aside stays');
});

test('a written cue has no word times: they are spread over the cue by position, and a dash at the start of a line is a speaker', () => {
  const words = wordsOf(written([[2000, 5000, 'The ferry leaves at six\nand comes back'], [5000, 8000, 'after dark.\n- Is there a later one?'], [8000, 9000, '- No.']]));
  assert.equal(words[0]!.from, 2000);
  assert.ok(words[4]!.from > 3000 && words[4]!.from < 4000, 'the fifth word of eight starts past the middle of the cue');
  assert.equal(words.at(-1)!.to, 9000);
  const sentences = sentencesOf(words);
  assert.deepEqual(sentences.map(textOf), ['The ferry leaves at six and comes back after dark.', 'Is there a later one?', 'No.']);
  assert.ok(sentences[1]!.from >= 5000 && sentences[1]!.from < 8000);
});

test('short sentences said in one breath show together, and stay apart after a pause or a speaker mark', () => {
  const together = sentencesOf(wordsOf(heard('Thank you. Thank you very much. | Please sit down.')));
  assert.deepEqual(together.map(textOf), ['Thank you. Thank you very much.', 'Please sit down.']);
  const apart = sentencesOf(wordsOf(heard('Ready? >> Yes. >> Go.')));
  assert.equal(apart.length, 3);
});

test('a track with no punctuation follows the sentence starts of its translation, at the pause nearest to each', () => {
  const english = heard('i grew up beside a river | and every summer it almost disappeared | my father kept a small boat there | he never once took it out');
  const words = wordsOf(english);
  assert.equal(punctuated(words), false);
  // The translation's sentences start a little before the second and fourth pauses end: it joined the first two clauses, as a translator would.
  const starts = [1000, words[13]!.from - 500, words[20]!.from - 300];
  assert.deepEqual(sentencesOf(words, starts).map(textOf), [
    'i grew up beside a river and every summer it almost disappeared',
    'my father kept a small boat there',
    'he never once took it out',
  ]);
  const thanks = wordsOf(heard('and that is where the story ends | thank you | thank you all very much for listening tonight | any questions'));
  const guide = [1000, thanks[7]!.from + 250, thanks[9]!.from + 250, thanks[17]!.from + 250];
  assert.deepEqual(sentencesOf(thanks, guide).map(textOf), ['and that is where the story ends', 'thank you', 'thank you all very much for listening tonight', 'any questions'],
    'two short sentences in a row do not share one pause');
  assert.deepEqual(sentencesOf(words).map(textOf), [
    'i grew up beside a river', 'and every summer it almost disappeared', 'my father kept a small boat there', 'he never once took it out',
  ], 'with no translation to follow, the long pauses part it');
});

test('a run of more than sixty words with no sentence end is cut at its longest pause', () => {
  const run = Array.from({ length: 80 }, (_, at) => (at === 41 ? '| word' : 'word')).join(' ');
  const sentences = sentencesOf(wordsOf(heard(`${run}. And then it ended. It really did end. Yes it did end.`)));
  assert.equal(sentences[0]!.units.flatMap((unit) => unit.lines).join(' ').split(' ').length, 41);
});

test('each sentence gets the translation of the same stretch of video, whole, even when the translation is cut at other places', () => {
  const sentences = sentencesOf(wordsOf(heard('The river was low that summer. Nobody minded at all. We walked across the dry bed every evening to buy bread.')));
  assert.equal(sentences.length, 3);
  // The translated track is spread over the original's lines, so its sentence times are off by a few hundred milliseconds.
  const vietnamese = timedSentences(wordsOf(written([
    [800, 2900, 'Mùa hè năm ấy nước sông'], [2900, 4500, 'rất cạn. Chẳng ai bận tâm cả.'], [4500, 7900, 'Chiều nào chúng tôi cũng đi bộ qua lòng sông khô để mua bánh mì.'],
  ])));
  assert.deepEqual(vietnamese.map((one) => one.text), ['Mùa hè năm ấy nước sông rất cạn.', 'Chẳng ai bận tâm cả.', 'Chiều nào chúng tôi cũng đi bộ qua lòng sông khô để mua bánh mì.']);
  const joined = withVietnamese(sentences, vietnamese);
  assert.deepEqual(joined.map((sentence) => sentence.units[0]!.vietnamese), vietnamese.map((one) => one.text));
});

test('a translation that joins two sentences shows under both, and a long one is dealt out over the units at its commas', () => {
  const sentences = sentencesOf(wordsOf(heard('The ferry was late again that morning. | So we waited by the gate for a while.')));
  const both = withVietnamese(sentences, [{ from: 1000, to: sentences[1]!.to, text: 'Sáng hôm đó phà lại trễ, nên chúng tôi đứng chờ ở cổng một lúc.' }]);
  assert.deepEqual(both.map((sentence) => sentence.units[0]!.vietnamese), Array(2).fill('Sáng hôm đó phà lại trễ, nên chúng tôi đứng chờ ở cổng một lúc.'));

  const [long] = sentencesOf(wordsOf(heard('When the rain finally came, it fell for nine days without a break, and the river that everyone had laughed at in July rose over the wall and into the cellar.')));
  const text = 'Khi cơn mưa cuối cùng cũng đến, nó rơi suốt chín ngày không ngớt, và con sông mà ai cũng cười nhạo hồi tháng Bảy đã dâng qua bức tường rồi tràn vào hầm chứa.';
  const [dealt] = withVietnamese([long!], [{ from: long!.from, to: long!.to, text }]);
  const parts = dealt!.units.map((unit) => unit.vietnamese);
  assert.equal(parts.join(' '), text);
  assert.ok(parts.length >= 2 && parts[0]!.endsWith(','), parts[0]!);
  assert.deepEqual(withVietnamese([long!], []).flatMap((sentence) => sentence.units.map((unit) => unit.vietnamese)), long!.units.map(() => null));
});

test('a written track keeps the cues its writer made: a unit starts where a cue starts, at the cue\'s own time, and breaks a line where the cue does', () => {
  const cues: Array<[number, number, string]> = [
    [4000, 9500, 'When the harbour froze that winter,\nthe fishermen of the northern villages'],
    [9500, 12_600, 'pulled their boats up onto the beach'],
    [12_600, 15_800, 'and waited for the ice to break.'],
    [16_200, 19_000, 'Nobody could say how long it would last.'],
  ];
  const sentences = sentencesOf(wordsOf(written(cues)));
  assert.equal(sentences.length, 2);
  const [first] = sentences;
  assert.deepEqual(first!.units.map((unit) => unit.from), [4000, 9500], 'each unit starts on a cue, never at a time guessed inside one');
  assert.deepEqual(first!.units[0]!.lines, ['When the harbour froze that winter,', 'the fishermen of the northern villages']);
  assert.deepEqual(first!.units[1]!.lines, ['pulled their boats up onto the beach', 'and waited for the ice to break.']);
  // A cue too long for one unit is still cut inside, at a clause.
  const [long] = sentencesOf(wordsOf(written([[0, 9000, 'When the rain finally came, it fell for nine days without a break, and the river rose over the old stone wall.']])));
  assert.ok(long!.units.length >= 2);
});

test('a written translation is dealt out at its own cues, so no word is cut in two, and its translator\'s credit before the talk is left out', () => {
  const cues: Array<[number, number, string]> = [
    [8000, 13_500, 'The committee spent three long years\nwriting the report on rural schools,'],
    [13_500, 17_000, 'and almost nobody in the capital read it.'],
  ];
  const sentences = sentencesOf(wordsOf(written(cues)));
  assert.equal(sentences[0]!.units.length, 2);
  const vietnamese = timedSentences(wordsOf(written([
    [0, 6000, 'Người dịch: Trần Văn A\nNgười duyệt: Lê Thị B'],
    [8000, 13_500, 'Ủy ban đã mất ba năm dài để viết bản\nbáo cáo về các trường học nông thôn'],
    [13_500, 17_000, 'vậy mà gần như không ai ở thủ đô đọc nó.'],
  ])));
  const [joined] = withVietnamese(sentences, vietnamese);
  assert.deepEqual(joined!.units.map((unit) => unit.vietnamese), [
    'Ủy ban đã mất ba năm dài để viết bản báo cáo về các trường học nông thôn',
    'vậy mà gần như không ai ở thủ đô đọc nó.',
  ]);
});

test('the unit on screen: from a little before its first word until the next one, and nothing in a long silence', () => {
  const units = [{ from: 1000, to: 3000 }, { from: 3200, to: 5000 }, { from: 12_000, to: 13_000 }];
  assert.equal(unitAt(units, 500), -1);
  assert.equal(unitAt(units, 900), 0);
  assert.equal(unitAt(units, 3050), 0, 'held over the short gap');
  assert.equal(unitAt(units, 3100), 1);
  assert.equal(unitAt(units, 5600), 1);
  assert.equal(unitAt(units, 7100), -1);
  assert.equal(unitAt(units, 11_900), 2);
  assert.equal(unitAt(units, 13_800), -1);
  assert.equal(unitAt([], 0), -1);
});

test('the sentence of an open card\'s word stays: paused just past its end, as a click at its last word stops there; playing, until the video leaves it', () => {
  const sentence = { from: 1000, to: 5000 };
  assert.equal(holds(sentence, 5030, true), true, 'clicked as it ended, paused a frame later');
  assert.equal(holds(sentence, 7900, true), true);
  assert.equal(holds(sentence, 8000, true), false, 'the reader moved the video elsewhere');
  assert.equal(holds(sentence, 500, true), false);
  assert.equal(holds(sentence, 900, false), true);
  assert.equal(holds(sentence, 4990, false), true);
  assert.equal(holds(sentence, 5000, false), false, 'the video played on into the next sentence');
});

test('a whole sentence is one page; a longer one is cut between units into pages of about equal length, none empty', () => {
  const unit = (length: number): { lines: string[] } => ({ lines: ['x'.repeat(Math.ceil(length / 2) - 1), 'y'.repeat(Math.floor(length / 2))] });
  assert.deepEqual(pagesOf([unit(40)]), [0]);
  assert.deepEqual(pagesOf([unit(80), unit(80), unit(80)]), [0, 0, 0], 'up to PAGE characters, the sentence shows whole while it plays');
  assert.ok(3 * 81 - 1 <= PAGE);
  assert.deepEqual(pagesOf([unit(80), unit(80), unit(80), unit(30)]), [0, 0, 1, 1]);
  assert.deepEqual(pagesOf([unit(84), unit(84), unit(84), unit(84)]), [0, 0, 1, 1]);
  const long = pagesOf(Array.from({ length: 9 }, () => unit(70)));
  assert.deepEqual(long, [0, 0, 0, 1, 1, 1, 2, 2, 2]);
  const sentence = sentencesOf(wordsOf(heard(`${'and then we wandered slowly along the beautiful river for a while, '.repeat(4)}until night.`, 6))).at(0)!;
  const pages = pagesOf(sentence.units);
  assert.ok(pages.at(-1)! >= 1, 'a sentence of fifty words takes more than one page');
  assert.deepEqual(pages, [...pages].sort((a, b) => a - b), 'pages follow the order of the units');
  assert.deepEqual([...new Set(pages)], Array.from({ length: pages.at(-1)! + 1 }, (_, at) => at), 'no page is empty');
});

const ORIGIN = 'https://www.youtube.com';
const track = (query: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ baseUrl: `${ORIGIN}/api/timedtext?v=abc123XYZ_-&${query}`, languageCode: 'en', translatable: true, ...more });
test('the track list is the page\'s word: only YouTube\'s own caption address for this video is taken', () => {
  const list = trackListOf({
    videoId: 'abc123XYZ_-', live: false,
    tracks: [
      track('lang=en&kind=asr', { kind: 'asr' }),
      { ...track('lang=vi'), languageCode: 'vi' },
      { ...track('lang=en'), baseUrl: 'https://evil.example/api/timedtext?v=abc123XYZ_-&lang=en' },
      { ...track('lang=en'), baseUrl: `${ORIGIN}/api/timedtext?v=another&lang=en` },
      { ...track('lang=en'), baseUrl: `${ORIGIN}/watch?v=abc123XYZ_-` },
      { languageCode: 'en' }, null, 'x',
    ],
  }, ORIGIN);
  assert.deepEqual(list?.tracks.map((one) => [one.languageCode, one.kind]), [['en', 'asr'], ['vi', null]]);
  assert.equal(trackListOf({ videoId: 7, tracks: [] }, ORIGIN), null);
  assert.equal(trackListOf(null, ORIGIN), null);
  assert.equal(trackListOf({ videoId: 'abc123XYZ_-', tracks: 'no' }, ORIGIN), null);
});

test('English comes from the written track when there is one; the Vietnamese from the machine-heard one, which YouTube translates by the sentence', () => {
  const list = trackListOf({ videoId: 'abc123XYZ_-', tracks: [track('lang=en&kind=asr', { kind: 'asr' }), track('lang=en&name=English'), { ...track('lang=ja'), languageCode: 'ja' }] }, ORIGIN)!;
  const picked = pickTracks(list.tracks)!;
  assert.equal(picked.english.kind, null);
  assert.equal(picked.translated?.kind, 'asr');
  const heardOnly = pickTracks(list.tracks.filter((one) => one.kind === 'asr'))!;
  assert.equal(heardOnly.english.kind, 'asr');
  assert.equal(heardOnly.translated, heardOnly.english);
  const writtenOnly = pickTracks(trackListOf({ videoId: 'abc123XYZ_-', tracks: [track('lang=en-GB', { languageCode: 'en-GB', translatable: false })] }, ORIGIN)!.tracks)!;
  assert.equal(writtenOnly.english.languageCode, 'en-GB');
  assert.equal(writtenOnly.translated, null);
  assert.equal(pickTracks(list.tracks.filter((one) => one.languageCode === 'ja')), null, 'no English, no Meng subtitles');
  assert.equal(picked.vietnamese, null);
  const withOwn = trackListOf({ videoId: 'abc123XYZ_-', tracks: [track('lang=en'), track('lang=vi&kind=asr', { languageCode: 'vi', kind: 'asr' }), track('lang=vi', { languageCode: 'vi' })] }, ORIGIN)!;
  assert.equal(pickTracks(withOwn.tracks)!.vietnamese?.kind, null, 'a Vietnamese track a person wrote comes before YouTube\'s translation');
});

test('the address to read is the track\'s own, with the proof parameters of the player\'s request and no parameter of the player\'s track', () => {
  const list = trackListOf({ videoId: 'abc123XYZ_-', tracks: [track('lang=en&kind=asr&signature=S1&expire=9', { kind: 'asr' })] }, ORIGIN)!;
  const player = `${ORIGIN}/api/timedtext?v=abc123XYZ_-&lang=ja&kind=asr&name=Nihongo&tlang=fr&fmt=json3&pot=PROOF&potc=1&c=WEB&cver=2.1&signature=OTHER`;
  const english = new URL(captionsUrl(list.tracks[0]!, player, null));
  assert.deepEqual(Object.fromEntries(english.searchParams), { v: 'abc123XYZ_-', lang: 'en', kind: 'asr', signature: 'S1', expire: '9', pot: 'PROOF', potc: '1', c: 'WEB', cver: '2.1', fmt: 'json3' });
  assert.equal(new URL(captionsUrl(list.tracks[0]!, player, 'vi')).searchParams.get('tlang'), 'vi');
});

test('only a watch page of www.youtube.com has a video for Meng: not Shorts, an embed, the home page or another site', () => {
  assert.equal(watchId('https://www.youtube.com/watch?v=abc123XYZ_-&t=30s&list=PL1'), 'abc123XYZ_-');
  for (const href of ['https://www.youtube.com/', 'https://www.youtube.com/shorts/abc123XYZ_-', 'https://www.youtube.com/embed/abc123XYZ_-', 'https://www.youtube.com/watch',
    'https://www.youtube.com/watch?v=a%20b', 'https://m.youtube.com/watch?v=abc123XYZ_-', 'https://example.com/watch?v=abc123XYZ_-', 'not a url']) assert.equal(watchId(href), null, href);
});

test('a video is one page however it is opened: its lookups are kept under the address with only its id', () => {
  assert.equal(pageAddress('https://www.youtube.com/watch?v=abc_123-x&t=42s&list=PL1'), 'https://www.youtube.com/watch?v=abc_123-x');
  assert.equal(pageAddress('https://www.youtube.com/watch?list=PL1&v=abc'), 'https://www.youtube.com/watch?v=abc');
  assert.equal(pageAddress('https://www.youtube.com/watch?list=PL1'), 'https://www.youtube.com/watch?list=PL1', 'no video, no change');
  assert.equal(pageAddress('https://www.youtube.com/results?search_query=v'), 'https://www.youtube.com/results?search_query=v');
  assert.equal(pageAddress('https://story.example/watch?v=abc&t=1'), 'https://story.example/watch?v=abc&t=1', 'other sites keep their address');
});

test('a dragged subtitle dropped near its own place goes back to it, and never stays below it, where the player\'s controls are', () => {
  assert.deepEqual(dropAt(SNAP.x - 0.1, -(SNAP.y - 0.1)), { x: 0, y: 0 }, 'dropped near home');
  assert.deepEqual(dropAt(-10, -30), { x: -10, y: -30 }, 'up and to the left');
  assert.deepEqual(dropAt(SNAP.x + 1, 0), { x: SNAP.x + 1, y: 0 }, 'sideways along its own line');
  assert.deepEqual(dropAt(12, 8), { x: 12, y: 0 }, 'not below home');
  assert.deepEqual(dropAt(0, -SNAP.y - 1), { x: 0, y: -SNAP.y - 1 }, 'straight up, past the snap');
  for (const [x, y] of [[0, -NUDGE], [-NUDGE, 0], [NUDGE, 0]] as const) assert.deepEqual(dropAt(x, y), { x, y }, `one arrow key from home, ${x} ${y}, moves it`);
});

test('offerOf tells a video with English captions from one with only other languages, none at all, or a live stream', () => {
  const track = (languageCode: string, kind: string | null = null) => ({ baseUrl: `https://www.youtube.com/api/timedtext?v=abc&lang=${languageCode}`, languageCode, kind, translatable: true });
  const list = (tracks: ReturnType<typeof track>[], live = false) => ({ videoId: 'abc', live, tracks });
  assert.deepEqual(offerOf(list([track('en'), track('vi')])), { kind: 'english' });
  assert.deepEqual(offerOf(list([track('en', 'asr')])), { kind: 'english' }, 'English heard by a machine is joined too');
  assert.deepEqual(offerOf(list([track('ja'), track('ja', 'asr')])), { kind: 'none', language: 'ja' });
  assert.deepEqual(offerOf(list([track('ja'), track('ko')])), { kind: 'none', language: null }, 'several languages: none is named');
  assert.deepEqual(offerOf(list([track('pt-BR'), track('pt-PT')])), { kind: 'none', language: 'pt' });
  assert.deepEqual(offerOf(list([])), { kind: 'empty' }, 'no caption at all: YouTube locks CC, and the panel must not say "press CC"');
  assert.deepEqual(offerOf(list([track('en', 'asr')], true)), { kind: 'live' }, 'a live stream is no video without English');
});

test('languageName names a language in the middle of a sentence, in the reader\'s language', () => {
  assert.equal(languageName('ja', 'vi'), 'tiếng Nhật');
  assert.equal(languageName('ja', 'en'), 'Japanese');
  assert.equal(languageName('zz', 'vi'), null);
  assert.equal(languageName('not a code!', 'en'), null);
});
