import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Doubled } from '../src/content/images.ts';
import { asksToRead, bareImageAt } from '../src/content/images.ts';
import { coveredAt, sameBounds, swapped } from '../src/content/press.ts';
import type { Tree } from './page-fake.ts';
import { onPage } from './page-fake.ts';

const box = (width: number, height: number) => () => ({ left: 0, top: 0, right: width, bottom: height, width, height });
/** Runs `run` on a page, with the elements of `named` by their `role` style, each drawn as big as it says, and `stack` as what lies at every point, top first. */
function at<T>(trees: Tree[], stack: string[], run: (named: (role: string) => Element) => T, sizes: Record<string, [number, number]> = {}): T {
  return onPage(trees, ({ body }) => {
    const all = (element: Element): Element[] => [element, ...[...element.children].flatMap(all)];
    const named = (role: string): Element => all(body).find((element) => (element as unknown as { style: Record<string, string> }).style['role'] === role)!;
    for (const [role, [width, height]] of Object.entries(sizes)) Object.assign(named(role), { getBoundingClientRect: box(width, height) });
    Object.assign(document, { elementsFromPoint: () => [...stack.map(named), body] });
    const media = { HTMLImageElement: class {}, HTMLCanvasElement: class {}, HTMLVideoElement: class {}, innerWidth: 1200, innerHeight: 800 };
    const saved = Object.fromEntries(Object.keys(media).map((name) => [name, (globalThis as Record<string, unknown>)[name]]));
    Object.assign(globalThis, media);
    try {
      return run(named);
    } finally {
      Object.assign(globalThis, saved);
    }
  });
}

test('Test 64: a double click on an image is the page\'s own, unless the reader had Meng read one there', () => {
  const plain: Doubled = { held: null, used: false, empty: false, bare: true, cursor: 'auto' };
  assert.equal(asksToRead(plain), false, 'a mail, a file, a photo on a page where Meng read nothing');
  assert.equal(asksToRead({ ...plain, used: true }), true, 'the next image of a page where the reader had one read');
  for (const cursor of ['pointer', 'grab', 'zoom-in', 'move']) assert.equal(asksToRead({ ...plain, used: true, cursor }), false, `a cursor of the page's own: ${cursor}`);
  assert.equal(asksToRead({ ...plain, used: true, bare: false }), false, 'the picture behind a mail box');
  assert.equal(asksToRead({ ...plain, used: true, empty: true }), false, 'an image Meng found no text in is not read and told of again');
});

test('Test 64: a word of an image Meng holds opens its frame again on a double click, a blank spot of it does not', () => {
  const held: Doubled = { held: 'word', used: false, empty: false, bare: true, cursor: 'pointer' };
  assert.equal(asksToRead(held), true, 'its text came back from an earlier visit, so no picture is taken');
  assert.equal(asksToRead({ ...held, held: 'blank', used: true }), false);
  assert.equal(asksToRead({ ...held, held: 'open', used: true }), false, 'the open frame takes the press itself');
});

test('Test 64: the picture behind a page with text is not an image to double-click, a picture with nothing over it is', () => {
  const theme: Tree = ['div', { role: 'theme', backgroundImage: 'url("sea.jpg")' }];
  const sizes: Record<string, [number, number]> = { theme: [1200, 800] };
  at([theme, ['div', { role: 'mail' }, ['p', { role: 'row' }, 'Quarterly review']]], ['mail', 'theme'], () => assert.equal(bareImageAt(600, 700), null), sizes);
  at([['div', { role: 'theme', backgroundImage: 'url("sea.jpg")' }, ['h1', 'Welcome aboard']]], ['theme'], () => assert.equal(bareImageAt(600, 700), null, 'a banner with its own title'), sizes);
  at([theme, ['div', { role: 'glass' }]], ['glass', 'theme'], (named) => assert.equal(bareImageAt(600, 700), named('theme'), 'a clear layer with no text'), sizes);
});

test('Test 64: a double click whose first press opened something else ends on text the reader never pointed at', () => {
  at([['div', { role: 'list' }, ['div', ['p', { role: 'row' }, 'Linh Tran'], ['p', { role: 'next' }, 'An Pham']]], ['div', ['p', { role: 'mail' }, 'Use the extra days to read it again']]], [], (named) => {
    assert.equal(swapped(named('row'), named('mail'), 'days'), true, 'a mail opened under the pointer');
    assert.equal(swapped(named('row'), named('row'), 'Linh'), false);
    assert.equal(swapped(named('row'), named('next'), 'An'), false, 'a hand that moved to the element beside it');
    assert.equal(swapped(named('list'), named('row'), 'Linh'), false, 'the first press fell between two lines');
    assert.equal(swapped(null, named('mail'), 'days'), false, 'a first press Meng did not see');
  });
  at([['div', ['p', { role: 'old' }, 'Use the extra  days']], ['div', ['p', { role: 'new' }, 'Use the extra days']]], [], (named) =>
    assert.equal(swapped(named('old'), named('new'), 'extra days'), false, 'a page that draws the same text again on a click'));
});

test('Test 64: a dialog over the text covers it; a tooltip, the text\'s own box and its neighbours do not', () => {
  const list: Tree = ['div', { role: 'page' }, ['div', ['div', ['div', ['p', { role: 'text' }, 'Planning session']]]]];
  const over = (width: number, height: number): boolean => at([list, ['div', { role: 'layer' }, ['b', { role: 'title' }, 'Edit event']]], ['title', 'layer', 'text'], (named) => coveredAt(named('text'), 10, 10),
    { layer: [width, height], title: [90, 20] });
  assert.equal(over(1200, 800), true);
  assert.equal(over(190, 40), false, 'a row of icons beside the pointer');
  at([list], ['text'], (named) => assert.equal(coveredAt(named('text'), 10, 10), false));
  at([['div', ['div', ['p', { role: 'text' }, 'A line of a PDF'], ['div', { role: 'sheet' }]]]], ['sheet', 'text'], (named) => assert.equal(coveredAt(named('text'), 10, 10), false, 'the sheet pdf.js lays over its page'), { sheet: [800, 1000] });
});

test('Test 64: a press that leaves the selection as it was is told from one that made it', () => {
  onPage([['p', 'The committee postponed the review']], ({ select }) => {
    assert.equal(sameBounds(select('postponed'), select('postponed')), true);
    assert.equal(sameBounds(select('postponed'), select('postponed the')), false);
    assert.equal(sameBounds(null, null), false, 'no selection is not one kept');
  });
});
