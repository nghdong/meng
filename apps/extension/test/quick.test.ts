import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ClientLookupEvent } from '@meng/client';
import type { Answer, LookupKeys } from '@meng/domain';
import { LIMITS, SAY_URL, decideRecall, deriveKeys, sayOf } from '@meng/domain';
import { MESSAGES, translator } from '@meng/ui/i18n';
import { QUICK_SIZE, quickPlace } from '../src/background/quick.ts';
import type { PopupUi } from '../src/content/popup.ts';
import { QUICK_COMMAND } from '../src/protocol.ts';
import { guessOf, sayGuess, wholeGuess } from '../src/pages/quick-guess.ts';
import { saidIn, wayCapture } from '../src/pages/quick-say-state.ts';
import { QUICK_URL, answers, applyEvent, captureOf, clipOf, failModel, pasteShortcut, quickView, startModel, tokensOf, wholeCapture, wordCapture } from '../src/pages/quick-state.ts';

const t = translator('vi');
const UI: PopupUi = { selected: null, openPin: 'explanation', confirming: false };
const SENTENCE = 'Evict stale entries before the cache grows unbounded.';

test('quick lookup: English on the clipboard is looked up, with its spaces and line breaks squashed', () => {
  assert.deepEqual(clipOf('  idempotent\n'), { kind: 'ok', text: 'idempotent' });
  assert.deepEqual(clipOf('Evict stale entries\n  before the cache grows unbounded.'), { kind: 'ok', text: 'Evict stale entries before the cache grows unbounded.' });
  assert.deepEqual(clipOf("state-of-the-art"), { kind: 'ok', text: 'state-of-the-art' });
  assert.deepEqual(clipOf('a café near the résumé office'), { kind: 'ok', text: 'a café near the résumé office' }, 'accents English borrows are not Vietnamese');
  assert.deepEqual(clipOf('See https://example.com/docs for the 3 steps.'), { kind: 'ok', text: 'See https://example.com/docs for the 3 steps.' }, 'a link or a number inside a sentence is still a sentence');
  assert.deepEqual(clipOf(''), { kind: 'empty' });
  assert.deepEqual(clipOf(' \n\t '), { kind: 'empty' });
});

test('quick lookup: what does not read as English to look up is neither pasted nor sent', () => {
  const held = { kind: 'held', why: 'unlikely' } as const;
  for (const secret of ['hunter2', 'Tr0ub4dor&3', 'sk-ant-api03-AbCdEf123456ZZ', 'p@ssword', '482913', 'correct+horse', 'AKIAIOSFODNN7EXAMPLE']) assert.deepEqual(clipOf(secret), held, secret);
  for (const letters of ['CorrectHorseBatteryStaple', 'xKqvTzRw', 'bcdfghjk', 'abcdfghjkl']) assert.deepEqual(clipOf(letters), held, `a password of letters only: ${letters}`);
  for (const word of ['rhythm', 'strengths', 'twelfths', 'catchphrase', 'Hello', 'NASA', 'hmm']) assert.deepEqual(clipOf(word), { kind: 'ok', text: word }, word);
  for (const code of ['https://example.com/a?b=1', 'www.example.com', 'someone@example.com', 'snake_case_name', 'a=>b', '/usr/local/bin/', 'x'.repeat(41)]) assert.deepEqual(clipOf(code), held, code);
  assert.deepEqual(clipOf('export ANTHROPIC_API_KEY=sk-ant-api03-AbCdEf123456ZZ'), held, 'a key inside a line');
  assert.deepEqual(clipOf('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9abc123'), held, 'a token inside a line');
  for (const vietnamese of ['Hôm nay trời đẹp quá', 'được', 'Mai em nghỉ']) assert.deepEqual(clipOf(vietnamese), { kind: 'held', why: 'vietnamese' }, vietnamese);
  for (const foreign of ['今日は', '12:30', '…']) assert.deepEqual(clipOf(foreign), held, foreign);
  assert.deepEqual(clipOf('word '.repeat(LIMITS.text / 5 + 1)), { kind: 'held', why: 'long' });
  assert.equal(clipOf('w'.repeat(10) + ' ' + 'word '.repeat(LIMITS.text / 5 - 3)).kind, 'ok', 'exactly at the limit still fits');
});

