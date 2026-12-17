import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MarkView } from '@meng/client';
import { PAGE_STYLE } from '@meng/ui/themes';
import type { OtherPlace } from '../src/content/marks.ts';
import { findPlaces, highlightCss, litLookup, otherPlaces, overlapping } from '../src/content/marks.ts';

const mark = (id: string, text: string, sentence: string, forms: string[] = []): MarkView => ({
  lookupId: id as never, pending: false, waiting: false, mode: 'word', text, anchor: null, pageIndex: null, sentence,
  lemma: text as never, status: null, forms: forms as never, meaning: null, phonetic: null, senses: [], sections: [],
});
const PAGE = 'They run fast. We run home. Dogs run, cats ran. Running is not run-on? A rerun.';
const at = (word: string, nth: number): number => {
  let from = -1;
  for (let i = 0; i <= nth; i++) from = PAGE.indexOf(word, from + 1);
  return from;
};

test('two lookups of one word in two sentences: each skips its own place and steps onto the other one as looked up', () => {
  const first = mark('l1', 'run', 'They run fast.', ['ran']);
  const second = mark('l2', 'run', 'We run home.', ['ran']);
  const owner = new Map([[at('run', 0), 'l1'], [at('run', 1), 'l2']]);
  const others = otherPlaces([first, second], [PAGE], (_region, start) => (owner.has(start) ? [owner.get(start)! as never] : []));
  const of = (id: string) => others.filter((one) => one.mark.lookupId === id);
  assert.deepEqual(of('l1').map((one) => PAGE.slice(one.start, one.end)), ['run', 'run', 'ran', 'run'], '"Running" and "rerun" are not whole words; "run-on" starts with the word');
  assert.deepEqual(of('l1').map((one) => one.occurrence), [1, 2, 3, 4], 'numbered from 1 in page order');
  assert.deepEqual(of('l1').map((one) => one.lookedUp), [true, false, false, false], 'the place of the second lookup is looked up already');
  assert.deepEqual(of('l2').map((one) => [one.start, one.lookedUp]), [[at('run', 0), true], ...of('l1').slice(1).map((one) => [one.start, false])]);
  assert.ok(others.every((one) => owner.get(one.start) !== one.mark.lookupId), 'a lookup never counts its own place');
});

test('findPlaces: a word inside a looked-up passage, or a place found a character off, counts as looked up', () => {
  const text = 'Rivers run low. They say: the people run on.';
  const word: MarkView = { ...mark('l1', 'run', 'Rivers run low.'), anchor: { exact: 'run', prefix: 'Rivers ', suffix: ' low.' } };
  const passage: MarkView = { ...mark('l2', 'the people run on', 'They say: the people run on.'), mode: 'passage', anchor: { exact: 'the people run on', prefix: 'say: ', suffix: '.' } };
  const found = findPlaces([word, passage], [text], () => 0);
  assert.deepEqual(found.map((one) => [one.mark.lookupId, one.occurrence, one.lookedUp]), [['l1', 0, false], ['l2', 0, false], ['l1', 1, true]]);
  const offByOne: MarkView = { ...word, anchor: { exact: ' run', prefix: 'Rivers', suffix: ' low.' } };
  assert.deepEqual(findPlaces([offByOne], [text], () => 0).map((one) => one.occurrence), [0, 1], 'its own place is skipped even when the anchor starts on the space before it');
});

test('other places are found in every region, case aside, and passages count none', () => {
  const word = mark('l1', 'Vote', 'The vote was close.');
  const passage = { ...mark('l2', 'the vote', 'The vote was close.'), mode: 'passage' } as MarkView;
  const others = otherPlaces([word, passage], ['The vote was close.', 'VOTE now, vote often.'], () => []);
  assert.deepEqual(others.map((one) => [one.region, one.occurrence]), [[0, 1], [1, 2], [1, 3]]);
  assert.ok(others.every((one) => one.mark.lookupId === 'l1'));
  assert.deepEqual(otherPlaces([passage], ['the vote'], () => []), []);
});

test('findPlaces finds a lookup in the region of its page, even with no DOM, and numbers the other places across regions', () => {
  const pages = ['Tides run high.', 'Rivers run low. They run on.'];
  const looked: MarkView = { ...mark('l1', 'run', 'Rivers run low.'), pageIndex: 1, anchor: { exact: 'run', prefix: 'Rivers ', suffix: ' low.' } };
  const found = findPlaces([looked], pages, (pageIndex) => pageIndex ?? 0);
  assert.deepEqual(found.map((one) => [one.region, one.start, one.occurrence]), [[1, 7, 0], [0, 6, 1], [1, 21, 2]], 'the looked-up place first, then page order');
  assert.deepEqual(findPlaces([looked], [pages[0]!], (pageIndex) => pageIndex ?? 0).map((one) => one.occurrence), [1], 'a page whose text is not read yet holds no place');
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

test('litLookup: the open card wins over a place the pointer passes, and the pointed place lights when no card is open', () => {
  assert.equal(litLookup('open', 'other'), 'open');
  assert.equal(litLookup(null, 'pointed'), 'pointed');
  assert.equal(litLookup('open', null), 'open');
  assert.equal(litLookup(null, null), null);
});

test('overlapping names the same places as comparing every pair, with short and long places in two regions', () => {
  let seed = 11;
  const next = (below: number): number => (seed = (seed * 1103515245 + 12345) >>> 0) % below;
  const places: OtherPlace[] = Array.from({ length: 300 }, (_, i) => {
    const start = next(5000);
    return { region: next(2), start, end: start + 1 + (i % 25 === 0 ? next(800) : next(12)), mark: mark(`l${i}`, 'w', '') , occurrence: 0, lookedUp: false };
  });
  const find = overlapping(places);
  for (let i = 0; i < 2000; i++) {
    const region = next(3);
    const start = next(5200);
    const end = start + 1 + next(15);
    const expected = places.filter((one) => one.region === region && one.start < end && start < one.end).map((one) => one.mark.lookupId).sort();
    assert.deepEqual(find(region, start, end).sort(), expected);
  }
});
