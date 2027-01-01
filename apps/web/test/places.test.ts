import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MengLibrary } from '@meng/client';
import type { LemmaKey, LookupId, Page, Timestamp, WordSummary } from '@meng/domain';
import { translator } from '@meng/ui/i18n';
import { LocaleContext } from '../src/locale.tsx';
import type { Route, WordsView } from '../src/route.ts';
import { ALL_WORDS, hrefOf, routeOf } from '../src/route.ts';
import { WordsScreen } from '../src/screens/words.tsx';
import type { Places } from '../src/use.ts';
import { WebContext, forgetLookup, readRows } from '../src/use.ts';

const row = (lemma: string): WordSummary => ({
  word: { lemma: lemma as LemmaKey, rev: 0, status: 'learning' } as unknown as WordSummary['word'],
  spots: 1, lookups: 2, lastLookupAt: Date.UTC(2026, 11, 18) as Timestamp, meaning: null,
});

test('the word list and the history say in the URL what they show', () => {
  const routes: Route[] = [
    { screen: 'words', ...ALL_WORDS },
    { screen: 'words', search: 'chữ & số? #1 + 50%', sort: 'most_looked' },
    { screen: 'words', search: '', sort: 'alpha' },
    { screen: 'history', hidden: false },
    { screen: 'history', hidden: true },
    { screen: 'word', lemma: 'well-being' as LemmaKey },
  ];
  for (const route of routes) assert.deepEqual(routeOf(hrefOf(route)), route);
  assert.equal(hrefOf({ screen: 'words', ...ALL_WORDS }), '#/words');
  assert.deepEqual(routeOf('#/words?sort=newer'), { screen: 'words', ...ALL_WORDS });
  assert.deepEqual(routeOf(''), { screen: 'words', ...ALL_WORDS });
});

test('a list the reader comes back to draws its rows at once, and only under the same search and sort', () => {
  const meng = { words: () => new Promise<never>(() => {}) } as unknown as MengLibrary;
  const places: Places = new Map([['words', { href: '#/words?q=ch', items: [row('chapter'), row('child')], next: null, scroll: 900, keep: { screen: 'words' } }]]);
  const draw = (view: WordsView): string => renderToStaticMarkup(createElement(LocaleContext, { value: translator('vi') },
    createElement(WebContext, { value: { meng, signedOut: () => {}, places } }, createElement(WordsScreen, { view }))));
  assert.match(draw({ search: 'ch', sort: 'recent' }), /data-meng-word="chapter".*data-meng-word="child"/s);
  assert.match(draw({ search: 'ch', sort: 'recent' }), /value="ch"/);
  assert.doesNotMatch(draw({ search: 'ch', sort: 'alpha' }), /data-meng-word=/);
  assert.doesNotMatch(draw(ALL_WORDS), /data-meng-word=/);
});

test('an erased lookup leaves the lists the reader may come back to, and a word leaves with its last one', () => {
  const places: Places = new Map([
    ['words', { href: '#/words', items: [row('chapter'), row('child')], next: null, scroll: 900, keep: { screen: 'words' } }],
    ['history', { href: '#/history', items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], next: null, scroll: 300, keep: { screen: 'history', open: null, hasHidden: false } }],
  ]);
  const words = (): unknown[] => (places.get('words')?.items as WordSummary[]).map((one) => [one.word.lemma, one.lookups]);
  const erase = (id: string, lemma: string | null, hidden = false): void => forgetLookup(places, { id, lemma, hidden } as { id: LookupId; lemma: LemmaKey | null; hidden: boolean });
  erase('b', 'child');
  assert.deepEqual(places.get('history')?.items, [{ id: 'a' }, { id: 'c' }]);
  assert.deepEqual(words(), [['chapter', 2], ['child', 1]]);
  erase('hidden', 'child', true);
  assert.deepEqual(words(), [['chapter', 2], ['child', 1]], 'a word never counted its hidden lookups');
  erase('a', 'child');
  erase('c', null);
  assert.deepEqual(places.get('history')?.items, []);
  assert.deepEqual(words(), [['chapter', 2]]);
});

test('reading a list again takes as many rows as it had, over as many pages as the server needs', async () => {
  const all = Array.from({ length: 12 }, (_, index) => index);
  const asked: Array<[string | null, number]> = [];
  const load = async (cursor: string | null, limit: number): Promise<Page<number>> => {
    asked.push([cursor, limit]);
    const from = cursor === null ? 0 : Number(cursor);
    const to = from + Math.min(limit, 5);
    return { items: all.slice(from, to), next: to < all.length ? String(to) : null };
  };
  assert.deepEqual(await readRows(load, 8), { items: all.slice(0, 8), next: '8' });
  assert.deepEqual(asked, [[null, 8], ['5', 3]]);
  assert.deepEqual(await readRows(load, 50), { items: all, next: null });
});
