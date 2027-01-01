import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { PageMarks } from '@meng/client';
import { PAGE_STYLE } from '@meng/ui/themes';
import type { OpenTab, TabScript, TakeoverChrome } from '../src/background/takeover.ts';
import { arrive, resume, takeOver } from '../src/background/takeover.ts';
import type { Handover, Life } from '../src/content/life.ts';
import { endListeners, ended, life, onEnd } from '../src/content/life.ts';
import { createMarker } from '../src/content/marks.ts';

const { content_scripts: scripts } = JSON.parse(readFileSync(join(import.meta.dirname, '../manifest.json'), 'utf8')) as { content_scripts: TabScript[] };
const YOUTUBE = 3;
/** The background's `chrome` over a window of tabs. `answers`: what `arrive` says in a tab, `true` when not named; `null` for a tab that never answers. */
function openTabs(tabs: OpenTab[], answers: Record<number, boolean | null> = {}): { chrome: TakeoverChrome; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    chrome: {
      scripts,
      tabs: async (matches) => tabs.filter(({ id }) => !matches[0]!.includes('youtube') || id === YOUTUBE),
      arrive: (id, everyFrame) => {
        calls.push(`${id} arrive${everyFrame ? ' everywhere' : ''}`);
        const answer = answers[id] === undefined ? true : answers[id];
        return answer === null ? new Promise(() => {}) : Promise.resolve(answer);
      },
      run: async (id, { js }) => { calls.push(`${id} ${js!.join()}`); },
      resume: async (id) => { calls.push(`${id} resume`); },
    },
  };
}
const soon = (): Promise<void> => new Promise((done) => { setTimeout(done, 5); });

test('the tabs on show come first, then the ones used last, each whole before the next, with the scripts of the manifest that match it', async () => {
  const { chrome, calls } = openTabs([{ id: 1, active: false, lastAccessed: 10 }, { id: 2, active: true, lastAccessed: 5 }, { id: YOUTUBE, active: false, lastAccessed: 20 }, { active: false }]);
  await takeOver(chrome, soon);
  const page = (id: number): string[] => [`${id} arrive`, `${id} arrive everywhere`, `${id} content.js`];
  assert.deepEqual(calls, [...page(2), '2 resume', ...page(YOUTUBE), `${YOUTUBE} youtube.js`, `${YOUTUBE} youtube-page.js`, `${YOUTUBE} resume`, ...page(1), '1 resume']);
});

test('a tab that refuses gets nothing, and one that does not answer gets it all to do when it wakes, and holds up no other', async () => {
  const { chrome, calls } = openTabs([{ id: 1, active: false, lastAccessed: 3 }, { id: 2, active: false, lastAccessed: 2 }, { id: 4, active: false, lastAccessed: 1 }], { 1: false, 2: null });
  await takeOver({ ...chrome, arrive: (id, everyFrame) => (id === 4 && everyFrame ? Promise.reject(new Error('the frame went away')) : chrome.arrive(id, everyFrame)) }, soon);
  assert.deepEqual(calls, ['1 arrive', '2 arrive', '2 arrive everywhere', '2 content.js', '2 resume', '4 arrive', '4 content.js', '4 resume']);
});

// ---- In the page ----

type World = { __mengLife?: Partial<Life>; __mengGiven?: { given: Handover; secrets: Element[] }; __mengSurfaceHost?: unknown };
const world = globalThis as unknown as World;
/** Chrome sends these two to the page as text: run from their text, one that uses a name of its file fails here. */
const asText = <T>(run: () => T): (() => T) => (0, eval)(`(${run.toString()})`) as () => T;
const [arriveInPage, resumeInPage] = [asText(arrive), asText(resume)];
class FakeElement extends EventTarget {}
class FakeSheet { replaceSync(): void {} }
let page: EventTarget & { adoptedStyleSheets: unknown[]; documentElement: EventTarget };
const ownSheet = new FakeSheet();
let highlights: Map<string, unknown>;
const NAMES = ['document', 'window', 'Element', 'CSS', 'CSSStyleSheet', 'Highlight'] as const;
const before = NAMES.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
beforeEach(() => {
  highlights = new Map<string, unknown>([['meng-mark', 1], ['page-own', 1]]);
  page = Object.assign(new EventTarget(), { adoptedStyleSheets: [ownSheet], documentElement: new EventTarget() });
  for (const [name, value] of Object.entries({ document: page, window: new EventTarget(), Element: FakeElement, CSS: { highlights }, CSSStyleSheet: FakeSheet, Highlight: Set })) Object.defineProperty(globalThis, name, { value, configurable: true });
});
afterEach(() => {
  NAMES.forEach((name, at) => { if (before[at] === undefined) delete (globalThis as Record<string, unknown>)[name]; else Object.defineProperty(globalThis, name, before[at]); });
  delete world.__mengLife;
  delete world.__mengGiven;
  delete world.__mengSurfaceHost;
});
/** The version before, which leaves `detail` when asked. */
const oldVersion = (detail: string, secrets: EventTarget[] = []): void => page.addEventListener('meng-arrive', (event) => {
  event.preventDefault();
  for (const field of secrets) {
    const told = new Event('meng-secret');
    Object.defineProperty(told, 'target', { value: field });
    page.dispatchEvent(told);
  }
  page.dispatchEvent(new CustomEvent('meng-left', { detail }));
});

