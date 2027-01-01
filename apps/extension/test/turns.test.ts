import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import type { MarkView, PageMarks } from '@meng/client';
import { life } from '../src/content/life.ts';
import type { Region } from '../src/content/marks.ts';
import { createMarker } from '../src/content/marks.ts';
import type { TextIndex } from '../src/content/surface.ts';
import { indexText, readText, textSurface } from '../src/content/surface.ts';
import type { Steps } from '../src/content/turns.ts';
import { TURN_MS, finish, nextTurn } from '../src/content/turns.ts';

/** A tree of elements and texts whose links can be changed between two steps of a walk. */
interface Fake { nodeType: number; tagName?: string; data?: string; parentNode: Fake | null; kids: Fake[]; readonly firstChild: Fake | null; readonly nextSibling: Fake | null; getRootNode(): unknown }
const node = (nodeType: number, rest: { tagName?: string; data?: string }, kids: Fake[] = []): Fake => {
  const made: Fake = {
    nodeType, ...rest, parentNode: null, kids,
    get firstChild() { return made.kids[0] ?? null; },
    get nextSibling() { return made.parentNode?.kids[made.parentNode.kids.indexOf(made) + 1] ?? null; },
    getRootNode: () => document,
  };
  for (const kid of kids) kid.parentNode = made;
  return made;
};
const words = (data: string): Fake => node(3, { data });
const element = (tagName: string, ...kids: Fake[]): Fake => node(1, { tagName }, kids);
const remove = (one: Fake): void => {
  one.parentNode!.kids = one.parentNode!.kids.filter((kid) => kid !== one);
  one.parentNode = null;
};
const body = (paragraphs: number): Fake => element('BODY', ...Array.from({ length: paragraphs }, (_, i) => element('P', words(`Line ${i} ends.`))));
const asNode = (one: Fake): Node => one as unknown as Node;

interface FakeRange { startContainer?: unknown; endContainer?: unknown }
let now: number;
let tasks: Array<{ run: () => void; priority: string }>;
let highlights: Map<string, Set<FakeRange>>;
const world = globalThis as unknown as Record<string, unknown>;
const NAMES = ['document', 'CSS', 'CSSStyleSheet', 'Highlight', 'scheduler', 'performance'] as const;
const before = NAMES.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
beforeEach(() => {
  now = 0;
  tasks = [];
  highlights = new Map();
  const createRange = (): FakeRange => Object.assign({} as FakeRange, {
    setStart(this: FakeRange, at: unknown) { this.startContainer = at; },
    setEnd(this: FakeRange, at: unknown) { this.endContainer = at; },
  });
  const fakes = {
    document: { createRange, adoptedStyleSheets: [] }, CSS: { highlights }, CSSStyleSheet: class {}, Highlight: Set, performance: { now: () => now },
    scheduler: { postTask: (run: () => void, { priority }: { priority: string }) => {
      tasks.push({ run, priority });
      return Promise.resolve();
    } },
  };
  for (const [name, value] of Object.entries(fakes)) Object.defineProperty(globalThis, name, { value, configurable: true });
});
afterEach(() => {
  life().over.abort();
  delete world.__mengLife;
  // The fallback timers of turns that never ran find the draw over.
  for (const { run } of tasks) run();
  NAMES.forEach((name, at) => { if (before[at] === undefined) delete world[name]; else Object.defineProperty(globalThis, name, before[at]); });
});

const mark = (n: number, more: Partial<MarkView> = {}): MarkView => ({
  lookupId: `l${n}` as never, pending: false, waiting: false, mode: 'passage', text: `${n}`, anchor: { exact: `${n}`, prefix: 'Line ', suffix: ' ends.' }, pageIndex: null,
  sentence: `Line ${n} ends.`, lemma: null, status: null, forms: [], meaning: null, phonetic: null, senses: [], sections: [], ...more,
});
const marksOf = (...marks: MarkView[]): PageMarks => ({ pageKey: 'page' as never, ignoredBy: [], marks });
const some = (count: number): PageMarks => marksOf(...Array.from({ length: count }, (_, i) => mark(i)));
/** A marker over `page`, where a stop in the work takes 1 ms. */
function marker(page: Fake) {
  const world = { reads: 0 };
  const made = createMarker({
    all: function* (): Steps<Region[]> {
      world.reads++;
      const index = indexText(asNode(page));
      yield;
      return [{ text: index.text, index }];
    },
    regionOf: () => {
      now++;
      return 0;
    },
    reveal: () => {},
  });
  return { ...made, world };
}
const underlined = (): number => highlights.get('meng-mark')?.size ?? 0;
const turn = (): void => tasks.shift()!.run();

