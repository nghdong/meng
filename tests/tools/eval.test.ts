import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveKeys } from '@meng/domain';
import type { Capture, LookupId, Timestamp } from '@meng/domain';
import { parseAnswer } from '@meng/prompt';
import { CASES } from '../../tools/eval/cases.ts';
import { checkAnswer } from '../../tools/eval/rules.ts';

const bank = CASES.find((testCase) => testCase.id === 'plane-bank')!;
const check = (raw: string, stop = 'complete') => checkAnswer({ raw, answer: parseAnswer(raw, 'word@1'), stop }, bank);
const GOOD = 'Nghĩa: nghiêng, chao nghiêng\nTừ gốc: bank\nGiải thích: Máy bay nghiêng thân khi rẽ.\nDịch câu: Khi gần tới sân bay, máy bay bắt đầu nghiêng mạnh sang trái.';

test('a well-formed answer passes every rule and its lemma matches', () => {
  assert.deepEqual(check(GOOD), { failed: [], words: 3, lemmaOk: true });
});

test('each rule names the flaw it catches', () => {
  assert.deepEqual(check(GOOD.replace('nghiêng, chao nghiêng', 'ở đây "bank" nghĩa là nghiêng')).failed, ['lead', 'noPhrase', 'noQuotes', 'noEcho']);
  assert.deepEqual(check(GOOD.replace('nghiêng, chao nghiêng', 'một hai ba bốn năm sáu bảy tám chín mười mười một')).failed, ['lead', 'short']);
  assert.deepEqual(check(`**${GOOD}**`).failed, ['format']);
  assert.deepEqual(check(`Đây là câu trả lời.\n${GOOD}`).failed, ['format']);
  assert.deepEqual(check(GOOD.replace(/\nDịch câu:.*/u, '')).failed, ['sections']);
  assert.deepEqual(check(GOOD.replace('Máy bay nghiêng thân khi rẽ.', 'Một. Hai. Ba.')).failed, ['brief']);
  assert.deepEqual(check(GOOD.replace('nghiêng, chao nghiêng', 'chao nghiêng (máy bay)')).failed, ['brackets']);
  assert.deepEqual(check(GOOD.replace('Máy bay nghiêng thân khi rẽ.', 'Máy bay nghiêng ...rẽ. '.repeat(1) + 'một '.repeat(34))).failed, ['brief']);
  assert.deepEqual(check(GOOD, 'max_tokens').failed, ['complete']);
  assert.deepEqual(check('Không có gì').failed, ['parsed', 'format']);
  assert.equal(check(GOOD.replace('Từ gốc: bank', 'Từ gốc: banks')).lemmaOk, false);
});

test('every case is a word lookup with a unique id, accepted lemmas and examples for the judge', () => {
  assert.equal(new Set(CASES.map((testCase) => testCase.id)).size, CASES.length);
  for (const testCase of CASES) {
    const capture: Capture = {
      id: 'x' as LookupId, text: testCase.text, context: { sentence: testCase.sentence, paragraph: testCase.paragraph ?? testCase.sentence, before: '', after: '' },
      page: { kind: 'web', url: 'https://example.test/', title: testCase.title }, anchor: null, capturedAt: 0 as Timestamp,
    };
    assert.equal(deriveKeys(capture).mode, 'word', testCase.id);
    assert.ok(testCase.sentence.toLowerCase().includes(testCase.text.toLowerCase()), `${testCase.id}: the sentence holds the selection`);
    assert.ok(testCase.paragraph === undefined || testCase.paragraph.includes(testCase.sentence), `${testCase.id}: the paragraph holds the sentence`);
    assert.ok(testCase.lemmas.length > 0 && testCase.good.length > 0 && testCase.wrong.length > 0, testCase.id);
  }
});