const guessed = (text: string): string => {
  const guess = guessOf(text);
  if (guess === null || guess.kind === 'long') return guess === null ? 'nothing' : 'long';
  return guess.kind === 'soon' ? `${guess.why}: ${guess.topics.join(' / ')}` : `${guess.kind === 'say' ? guess.shape : guess.kind}${guess.other === null ? '' : `, or ${guess.other}`}: ${guess.topic}`;
};
const guessesAre = (cases: Record<string, string>): void => { for (const [text, guess] of Object.entries(cases)) assert.equal(guessed(text), guess, text); };

test('quick lookup: what is typed is read as English to explain or translate, or as Vietnamese to put in English', () => {
  guessesAre({
    '  give   up ': 'word: give up', [SENTENCE]: `passage: ${SENTENCE}`, 'one two three four': 'passage: one two three four', hunter2: 'word: hunter2',
    '': 'nothing', ' ?! ': 'nothing', ['a'.repeat(LIMITS.text + 1)]: 'long',
    'thật thà': 'phrase: thật thà', 'Mai em nghỉ': 'phrase: Mai em nghỉ', 'in ảnh': 'phrase: in ảnh', 'bình an': 'phrase: bình an', 'toi khong biet noi sao': 'sentence: toi khong biet noi sao',
    'Hôm nay trời đẹp quá.': 'sentence: Hôm nay trời đẹp quá.', 'check mail chưa': 'phrase: check mail chưa', 'Anh ơi meeting dời sang 3h nhé': 'sentence: Anh ơi meeting dời sang 3h nhé',
  });
  assert.equal(guessed('thật thà'.normalize('NFD')), 'phrase: thật thà', 'a Mac may write a mark as a letter of its own');
  for (const borrowed of ['café', 'crème brûlée', 'São Paulo', 'résumé', 'déjà vu', 'Beyoncé', 'made in Vietnam', 'I met Đông in Hanoi', 'I ate phở in Hà Nội', 'The word là means is']) assert.match(guessed(borrowed), /^(?:word|passage): /, borrowed);
});

test('quick lookup: a question about a word is read as the word, and the other reading is one press away', () => {
  guessesAre({
    'thật thà tiếng anh là gì?': 'phrase, or whole: thật thà', 'that tha tieng anh la gi': 'phrase, or whole: that tha', '"thật thà" trong tiếng Anh nói thế nào': 'phrase, or whole: thật thà',
    'how do you say xin chào in english': 'phrase: xin chào', 'từ "honest" nghĩa là gì': 'word: honest',
    'Tôi đang học tiếng Anh': 'sentence: Tôi đang học tiếng Anh', 'tên bạn là gì?': 'sentence: tên bạn là gì?', 'What does it mean?': 'passage: What does it mean?', 'What is love in English': 'passage: What is love in English',
  });
  // What stands round the question is not the word it asks about.
  guessesAre({
    'serendipity nghĩa là gì vậy': 'word: serendipity', 'serendipity là gì vậy bạn': 'word: serendipity', 'honest la gi the a': 'word: honest', 'cho mình hỏi honest nghĩa là gì ạ': 'word: honest',
    'honest tiếng việt là gì': 'word: honest', 'nghĩa của từ honest': 'word: honest', 'thật thà tiếng anh là gì vậy': 'phrase, or whole: thật thà',
    'tên bạn là gì vậy': 'sentence: tên bạn là gì vậy', 'cho mình hỏi đường đến ga': 'sentence: cho mình hỏi đường đến ga', 'bạn đang làm gì vậy': 'sentence: bạn đang làm gì vậy',
  });
  guessesAre({
    'dịch "tôi đói" sang tiếng anh': 'phrase, or whole: tôi đói', 'dịch tôi đói sang tiếng anh': 'phrase, or whole: tôi đói', 'nói "tôi đói" bằng tiếng anh': 'phrase, or whole: tôi đói',
    'dịch câu này sang tiếng anh: bạn đang làm gì vậy?': 'sentence, or whole: bạn đang làm gì vậy?', 'dịch từ chối sang tiếng anh': 'phrase, or whole: từ chối',
    'dịch câu này sang tiếng anh': 'sentence: dịch câu này sang tiếng anh', 'dịch ra tiếng anh giúp mình với ạ': 'sentence: dịch ra tiếng anh giúp mình với ạ', 'dịch tôi đói ra tiếng anh giúp mình với': 'phrase, or whole: tôi đói', 'tôi muốn nói chuyện bằng tiếng anh': 'sentence: tôi muốn nói chuyện bằng tiếng anh', 'dịch sang tiếng việt: The dog ran home.': 'passage: The dog ran home.',
  });
  for (const unmarked of ['sang', 'cam on', 'xin chao', 'nha', 'ngai qua', 'chuc ngu ngon']) assert.match(guessed(unmarked), /^(?:word|passage), or say: /, unmarked);
  for (const english of ['honest', 'get up', 'run', 'to be or not to be', 'tea', 'put on', 'made', 'machine', 'I can', 'day']) assert.match(guessed(english), /^(?:word|passage): /, english);
  assert.deepEqual(wholeGuess('thật thà tiếng anh là gì'), { kind: 'say', shape: 'sentence', topic: 'thật thà tiếng anh là gì', other: null });
  assert.deepEqual(sayGuess('sang'), { kind: 'say', shape: 'phrase', topic: 'sang', other: null });
});