test('a page with no looked-up word is never read, nor one whose lookups were made in fields, which have no place', () => {
  const on = marker(body(3));
  let ends = 0;
  for (const marks of [marksOf(), marksOf(mark(1, { anchor: null })), { ...some(2), ignoredBy: ['page'] as never }]) on.draw(marks, () => { ends++; });
  assert.deepEqual([on.world.reads, ends, tasks.length], [0, 3, 0]);
  on.draw(some(2), () => { ends++; });
  assert.deepEqual([on.world.reads, ends, underlined()], [1, 4, 2]);
});

test('a long draw gives the page its turn every TURN_MS, and the underlines show as they are found', () => {
  const on = marker(body(40));
  let ends = 0;
  on.draw(some(40), () => { ends++; });
  const seen = [underlined()];
  while (tasks.length > 0) {
    assert.deepEqual([tasks.length, tasks[0]!.priority, ends], [1, 'background', 0], 'one turn waits at a time, behind the work of the page');
    const from = now;
    turn();
    assert.ok(now - from < TURN_MS + 4, `a turn of ${now - from} ms: no more than a few lookups past its end`);
    seen.push(underlined());
  }
  assert.deepEqual([seen[0], seen.at(-1), ends], [TURN_MS, 40, 1]);
  assert.ok(seen.slice(1, -1).every((count, at) => count > seen[at]!), `${seen.join()}: more at each turn`);
});

test('a redraw asked for during a draw waits for its end, and newer marks take its place', () => {
  const on = marker(body(40));
  const ends: string[] = [];
  const marks = some(40);
  on.draw(marks, () => ends.push('first'));
  on.draw(marks, () => ends.push('again'));
  on.draw(marks, () => ends.push('and again'));
  while (ends.length === 0) turn();
  assert.deepEqual([ends, on.world.reads, tasks.length], [['first'], 1, 1], 'the redraw begins in a turn of its own');
  while (tasks.length > 0) turn();
  assert.deepEqual([ends, on.world.reads], [['first', 'and again'], 2], 'the page is read again, once for all that changed meanwhile');

  on.draw({ ...marks }, () => ends.push('older'));
  on.draw(some(3), () => ends.push('newer'));
  while (tasks.length > 0) turn();
  assert.deepEqual([ends.slice(2), underlined()], [['newer'], 3]);
});

test('a redraw keeps the underlines that stand until it ends, and drops at once those of lookups erased', () => {
  const page = body(40);
  const on = marker(page);
  on.draw(some(40), () => {});
  on.placed();
  tasks = [];
  remove(page.kids[39]!);
  on.draw(some(40), () => {});
  while (tasks.length > 0) {
    assert.equal(underlined(), 40, 'nothing blinks');
    turn();
  }
  assert.equal(underlined(), 39, 'the text that went takes its underline with it');
  on.draw(some(20), () => {});
  assert.ok(tasks.length > 0);
  assert.equal(underlined(), 20);
});

test('an answer that needs every place ends the draw at once, and `settled` waits for it', () => {
  const on = marker(body(40));
  const heard: string[] = [];
  on.draw(some(40), () => heard.push('done'));
  on.settled(() => heard.push('settled'));
  assert.deepEqual([underlined(), heard], [TURN_MS, []]);
  assert.equal(on.state({ kind: 'web', url: 'https://a.example/', title: '' }).places.length, 40);
  assert.deepEqual([underlined(), heard], [40, ['done', 'settled']]);
  turn();
  assert.deepEqual([heard.length, tasks.length], [2, 0], 'the turn that waited finds nothing to do');
  on.settled(() => heard.push('at once'));
  assert.equal(heard.length, 3);
});

