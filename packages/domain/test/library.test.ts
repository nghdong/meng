import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Answer, IgnoreRule, LemmaKey, LookupId, Rev, Timestamp, WordStats } from '../src/index.ts';
import { compareCodePoints, ignoreRulePage, latestMeaning, lookupCursor, pageKeyOfQuery, pageLimit, wordPage, wordStats } from '../src/index.ts';

const stats = (lemma: string, spots: number, last: number): WordStats => ({ lemma: lemma as LemmaKey, spots, lookups: spots, lastLookupAt: last as Timestamp });
const invalid = { code: 'invalid_request' };

test('strings compare by code point, so an astral letter sorts after U+FF41 although its first UTF-16 unit is smaller', () => {
  const astral = '\u{1D41A}';
  assert.ok('ａ' > astral, 'JS < compares UTF-16 units');
  assert.deepEqual(['b', astral, 'ａ', 'a', 'ab', ''].sort(compareCodePoints), ['a', 'ab', 'b', '', 'ａ', astral]);
  assert.equal(compareCodePoints('chạy', 'chạy'), 0);
});

test('the three sorts break ties by lemma, and the cursor is the JSON of the last sort key', () => {
  const rows = [stats('b', 2, 10), stats('a', 2, 20), stats('c', 5, 10), stats('\u{1D41A}', 1, 20), stats('ａ', 1, 5)];
  const all = () => true;
  const lemmas = (sort: 'alpha' | 'recent' | 'most_looked') => wordPage(rows, { sort, cursor: null }, 10, all).rows.map((row) => row.lemma);
  assert.deepEqual(lemmas('alpha'), ['a', 'b', 'c', 'ａ', '\u{1D41A}']);
  assert.deepEqual(lemmas('recent'), ['a', '\u{1D41A}', 'b', 'c', 'ａ']);
  assert.deepEqual(lemmas('most_looked'), ['c', 'a', 'b', 'ａ', '\u{1D41A}']);

  const first = wordPage(rows, { sort: 'most_looked', cursor: null }, 2, all);
  assert.deepEqual(first.rows.map((row) => row.lemma), ['c', 'a']);
  assert.equal(first.next, '[2,"a"]');
  const second = wordPage(rows, { sort: 'most_looked', cursor: first.next }, 2, all);
  assert.deepEqual(second.rows.map((row) => row.lemma), ['b', 'ａ']);
  const last = wordPage(rows, { sort: 'most_looked', cursor: second.next }, 2, all);
  assert.deepEqual(last, { rows: [rows[3]], next: null });
  assert.equal(wordPage(rows, { sort: 'alpha', cursor: null }, 4, all).next, '["ａ"]');
});

test('a cursor that does not parse for the sort throws invalid_request', () => {
  const rows = [stats('a', 1, 1)];
  for (const [sort, cursor] of [['alpha', '[1,"a"]'], ['recent', '["a"]'], ['most_looked', 'not json'], ['recent', '["1","a"]'], ['alpha', '{}']] as const) {
    assert.throws(() => wordPage(rows, { sort, cursor }, 1, () => true), invalid, `${sort} ${cursor}`);
  }
  assert.throws(() => lookupCursor('ZZZ'), invalid);
  assert.equal(lookupCursor('0196a3b2-0000-7000-8000-000000000001'), '0196a3b2-0000-7000-8000-000000000001');
  assert.throws(() => ignoreRulePage([], '["page"]', 1), invalid);
});

test('word stats count distinct spots, and the meaning comes from the newest word answer', () => {
  const at = (n: number) => n as Timestamp;
  assert.deepEqual(wordStats('run' as LemmaKey, [{ spotKey: 's1', capturedAt: at(3) }, { spotKey: 's1', capturedAt: at(9) }, { spotKey: 's2', capturedAt: at(1) }]),
    { lemma: 'run', spots: 2, lookups: 3, lastLookupAt: 9 });
  const word = (meaning: string): Answer => ({ kind: 'word', contract: 'word@1', meaning, lemma: null, sections: [] });
  const passage: Answer = { kind: 'passage', contract: 'passage@1', translation: 'x', sections: [] };
  const id = (n: number) => `0196a3b2-0000-7000-8000-00000000000${n}` as LookupId;
  assert.equal(latestMeaning([{ id: id(1), answer: word('old') }, { id: id(3), answer: passage }, { id: id(2), answer: word('new') }, { id: id(4), answer: null }]), 'new');
  assert.equal(latestMeaning([{ id: id(1), answer: null }]), null);
});

test('ignore rules page by (scope, value) in code point order', () => {
  const rule = (scope: IgnoreRule['scope'], value: string): IgnoreRule => ({ scope, value, subdomains: false, ignored: true, rev: 1 as Rev });
  const rules = [rule('page', '\u{1D41A}'), rule('host', 'b.com'), rule('page', 'ａ'), rule('host', 'a.com')];
  const first = ignoreRulePage(rules, null, 3);
  assert.deepEqual(first.items.map((r) => r.value), ['a.com', 'b.com', 'ａ']);
  assert.equal(first.next, '["page","ａ"]');
  assert.deepEqual(ignoreRulePage(rules, first.next, 3), { items: [rules[0]], next: null });
});

test('limits clamp to 1 through the page size, and a page query keys like pageKeyOf', () => {
  assert.deepEqual([pageLimit(10_000, 500), pageLimit(0, 500), pageLimit(-3, 500), pageLimit(2.7, 500)], [500, 1, 1, 2]);
  assert.equal(pageKeyOfQuery('https://example.com/a?utm_source=x&b=1#top'), 'https://example.com/a?b=1');
  assert.equal(pageKeyOfQuery('pdf:abc'), 'pdf:abc');
});