test('quick lookup: what Meng cannot do yet is known before any AI is asked, with the words it can look up instead', () => {
  guessesAre({
    'affect khác gì effect': 'compare: affect / effect', 'so sánh say với tell': 'compare: say / tell', 'affect vs effect': 'compare: affect / effect',
    'in on at khác nhau': 'compare: in / on / at', 'in, on và at khác nhau thế nào vậy': 'compare: in / on / at', 'sự khác biệt giữa make và do': 'compare: make / do',
    'chung toi khac nhau': 'passage, or say: chung toi khac nhau', 'anh và em khác nhau': 'sentence: anh và em khác nhau', 'so sánh giá iPhone với Samsung': 'sentence: so sánh giá iPhone với Samsung', 'He go to school đúng không vậy': 'fix: He go to school', 'cách dùng make vậy': 'usage: make',
    'I very like it, đúng không?': 'fix: I very like it', 'sửa câu này: I very like it': 'fix: I very like it', 'khi nào dùng since': 'usage: since', 'cách dùng present perfect': 'usage: present perfect',
    'I like cats vs dogs because they are cute': 'passage: I like cats vs dogs because they are cute', 'Chúng ta đi đúng không': 'sentence: Chúng ta đi đúng không',
  });
});

test('quick lookup: a guess at a long text is quick, whatever the text', () => {
  const started = performance.now();
  for (const text of ['khác '.repeat(40), 'a khác '.repeat(28), 'là gì '.repeat(33), 'tiếng anh '.repeat(20), '"'.repeat(200), `dịch ${'"a '.repeat(60)}`, 'dịch câu này '.repeat(15), ' vậy'.repeat(49), `gì${' a'.repeat(95)}x`, 'ạ '.repeat(LIMITS.text / 2 - 1)]) guessOf(text);
  assert.equal(performance.now() - started < 200, true);
});

test('quick lookup: Vietnamese text is asked on the page of its shape, and English text on the page of the window', () => {
  const phrase = captureOf({ kind: 'say', shape: 'phrase', topic: 'thật thà', other: null }, 'Tra nhanh', 1);
  assert.deepEqual([phrase.text, phrase.page.url, sayOf(phrase)], ['thật thà', SAY_URL.phrase, 'phrase']);
  assert.equal(sayOf(captureOf({ kind: 'say', shape: 'sentence', topic: 'thật thà', other: null }, 'Tra nhanh', 1)), 'sentence');
  const word = captureOf({ kind: 'word', topic: 'honest', other: null }, 'Tra nhanh', 1);
  assert.deepEqual([word.page.url, sayOf(word)], [QUICK_URL, null]);
});

test('quick lookup: a way to say it is kept as a word in its own example, and one too long to be a word cannot be kept', () => {
  const capture = wayCapture({ text: 'honest', example: "She's **honest**, so people trust her." }, 'Tra nhanh', 1)!;
  assert.deepEqual([capture.text, capture.page.url, capture.context.sentence, capture.context.before], ['honest', QUICK_URL, "She's honest, so people trust her.", "She's"]);
  assert.equal(wayCapture({ text: 'honest', example: 'An honest man.' }, '', 1)?.context.before, 'An', 'an example with nothing in bold');
  assert.equal(wayCapture({ text: 'give up', example: 'He **gave up**.' }, '', 1)?.context.sentence, 'He gave up.');
  assert.equal(wayCapture({ text: 'honest', example: null }, '', 1)?.context.sentence, 'honest');
  assert.equal(wayCapture({ text: 'take the whole day off', example: null }, '', 1), null);
});

