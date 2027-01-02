import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Doubled } from '../src/content/images.ts';
import { asksToRead, bareImageAt } from '../src/content/images.ts';
import type { Press } from '../src/content/press.ts';
import { coveredAt, pagesOwn, sameBounds, swapped, watchPress } from '../src/content/press.ts';
import type { Tree } from './page-fake.ts';
import { onPage } from './page-fake.ts';

const box = (width: number, height: number) => () => ({ left: 0, top: 0, right: width, bottom: height, width, height });
/** Runs `run` on a page, with the elements of `named` by their `role` style, each drawn as big as it says, and `stack` as what lies at every point, top first. */
function at<T>(trees: Tree[], stack: string[], run: (named: (role: string) => Element) => T, sizes: Record<string, [number, number]> = {}): T {
  return onPage(trees, ({ body }) => {
    const all = (element: Element): Element[] => [element, ...[...element.children].flatMap(all)];
    const named = (role: string): Element => all(body).find((element) => (element as unknown as { style: Record<string, string> }).style['role'] === role)!;
    for (const [role, [width, height]] of Object.entries(sizes)) Object.assign(named(role), { getBoundingClientRect: box(width, height) });
    Object.assign(document, { elementsFromPoint: () => [...stack.map(named), body], elementFromPoint: () => (stack[0] === undefined ? body : named(stack[0])) });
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
  const page: Tree[] = [
    ['div', { role: 'list' }, ['div', ['p', { role: 'row' }, 'Linh Tran'], ['p', { role: 'next' }, 'An Pham']]],
    ['div', ['p', { role: 'mail' }, 'Use the extra days to ', ['b', { role: 'part' }, 'read it again']]],
  ];
  /** `top`: what lies now where the first press fell, on `on`, which held `text`. */
  const from = (on: string, text: string, top: string, under: string, picked: string): boolean =>
    at(page, [top], (named) => swapped({ on: named(on), text, x: 10, y: 10 }, named(under), picked));
  assert.equal(from('row', 'Linh Tran', 'mail', 'mail', 'days'), true, 'a mail opened under the pointer');
  assert.equal(from('row', 'Linh Tran', 'row', 'row', 'Linh'), false);
  assert.equal(from('mail', 'Use the extra days to ', 'mail', 'part', 'again'), false, 'a hand that drifted onto the bold words beside it');
  assert.equal(from('row', 'Linh Tran', 'row', 'next', 'An'), false, 'or onto the element beside it');
  assert.equal(from('row', 'Linh Tran', 'next', 'next', 'An'), true, 'a button that gave way to the text beside it');
  assert.equal(from('list', '', 'list', 'row', 'Linh'), false, 'the first press fell between two lines');
  assert.equal(from('list', '', 'row', 'row', 'Linh'), true, 'text that came up where there was none');
  assert.equal(from('part', 'read it again', 'part', 'part', 'Use the extra days to read it again'), false, 'a triple click takes the text around the element too');
  assert.equal(from('row', 'reluctant', 'row', 'row', 'Linh'), true, 'a card that turned to its next word in the same element');
  assert.equal(from('list', '', 'list', 'list', 'Linh'), false, 'a clear layer over the text');
  at([['img', { role: 'image' }], ['meng-ocr', { role: 'frame' }]], ['frame'], (named) =>
    assert.equal(swapped({ on: named('image'), text: '', x: 10, y: 10 }, named('image'), 'abandoned'), false, 'an image whose frame Meng opened again'));
  at(page, ['mail'], (named) => assert.equal(swapped({ on: null, text: '', x: 0, y: 0 }, named('mail'), 'days'), false, 'a first press Meng did not see'));
  at([['div', ['p', { role: 'old' }, 'Use the extra  days']], ['div', ['p', { role: 'new' }, 'Use the extra days']]], ['new'], (named) =>
    assert.equal(swapped({ on: named('old'), text: 'Use the extra  days', x: 0, y: 0 }, named('new'), 'extra days'), false, 'a page that draws the same text again on a click'));
});

test('Test 64: a double click on a word typed in a field is the reader\'s, though the node of the field holds its first value', () => {
  const heard = new Map<string, (event: unknown) => void>();
  at([['textarea', { role: 'field' }, 'Draft']], ['field'], (named) => {
    const field = Object.assign(named('field'), { selectionStart: 4 });
    Object.assign(window, { addEventListener: (type: string, listener: (event: unknown) => void) => heard.set(type, listener) });
    Object.assign(document, { getSelection: () => null });
    const press = watchPress();
    const { setTimeout } = globalThis;
    Object.assign(globalThis, { setTimeout: () => 0 });
    heard.get('mousedown')!({ isTrusted: true, detail: 1, clientX: 10, clientY: 10, shiftKey: false, composedPath: () => [field] });
    Object.assign(globalThis, { setTimeout });
    assert.deepEqual([press.on, press.text, press.edits], [field, '', true]);
    assert.equal(pagesOwn(press, { x: 10, y: 10, under: field }, 2, 'postponed', true), false);
  });
});

test('Test 64: a selection the page made is told from one the reader made', () => {
  at([['div', ['p', { role: 'text' }, 'Budget approved yesterday'], ['p', { role: 'row', cursor: 'pointer' }, 'Linh'], ['i', { role: 'bar', cursor: 'col-resize' }]]], [], (named) => {
    const own = (role: string, by: { to?: number; clicks?: number; picked?: string; editing?: boolean; press?: Partial<Press> }): boolean => {
      const press: Press = { on: named(role), text: role === 'text' ? 'Budget approved yesterday' : '', edits: false, x: 0, y: 0, shift: false, held: null, ...by.press };
      return pagesOwn(press, { x: by.to ?? 0, y: 0, under: named(role) }, by.clicks ?? 1, by.picked ?? 'approved', by.editing ?? false);
    };
    assert.equal(own('text', {}), true, 'a title or a code box that selects itself on a click');
    assert.equal(own('text', { to: 80 }), false, 'a drag');
    assert.equal(own('text', { press: { shift: true } }), false, 'Shift and a click stretch a selection');
    assert.equal(own('row', { press: { shift: true } }), true, 'or pick rows');
    assert.equal(own('bar', { to: 80 }), true, 'a drag of a handle over text');
    assert.equal(own('text', { clicks: 2 }), false);
    assert.equal(own('text', { clicks: 2, picked: 'Budget approved yesterday' }), true, 'a double click that selects a whole name, to rename it');
    assert.equal(own('text', { clicks: 2, picked: 'approved yesterday', to: 60 }), false, 'a double click dragged on');
    assert.equal(own('text', { clicks: 3, picked: 'Budget approved yesterday' }), false);
    assert.equal(own('text', { clicks: 2, editing: true }), true, 'a field that took the place of the text');
    assert.equal(own('text', { clicks: 2, editing: true, press: { edits: true } }), false, 'a word in an editor');
  });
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