test('the version before hands over what was open and the fields it knew', () => {
  const field = new FakeElement();
  oldVersion(JSON.stringify({ card: 'one', again: false, offer: true, captions: [['video', 'https://www.youtube.com/api/timedtext?v=video']] }), [field]);
  assert.equal(arriveInPage(), true);
  assert.deepEqual(world.__mengGiven, { given: { card: 'one', video: false, again: false, offer: true, captions: [['video', 'https://www.youtube.com/api/timedtext?v=video']] }, secrets: [field] as unknown as Element[] });
});

test('a page that writes the handover itself gets nothing of another shape through', () => {
  oldVersion(JSON.stringify({ card: { toString: 1 }, video: 'yes', again: 'yes', offer: 'yes', act: 'lookup', captions: [['a', 'b'], ['a'], 'x', [1, 2]], more: 1 }));
  assert.equal(arriveInPage(), true);
  assert.deepEqual(world.__mengGiven?.given, { video: false, offer: false, captions: [['a', 'b']] });
  delete world.__mengGiven;
  highlights.delete('meng-mark');
  page.addEventListener('meng-arrive', () => page.dispatchEvent(new CustomEvent('meng-left', { detail: 'null' })));
  assert.equal(arriveInPage(), true, 'a string that is no handover');
});

test('a version too old to leave keeps its page: the new scripts find their place taken', () => {
  assert.equal(arriveInPage(), false);
  assert.equal(world.__mengLife?.page, true);
  assert.equal(world.__mengLife?.video, true);
});

test('a page with no Meng is entered, once, and one where this version runs already is not', () => {
  highlights.delete('meng-mark');
  assert.equal(arriveInPage(), true);
  assert.equal(arriveInPage(), true, 'the top frame is asked twice');
  world.__mengLife = { page: true };
  assert.equal(arriveInPage(), false);
});

test('the new version goes on with what was open, and leaves the card on a subtitle to `youtube.js`', async () => {
  const went = async (given: Handover): Promise<string[]> => {
    const did: string[] = [];
    world.__mengGiven = { given, secrets: [] };
    // A frame starts only once the background told it its page.
    setTimeout(() => {
      world.__mengSurfaceHost = { begin: async () => ({ openPlace: (id: string) => did.push(`card ${id}`) > 0, offer: () => did.push('offer'), lookUpNow: () => did.push('lookup') }) };
    }, 10);
    resumeInPage();
    await new Promise((done) => { setTimeout(done, 80); });
    delete world.__mengSurfaceHost;
    return did;
  };
  assert.deepEqual(await went({ card: 'one' }), ['card one']);
  assert.equal(world.__mengGiven?.given.card, undefined, 'opened once');
  assert.deepEqual(await went({ offer: true }), ['offer']);
  assert.deepEqual(await went({ act: 'lookup', offer: true } as Handover), ['offer'], 'no handover looks anything up');
  assert.deepEqual(await went({ card: 'one', video: true }), []);
  assert.deepEqual(await went({}), []);
});

test('one run ends whole: every listener on the window and the document, whatever its options', () => {
  world.__mengGiven = { given: { card: 'one' }, secrets: [] };
  assert.equal(life().given.card, 'one');
  const heard: string[] = [];
  endListeners();
  window.addEventListener('keyup', () => heard.push('window'), true);
  page.addEventListener('keyup', () => heard.push('document'), { capture: true });
  page.documentElement.addEventListener('keyup', () => heard.push('root'));
  onEnd(() => heard.push('end'));
  const press = (): void => { for (const target of [window, page, page.documentElement]) target.dispatchEvent(new Event('keyup')); };
  press();
  assert.deepEqual(heard.splice(0), ['window', 'document', 'root']);
  assert.equal(ended(), false);
  life().over.abort();
  press();
  assert.deepEqual(heard, ['end']);
  assert.equal(ended(), true);
});

test('a run takes its underlines and its style sheet with it, so a page that made it leave early is entered', () => {
  const marker = createMarker({ all: function* () { return []; }, regionOf: () => 0, reveal: () => {} });
  marker.setStyle(PAGE_STYLE);
  marker.draw({ marks: [], ignoredBy: [] } as unknown as PageMarks, () => {});
  assert.equal(highlights.has('meng-focus'), true);
  assert.equal(page.adoptedStyleSheets.length, 2);
  life().over.abort();
  marker.draw({ marks: [], ignoredBy: [] } as unknown as PageMarks, () => {});
  assert.deepEqual([...highlights.keys()], ['page-own']);
  assert.deepEqual(page.adoptedStyleSheets, [ownSheet]);
  // The new version has a world of its own.
  delete world.__mengLife;
  assert.equal(arriveInPage(), true);
});