test('quick lookup: the ways to say it are read while they arrive, and an empty part is none', () => {
  const sections = [{ key: 'translation', text: ' honest ' }, { key: 'ipa.1', text: '' }, { key: 'use.1', text: 'Nói về người.' }, { key: 'text.2', text: 'truthful' }];
  assert.deepEqual(saidIn({ sections }).ways.map(({ text, ipa, use }) => [text, ipa, use]), [['honest', null, 'Nói về người.'], ['truthful', null, null]]);
  assert.deepEqual(saidIn({ sections: [] }), { ways: [], tip: null });
});

test('quick lookup: every lookup is saved under one page that is not an address, within the limits of a capture', () => {
  const word = wholeCapture('idempotent', 'Tra nhanh', 1_797_000_000_000);
  assert.deepEqual(word.page, { kind: 'web', url: QUICK_URL, title: 'Tra nhanh' });
  assert.equal(word.anchor, null);
  assert.deepEqual(word.context, { sentence: 'idempotent', paragraph: 'idempotent', before: '', after: '' });
  assert.equal(new URL(QUICK_URL).hostname, '', 'the page has no host, so no ignore rule of a site matches it');
  const long = wholeCapture(`${'word '.repeat(590)}end.`, 'x'.repeat(400), 1);
  assert.equal(long.text.length <= LIMITS.text && long.context.sentence.length === LIMITS.sentence && long.context.paragraph.length === LIMITS.paragraph && long.page.title.length === LIMITS.title, true);
});

test('quick lookup: the same bare word asked again is the same place, so it is replayed without a new AI call', () => {
  const first = wholeCapture('idempotent', 'Tra nhanh', 1_797_000_000_000);
  const again = wholeCapture('Idempotent', 'Quick lookup', 1_797_000_100_000);
  const keys = deriveKeys(first);
  assert.equal(keys.mode, 'word');
  assert.notEqual(first.id, again.id);
  assert.deepEqual(deriveKeys(again), keys, 'the page title and the time do not change the place');
  const answer = { kind: 'word' } as Answer;
  assert.deepEqual(decideRecall([{ id: first.id, keys, answer, hidden: false, lemma: null }], deriveKeys(again), { force: false, aiAvailable: true }), { kind: 'replay', id: first.id });
  assert.notEqual(deriveKeys(wholeCapture('throttle', 'Tra nhanh', 1)).placeKey, keys.placeKey);
  const passage = deriveKeys(wholeCapture(SENTENCE, 'Tra nhanh', 1));
  assert.equal(passage.mode, 'passage');
  assert.equal(deriveKeys(wholeCapture(SENTENCE, 'Tra nhanh', 2)).placeKey, passage.placeKey, 'so is the same sentence');
});

test('quick lookup: the pasted text splits into words to pick, and punctuation between them', () => {
  const tokens = tokensOf("Don't evict state-of-the-art caches (yet) — 3 of them, ở đây.");
  assert.deepEqual(tokens.filter((token) => token.word).map((token) => token.text), ["Don't", 'evict', 'state-of-the-art', 'caches', 'yet', 'of', 'them', 'ở', 'đây']);
  assert.equal(tokens.map((token) => token.text).join(''), "Don't evict state-of-the-art caches (yet) — 3 of them, ở đây.", 'nothing of the text is lost');
  assert.deepEqual(tokens.find((token) => token.text === '3'), { text: '3', start: 44, end: 45, word: false }, 'a number is not a word to learn');
  for (const token of tokens) assert.equal("Don't evict state-of-the-art caches (yet) — 3 of them, ở đây.".slice(token.start, token.end), token.text);
  assert.deepEqual(tokensOf(''), []);
});

