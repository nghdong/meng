import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MarkView } from '@meng/client';
import { PAGE_STYLE } from '@meng/ui/themes';
import { findPlaces, highlightCss, litLookup, markCss } from '../src/content/marks.ts';

const mark = (id: string, text: string, sentence: string, forms: string[] = []): MarkView => ({
  lookupId: id as never, pending: false, waiting: false, mode: 'word', text, anchor: null, pageIndex: null, sentence,
  lemma: text as never, status: null, forms: forms as never, meaning: null, phonetic: null, senses: [], sections: [],
});
test('findPlaces: each lookup has only the place it was looked up, never the other places of its word (Đông, 17/12/2026)', () => {
  const text = 'They run fast. We run home. Dogs run, cats ran.';
  const first: MarkView = { ...mark('l1', 'run', 'They run fast.', ['ran']), anchor: { exact: 'run', prefix: 'They ', suffix: ' fast.' } };
  const second: MarkView = { ...mark('l2', 'run', 'We run home.', ['ran']), anchor: { exact: 'run', prefix: 'We ', suffix: ' home.' } };
  const found = findPlaces([first, second], [text], () => 0);
  assert.deepEqual(found.map((one) => [one.mark.lookupId, one.start]), [['l1', 5], ['l2', 18]]);
  const offByOne: MarkView = { ...first, anchor: { exact: ' run', prefix: 'They', suffix: ' fast.' } };
  assert.deepEqual(findPlaces([offByOne], [text], () => 0).length, 1, 'a place found a character off is still the one place');
});

test('findPlaces finds a lookup in the region of its page, even with no DOM, and nothing on a page whose text is not read yet', () => {
  const pages = ['Tides run high.', 'Rivers run low. They run on.'];
  const looked: MarkView = { ...mark('l1', 'run', 'Rivers run low.'), pageIndex: 1, anchor: { exact: 'run', prefix: 'Rivers ', suffix: ' low.' } };
  assert.deepEqual(findPlaces([looked], pages, (pageIndex) => pageIndex ?? 0).map((one) => [one.region, one.start]), [[1, 7]]);
  assert.deepEqual(findPlaces([looked], [pages[0]!], (pageIndex) => pageIndex ?? 0), []);
});

test('highlightCss: a faint line at rest, the wavy red only for the place the pointer is on, and the hot rules after the resting ones', () => {
  const css = highlightCss(PAGE_STYLE);
  const rule = (name: string): string => css.match(new RegExp(`::highlight\\(${name}\\) \\{([^}]*)\\}`))?.[1] ?? '';
  assert.match(rule('meng-mark'), /underline solid rgba\(224, 53, 35, 0\.35\) 1px/);
  assert.match(rule('meng-pending'), /underline dotted .* 1px/);
  assert.match(rule('meng-mark-hot'), /underline wavy #e03523 2px; .*background-color: rgba\(224, 53, 35, 0\.07\)/);
  assert.match(rule('meng-pending-hot'), /underline dotted #9a5b12 2px/);
  assert.doesNotMatch(rule('meng-mark'), /wavy|background/);
  assert.ok(css.indexOf('meng-mark-hot') > css.indexOf('::highlight(meng-pending)'));
});

test('markCss: the text read in images draws its marks by class with the rules of the page highlights', () => {
  const css = markCss(PAGE_STYLE, (name) => `span.${name}`);
  assert.equal(css.replaceAll(/span\.(meng-[a-z-]+)/g, '::highlight($1)'), highlightCss(PAGE_STYLE));
  assert.doesNotMatch(css, /::highlight/);
});

test('litLookup: the open card wins over a place the pointer passes, and the pointed place lights when no card is open', () => {
  assert.equal(litLookup('open', 'other'), 'open');
  assert.equal(litLookup(null, 'pointed'), 'pointed');
  assert.equal(litLookup('open', null), 'open');
  assert.equal(litLookup(null, null), null);
});