test('an answer comes at the end of the draw under way, even when the page asks for a redraw in every one', () => {
  const on = marker(body(40));
  const marks = some(40);
  let ends = 0;
  let answered: number | null = null;
  on.draw(marks, () => { ends++; });
  on.settled(() => { answered = ends; });
  for (let i = 0; i < 40; i++) {
    on.draw(marks, () => { ends++; });
    turn();
  }
  assert.ok(ends > 1);
  assert.equal(answered, 1);
});

test('the places keep the order of the marks, newest first, whatever was placed before: a newer lookup over an older one gets the pointer', () => {
  const on = marker(body(5));
  const older = mark(3);
  const newer = mark(9, { anchor: { exact: 'Line 3', prefix: '', suffix: ' ends.' }, sentence: 'Line 3 ends.' });
  on.draw(marksOf(older), () => {});
  on.draw(marksOf(newer, older), () => {});
  assert.deepEqual(on.placed().map((one) => one.mark.lookupId), ['l9', 'l3']);
});

test('a draw ends with the run of Meng that began it', () => {
  const on = marker(body(40));
  on.draw(some(40), () => assert.fail('the draw went on'));
  life().over.abort();
  assert.equal(highlights.size, 0);
  turn();
  assert.deepEqual([highlights.size, tasks.length, on.placed().length], [0, 0, TURN_MS]);
});

test('nextTurn: the page that is never idle gives Meng its turn after a moment, and a turn runs once', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let runs = 0;
  nextTurn(() => { runs++; });
  t.mock.timers.tick(99);
  assert.equal(runs, 0);
  t.mock.timers.tick(1);
  assert.equal(runs, 1);
  turn();
  assert.equal(runs, 1);
  nextTurn(() => { runs++; });
  turn();
  t.mock.timers.tick(1000);
  assert.equal(runs, 2);
});

test('a walk over a page that changes: what goes and comes around it does no harm, and it stops when the element it is in goes', () => {
  const whole = (steps: Steps<TextIndex | null>): string | null => finish(steps)?.text ?? null;
  const page = body(400);
  const steps = readText(asNode(page));
  steps.next();
  remove(page.kids[3]!);
  remove(page.kids[399 - 1]!);
  page.kids.push(Object.assign(element('P', words('A late line.')), { parentNode: page }));
  const text = whole(steps)!;
  assert.match(text, /^Line 0 ends\.\n.*Line 397 ends\.\nLine 398 ends\.\nA late line\.$/s);
  assert.equal(text.split('\n').length, 400);

  for (const goes of [(at: Fake) => at, (at: Fake) => at.parentNode!]) {
    const long = element('BODY', element('DIV', ...body(400).kids));
    const walk = readText(asNode(long));
    walk.next();
    // 256 nodes are read: the DIV, 127 paragraphs with their text, and a paragraph whose text comes next.
    remove(goes(long.kids[0]!.kids[127]!.kids[0]!));
    assert.equal(whole(walk), null);
  }
});

test('the index read in turns: one read while the page changed is not kept, and a page that takes the walk\'s place away each time is read in one go', () => {
  let page = body(400);
  let version = 0;
  const surface = textSurface(() => page as never, () => ({ kind: 'web', url: 'https://a.example/', title: '' }), { snapToWord: () => true, version: () => version });
  const steady = finish(surface.reading());
  assert.equal(finish(surface.reading()), steady, 'a page that did not change is not read again');
  version++;
  const steps = surface.reading();
  steps.next();
  version++;
  assert.notEqual(finish(steps), finish(surface.reading()));

  page = body(400);
  version++;
  const walk = surface.reading();
  let stops = 0;
  let step = walk.next();
  for (; step.done !== true; step = walk.next()) {
    stops++;
    for (const kid of page.kids) kid.parentNode = null;
    page = body(400);
    version++;
  }
  assert.deepEqual([stops, step.value.text.split('\n').length, step.value.nodes[0]], [3, 400, page.kids[0]!.kids[0]]);
});