test('quick lookup: a word picked in the pasted text is explained in its own sentence, and the same pick is the same place', () => {
  const text = `The first sentence sets the scene. ${SENTENCE} A third one follows!`;
  const stale = tokensOf(text).find((token) => token.text === 'stale')!;
  const capture = wordCapture(text, stale, 'Tra nhanh', 1_797_000_000_000);
  assert.equal(capture.text, 'stale');
  assert.equal(capture.context.sentence, SENTENCE);
  assert.equal(capture.context.paragraph, text);
  assert.equal(capture.context.before, 'The first sentence sets the scene. Evict');
  assert.equal(capture.context.after, 'entries before the cache grows unbounded. A third one follows!');
  assert.deepEqual(capture.page, { kind: 'web', url: QUICK_URL, title: 'Tra nhanh' });
  const keys = deriveKeys(capture) as Extract<LookupKeys, { mode: 'word' }>;
  assert.equal(keys.mode, 'word');
  assert.deepEqual(deriveKeys(wordCapture(text, stale, 'Tra nhanh', 5)), keys);
  assert.notEqual(deriveKeys(wholeCapture('stale', 'Tra nhanh', 1)).placeKey, keys.placeKey, 'the bare word is another place: it has no sentence');
  const far = wordCapture(`${'a '.repeat(1000)}stale ${'b '.repeat(1000)}`.trim(), { start: 2000, end: 2005 }, 'Tra nhanh', 1);
  assert.equal(far.context.before.length <= LIMITS.neighbor && far.context.after.length <= LIMITS.neighbor && far.context.sentence.length <= LIMITS.sentence && far.context.paragraph.length <= LIMITS.paragraph, true);
});

const event = (key: string, append: string): ClientLookupEvent => ({ type: 'section', key, append } as ClientLookupEvent);
test('quick lookup: the card follows the stream like the popup, without changing the model it was given', () => {
  const start = startModel(wholeCapture('idempotent', 'Tra nhanh', 1));
  assert.deepEqual(start, { text: 'idempotent', mode: 'word', dictionary: 'loading', sections: [], state: 'loading', error: null });
  const one = applyEvent(start, event('meaning', 'lũy '));
  const two = applyEvent(one, event('meaning', 'đẳng'));
  const three = applyEvent(two, event('explanation', 'Làm lại nhiều lần'));
  assert.deepEqual(start.sections, [], 'React compares models, so each step returns a new one');
  assert.deepEqual(one.sections, [{ key: 'meaning', text: 'lũy ' }]);
  assert.deepEqual(three.sections, [{ key: 'meaning', text: 'lũy đẳng' }, { key: 'explanation', text: 'Làm lại nhiều lần' }]);
  const fallen = applyEvent(three, { type: 'fallback', from: 'google', to: 'anthropic', code: 'key_rejected', key: 'google' });
  assert.deepEqual(fallen.fallbacks, [{ from: 'google', to: 'anthropic', key: 'google' }]);
  const settled = applyEvent(fallen, { type: 'settled', item: { answer: null }, recalled: null, error: null } as unknown as ClientLookupEvent);
  assert.equal(settled.state, 'settled');
  assert.equal(settled.dictionary, null, 'a dictionary that never answered stops waiting');
  assert.deepEqual(settled.sections, three.sections, 'a settled lookup with no parsed answer keeps what the stream brought');
  const payer = { type: 'payer', who: 'Tra bằng lượt Meng', notice: null, next: null } as const;
  assert.deepEqual(applyEvent(settled, payer), { ...settled, payer }, 'who paid comes after the end, and changes nothing else');
  const failed = failModel(start, { code: 'interrupted', message: 'cut' });
  assert.deepEqual([failed.state, failed.error?.code, failed.dictionary], ['error', 'interrupted', null]);
  assert.equal(startModel(wholeCapture(SENTENCE, 'Tra nhanh', 1)).mode, 'passage');
});

test('quick lookup: what is on show or on its way is not asked a second time, and a lookup that failed is', () => {
  const start = startModel(wholeCapture('idempotent', 'Tra nhanh', 1));
  assert.equal(answers(null), false);
  assert.equal(answers(start), true, 'a second Enter while the first answer is on its way');
  assert.equal(answers({ ...start, state: 'settled' }), true);
  assert.equal(answers(failModel(start, { code: 'offline', message: 'no network' })), false, 'Enter is how a failed lookup is tried again');
});

