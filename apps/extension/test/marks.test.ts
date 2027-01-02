import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MarkView } from '@meng/client';
import { PAGE_STYLE } from '@meng/ui/themes';
import type { FoundPlace } from '../src/content/marks.ts';
import { findPlaces, highlightCss, litLookup, markCss } from '../src/content/marks.ts';
import { findQuote, formsMayPlace, wordSet } from '../src/content/surface.ts';
import { finish } from '../src/content/turns.ts';

const placesOf = (...asked: Parameters<typeof findPlaces>): FoundPlace[] => [...findPlaces(...asked)].flatMap((some) => some ?? []);

const mark = (id: string, text: string, sentence: string, forms: string[] = []): MarkView => ({
  lookupId: id as never, pending: false, waiting: false, mode: 'word', text, anchor: null, pageIndex: null, sentence,
  lemma: text as never, status: null, forms: forms as never, meaning: null, phonetic: null, senses: [], sections: [],
});
test('findPlaces: each lookup has only the place it was looked up, never the other places of its word (Đông, 17/12/2026)', () => {
  const text = 'They run fast. We run home. Dogs run, cats ran.';
  const first: MarkView = { ...mark('l1', 'run', 'They run fast.', ['ran']), anchor: { exact: 'run', prefix: 'They ', suffix: ' fast.' } };
  const second: MarkView = { ...mark('l2', 'run', 'We run home.', ['ran']), anchor: { exact: 'run', prefix: 'We ', suffix: ' home.' } };
  const found = placesOf([first, second], [text], () => 0);
  assert.deepEqual(found.map((one) => [one.mark.lookupId, one.start]), [['l1', 5], ['l2', 18]]);
  const offByOne: MarkView = { ...first, anchor: { exact: ' run', prefix: 'They', suffix: ' fast.' } };
  assert.deepEqual(placesOf([offByOne], [text], () => 0).length, 1, 'a place found a character off is still the one place');
});

test('findPlaces finds a lookup in the region of its page, even with no DOM, and nothing on a page whose text is not read yet', () => {
  const pages = ['Tides run high.', 'Rivers run low. They run on.'];
  const looked: MarkView = { ...mark('l1', 'run', 'Rivers run low.'), pageIndex: 1, anchor: { exact: 'run', prefix: 'Rivers ', suffix: ' low.' } };
  assert.deepEqual(placesOf([looked], pages, (pageIndex) => pageIndex ?? 0).map((one) => [one.region, one.start]), [[1, 7]]);
  assert.deepEqual(placesOf([looked], [pages[0]!], (pageIndex) => pageIndex ?? 0), []);
});

test('findPlaces: a lookup whose place is known goes there, not to the first of two copies that read the same', () => {
  const text = 'Terms apply here. Terms apply here.';
  const looked: MarkView = { ...mark('l1', 'apply', 'Terms apply here.'), anchor: { exact: 'apply', prefix: 'Terms ', suffix: ' here.' } };
  assert.deepEqual(placesOf([looked], [text], () => 0).map((one) => one.start), [6]);
  assert.deepEqual(placesOf([looked], [text], () => 0, undefined, () => [24, 29]).map((one) => one.start), [24]);
  assert.deepEqual(placesOf([looked], [text], () => 0, undefined, () => null).map((one) => one.start), [6], 'gone from there, it is searched for');
  assert.deepEqual(placesOf([looked], [text], () => 0, undefined, () => 24).map((one) => one.start), [24], 'nearest to where it stood');
});

test('findPlaces: a word with no forms whose quote is not on the page as saved is unsure, and its forms find it the same as when they came with the mark', () => {
  const text = 'Yesterday they ran fast. We walk home.';
  const moved: MarkView = { ...mark('l1', 'run', 'Yesterday they run fast.'), anchor: { exact: 'run', prefix: 'Yesterday they ', suffix: ' fast.' } };
  const kept: MarkView = { ...mark('l2', 'walk', 'We walk home.'), anchor: { exact: 'walk', prefix: 'We ', suffix: ' home.' } };
  const unsure: string[] = [];
  const found = placesOf([moved, kept], [text], () => 0, (one) => unsure.push(one.lookupId));
  assert.deepEqual([unsure, found.map((one) => one.mark.lookupId)], [['l1'], ['l2']], 'without forms the changed word is not placed, and is reported');
  const withForms = placesOf([{ ...moved, forms: ['ran', 'run'] as never }, kept], [text], () => 0, (one) => unsure.push(one.lookupId));
  assert.deepEqual(withForms.map((one) => [one.mark.lookupId, one.start]), [['l1', 15], ['l2', 28]]);
  assert.deepEqual(unsure, ['l1'], 'a mark with forms is never reported again');
});

test('findPlaces: a word whose sentence is not near enough on the page is not unsure, since no form of its lemma could place it there', () => {
  const frame = 'Sponsored. Buy shoes, they ran out.';
  const elsewhere: MarkView = { ...mark('l1', 'run', 'Yesterday the children run to the old school by the river.'), anchor: { exact: 'run', prefix: 'children ', suffix: ' to' } };
  const unsure: string[] = [];
  assert.deepEqual(placesOf([elsewhere], [frame], () => 0, (one) => unsure.push(one.lookupId)), []);
  assert.deepEqual(unsure, []);
});

test('formsMayPlace is a bound: where it says no, the forms never change where findQuote places a lookup', () => {
  const vocabulary = ['run', 'ran', 'runs', 'the', 'dog', 'cat', 'home', 'fast', 'river', 'old', 'we', 'they', 'blue', 'sky'];
  let seed = 7;
  const next = (n: number): number => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed % n;
  };
  const elsewhere = ['tree', 'bird', 'rain', 'song', 'lamp', 'road'];
  const words = (n: number, from = vocabulary): string => Array.from({ length: n }, () => from[next(from.length)]).join(' ');
  let pruned = 0;
  for (let round = 0; round < 3000; round++) {
    const text = `${words(4 + next(30))}.`;
    const sentence = `${words(2 + next(10), [...elsewhere, ...elsewhere.slice(0, 1 + next(5)).map((_, at) => vocabulary[at]!)])}.`;
    const spot = { anchor: { exact: 'run', prefix: `${words(next(3))} `, suffix: ` ${words(next(3))}` }, sentence, forms: [] as string[] };
    if (formsMayPlace(finish(wordSet(text)), sentence)) continue;
    pruned++;
    assert.deepEqual(findQuote(text, { ...spot, forms: ['ran', 'runs'] }), findQuote(text, spot), `${text} | ${sentence}`);
  }
  assert.ok(pruned > 500, `only ${pruned} cases were pruned`);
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