test('quick lookup: a part is always open, and a bare word shows no translation of a sentence it does not have', () => {
  const model = { ...startModel(wholeCapture('idempotent', 'Tra nhanh', 1)), dictionary: null, state: 'settled' as const, sections: [
    { key: 'meaning', text: 'lũy đẳng' }, { key: 'explanation', text: 'Làm lại vẫn thế.' }, { key: 'translation', text: 'lũy đẳng' },
  ] };
  const bare = quickView(model, UI, true, t);
  assert.deepEqual(bare.tabs.map((one) => one.tab), ['explanation']);
  assert.equal(bare.open, 'explanation');
  const inSentence = quickView(model, UI, false, t);
  assert.deepEqual(inSentence.tabs.map((one) => one.tab), ['explanation', 'translation']);
  assert.equal(quickView(model, { ...UI, openPin: null }, false, t).open, 'explanation', 'with no pinned part the first one opens: the window has room');
  assert.equal(quickView(model, { ...UI, openPin: 'translation' }, true, t).open, 'explanation', 'a pinned translation falls back for a bare word');
  assert.equal(quickView(model, { ...UI, selected: 'translation' }, false, t).open, 'translation');
  assert.equal(quickView({ ...model, mode: 'passage', sections: [{ key: 'translation', text: 'Bản dịch.' }] }, UI, false, t).body, 'Bản dịch.');
});

test('quick lookup: a bare word shows its dictionary part open under the explanation, not behind a tab; a word in a sentence keeps the tab', () => {
  const entry = { wordKey: 'idempotent' as never, sources: [], translation: 'lũy đẳng', phonetic: null, senses: [{ pos: 'tính từ', terms: ['lũy đẳng'] }], definitions: [], fetchedAt: 0 as never };
  const model = { ...startModel(wholeCapture('idempotent', 'Tra nhanh', 1)), dictionary: entry, state: 'settled' as const, sections: [
    { key: 'meaning', text: 'lũy đẳng' }, { key: 'explanation', text: 'Làm lại vẫn thế.' },
  ] };
  const bare = quickView(model, UI, true, t);
  assert.equal(bare.dictionaryBelow, true);
  assert.deepEqual(bare.tabs.map((one) => one.tab), ['explanation']);
  assert.equal(quickView(model, { ...UI, openPin: 'dictionary' }, true, t).open, 'explanation', 'a pinned dictionary is open anyway, below');
  assert.equal(quickView({ ...model, dictionary: 'loading', state: 'loading' }, UI, true, t).dictionaryBelow, true, 'it waits in its place');
  const picked = quickView(model, UI, false, t);
  assert.equal(picked.dictionaryBelow, false);
  assert.deepEqual(picked.tabs.map((one) => one.tab), ['explanation', 'dictionary']);
  assert.equal(quickView({ ...model, dictionary: null }, UI, true, t).dictionaryBelow, false, 'no entry, no part');
  const dictionaryOnly = quickView({ ...model, sections: [] }, UI, true, t);
  assert.deepEqual([dictionaryOnly.dictionaryOnly, dictionaryOnly.dictionaryBelow], [true, false], 'with no AI answer the dictionary is the card, as in the popup');
});

test('quick lookup: the window opens over the Chrome window used last, and Chrome places it when that window is unknown or minimized', () => {
  assert.deepEqual(quickPlace({ left: 100, top: 50, width: 1280, height: 800 }), { left: 500, top: 130, ...QUICK_SIZE });
  assert.deepEqual(quickPlace({ left: 0, top: 0, width: 400, height: 300 }), { left: -40, top: 0, ...QUICK_SIZE }, 'a small window: Chrome refuses bounds off the screen, and `openQuick` then opens with none');
  assert.equal(quickPlace(null), null);
  assert.equal(quickPlace({ left: 0, top: 0, width: 1280, height: 800, state: 'minimized' }), null);
  assert.equal(quickPlace({ width: 1280, height: 800 }), null);
});

test('quick lookup: a global command opens it, and reading the clipboard is an optional permission that only Options asks for', () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../manifest.json'), 'utf8')) as {
    permissions: string[]; optional_permissions: string[]; commands: Record<string, { suggested_key: Record<string, string>; global: boolean; description: string }>;
  };
  assert.deepEqual(manifest.optional_permissions, ['clipboardRead']);
  assert.equal(manifest.permissions.includes('clipboardRead'), false, 'so installing or updating Meng shows no new warning');
  assert.deepEqual(Object.keys(manifest.commands).sort(), ['look-up', QUICK_COMMAND].sort(), 'and Alt+M, which is not global');
  assert.equal(manifest.commands['look-up']!.global, undefined);
  const command = manifest.commands[QUICK_COMMAND]!;
  assert.equal(command.global, true);
  // Chrome gives a global command its suggested key only when the key is Ctrl+Shift (Command+Shift on a Mac) and a digit; any other is dropped without a word.
  assert.match(command.suggested_key.default!, /^Ctrl\+Shift\+[0-9]$/);
  assert.match(command.suggested_key.mac!, /^Command\+Shift\+[0-9]$/);
  const page = readFileSync(join(import.meta.dirname, '../src/pages/quick-lookup.tsx'), 'utf8');
  assert.equal(/navigator\.clipboard|readText/.test(page), false, 'the page never asks Chrome for the clipboard: that would show a prompt');
});

test('quick lookup: the window wears the Product look as it comes, and names the paste key of each system', () => {
  const css = readFileSync(join(import.meta.dirname, '../src/pages/quick.css'), 'utf8');
  assert.equal(/--[a-z-]+\s*:/.test(css), false, 'the window is a page of Meng: it sets no colour of its own');
  assert.equal(pasteShortcut('MacIntel'), '⌘V');
  assert.equal(pasteShortcut('Win32'), 'Ctrl+V');
  assert.equal(pasteShortcut('Linux x86_64'), 'Ctrl+V');
  for (const messages of Object.values(MESSAGES)) assert.equal(messages['quick.held.unlikely'].length > 0 && messages['report.surface.quick'].length > 0, true);
});

test('the quick window keeps a place for each screen layout, and uses it only while most of it lies on a screen', async () => {
  const { QUICK_MIN, boundsOf, keptPlace, layoutKey } = await import('../src/background/quick.ts');
  const { QUICK_LAYOUTS, quickPlacesOf } = await import('../src/storage.ts');
  const laptop = { bounds: { left: 0, top: 0, width: 1440, height: 900 }, workArea: { left: 0, top: 25, width: 1440, height: 800 } };
  const external = { bounds: { left: 1440, top: -300, width: 2560, height: 1440 }, workArea: { left: 1440, top: -300, width: 2560, height: 1440 } };
  assert.equal(layoutKey([laptop, external]), layoutKey([external, laptop]), 'the order Chrome lists the screens in does not matter');
  assert.notEqual(layoutKey([laptop]), layoutKey([laptop, external]), 'plugging in a screen is another layout');

  const onExternal = { left: 2400, top: 100, width: 600, height: 700 };
  assert.deepEqual(keptPlace(onExternal, [laptop, external]), onExternal);
  assert.equal(keptPlace(onExternal, [laptop]), null, 'unplugged: open over Chrome, keep the place for when the screen is back');
  assert.equal(keptPlace(undefined, [laptop]), null);
  assert.deepEqual(keptPlace({ left: 10, top: 40, width: 300, height: 300 }, [laptop]), { left: 10, top: 40, width: QUICK_MIN.width, height: QUICK_MIN.height }, 'never smaller than the least size');
  assert.equal(keptPlace({ left: 1250, top: 40, width: 480, height: 560 }, [laptop]), null, 'more than half of it off the screen');
  assert.deepEqual(keptPlace({ left: 1100, top: 40, width: 480, height: 560 }, [laptop]), { left: 1100, top: 40, width: 480, height: 560 }, 'a little over the edge is fine');

  assert.deepEqual(boundsOf({ left: 1, top: 2, width: 480, height: 560, state: 'normal' }), { left: 1, top: 2, width: 480, height: 560 });
  assert.equal(boundsOf({ left: 1, top: 2, width: 480, height: 560, state: 'minimized' }), null);
  assert.equal(boundsOf({ left: 1, width: 480, height: 560 }), null);

  assert.deepEqual(quickPlacesOf({ a: { left: 1, top: 2, width: 480, height: 560 }, b: { left: 'x' }, c: null, d: { left: 1, top: 2, width: 0, height: 560 } }), { a: { left: 1, top: 2, width: 480, height: 560 } });
  assert.deepEqual(quickPlacesOf('junk'), {});
  const many = Object.fromEntries(Array.from({ length: QUICK_LAYOUTS + 3 }, (_, at) => [`layout${at}`, { left: at, top: 0, width: 480, height: 560 }]));
  assert.deepEqual(Object.keys(quickPlacesOf(many)), Object.keys(many).slice(-QUICK_LAYOUTS), 'the layouts used least recently go first');
});
