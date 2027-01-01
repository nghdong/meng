import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import type { MarkView, PageMarks } from '@meng/client';
import type { LemmaKey, LookupId, PageRef, WordKey } from '@meng/domain';
import { pageKeyOf } from '@meng/domain';
import type { Link, View } from '../src/content/channel.ts';
import { openChannel } from '../src/content/channel.ts';
import { createPacer, LIMIT_MS, QUIET_MS } from '../src/content/redraw.ts';
import { bringsText } from '../src/content/surface.ts';
import type { PageState } from '../src/protocol.ts';
import { DEFAULT_EXTENSION_PREFS } from '../src/storage.ts';

const LOOKUP = '01900000-0000-7000-8000-000000000001' as LookupId;
const post = (id: number): PageRef => ({ kind: 'web', url: `https://social.example/post/${id}`, title: 'Post' });
const MARK = { lookupId: LOOKUP } as MarkView;

async function opened(options: { marks?: MarkView[]; ignored?: boolean; top?: boolean; unsure?: LemmaKey[] } = {}) {
  const world = {
    page: post(1), reads: 0, notices: 0, draws: [] as PageMarks[], shown: [] as PageState['places'], fails: false,
    unsure: options.unsure ?? [] as LemmaKey[], asked: [] as LemmaKey[][],
  };
  const link: Link = {
    marks: async (page) => {
      world.reads++;
      if (world.fails) throw new Error('the background is gone');
      return { pageKey: pageKeyOf(page), ignoredBy: options.ignored === true ? ['page'] as never : [], marks: options.marks ?? [MARK] };
    },
    forms: async (lemmas) => {
      world.asked.push([...lemmas]);
      return lemmas.map((lemma) => ({ lemma, forms: [`${lemma}s` as WordKey, lemma as string as WordKey] }));
    },
    prefs: async () => DEFAULT_EXTENSION_PREFS,
    listen: () => {},
    notify: () => { world.notices++; },
  };
  const view: View = {
    altM: () => {},
    page: () => world.page,
    draw: (marks, _prefs, done) => {
      world.draws.push(marks);
      done();
    },
    settled: (run) => run(),
    unsure: () => world.unsure,
    state: () => ({ page: world.page, places: world.shown, focused: null }),
    focus: () => {},
    unfocus: () => {},
    lastLookup: () => null,
  };
  const channel = await openChannel(link, view, { top: options.top ?? true, tabId: null, pageKey: pageKeyOf });
  return { world, view, channel };
}

test('a redraw paints the marks it already holds, without reading pageMarks again', async () => {
  const { world, channel } = await opened();
  assert.deepEqual([world.reads, world.draws.length], [1, 1]);
  channel.redraw();
  assert.deepEqual([world.reads, world.draws.length], [1, 2]);
  assert.deepEqual(world.draws[1], world.draws[0]);
});

test('marks read without forms: the forms of the quotes not found as saved are asked for once, and the marks drawn again with them', async () => {
  const run = 'run' as LemmaKey;
  const word = (id: number, lemma: LemmaKey | null, forms: WordKey[] = []): MarkView => ({ ...MARK, lookupId: `0190000${id}-0000-7000-8000-000000000001` as LookupId, mode: 'word', lemma, forms });
  const { world, channel } = await opened({ marks: [word(1, run), word(2, 'walk' as LemmaKey)], unsure: [run] });
  await new Promise((done) => { setTimeout(done, 0); });
  assert.deepEqual(world.asked, [[run]], 'only the lemma whose quote was not found');
  assert.equal(world.draws.length, 2, 'drawn again with the forms');
  assert.deepEqual(world.draws[1]!.marks.map((mark) => mark.forms), [['runs', 'run'], []]);
  channel.redraw();
  await new Promise((done) => { setTimeout(done, 0); });
  assert.deepEqual(world.asked, [[run]], 'a lemma is asked for once while the marks are held');
  await channel.refresh();
  await new Promise((done) => { setTimeout(done, 0); });
  assert.deepEqual(world.asked, [[run], [run]], 'marks read again come without forms, and are asked for again');

  const found = await opened({ marks: [word(1, run)] });
  await new Promise((done) => { setTimeout(done, 0); });
  assert.deepEqual([found.world.asked, found.world.draws.length], [[], 1], 'every quote found as saved: nothing is asked');
});

test('a redraw tells the side panel only when the places on the page changed, and only from the top frame', async () => {
  for (const top of [true, false]) {
    const { world, view, channel } = await opened({ top });
    const before = world.notices;
    channel.redraw();
    assert.equal(world.notices, before, 'nothing moved');
    view.draw = (marks, _prefs, done) => {
      world.draws.push(marks);
      world.shown = [{ lookupId: LOOKUP }];
      done();
    };
    channel.redraw();
    assert.equal(world.notices, before + (top ? 1 : 0), 'the late text matched; the panel never asks an iframe');
    channel.redraw();
    assert.equal(world.notices, before + (top ? 1 : 0));
  }
});

test('a page without marks, or under an ignore rule, has nothing to redraw', async () => {
  for (const options of [{ marks: [] }, { ignored: true }]) {
    const { world, channel } = await opened(options);
    assert.equal(channel.hasMarks(), false);
    channel.redraw();
    assert.equal(world.draws.length, 1);
  }
  assert.equal((await opened()).channel.hasMarks(), true);
});

test('a page that changed its URL is not painted with the marks of the page before it, and the next refresh covers it', async () => {
  const { world, channel } = await opened();
  world.page = post(2);
  channel.redraw();
  assert.deepEqual([world.reads, world.draws.length], [1, 1], 'neither painted nor read: the refresh that follows the URL does both');
  world.fails = true;
  await assert.rejects(channel.refresh());
  channel.redraw();
  assert.deepEqual([world.reads, world.draws.length], [2, 1], 'a refresh that failed leaves the old marks, still not for this page');
  world.fails = false;
  await channel.refresh();
  channel.redraw();
  assert.deepEqual([world.reads, world.draws.length], [3, 3]);
});

const paced = (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const at = { runs: 0, hidden: false };
  return { at, pacer: createPacer(() => { at.runs++; }, () => at.hidden), pass: (ms: number) => t.mock.timers.tick(ms) };
};

test('a burst of changes is one redraw, after the page has been quiet', (t) => {
  const { at, pacer, pass } = paced(t);
  for (let i = 0; i < 4; i++) {
    pacer.changed();
    pass(QUIET_MS - 100);
  }
  assert.equal(at.runs, 0);
  pass(100);
  assert.equal(at.runs, 1);
  pass(60_000);
  assert.equal(at.runs, 1, 'nothing runs while the page does not change');
});

test('a page that never stops changing is redrawn once per LIMIT_MS', (t) => {
  const { at, pacer, pass } = paced(t);
  for (let ms = 0; ms < LIMIT_MS * 10; ms += 100) {
    pacer.changed();
    pass(100);
  }
  assert.equal(at.runs, 10);
});

test('a hidden tab is not redrawn; it catches up once when shown', (t) => {
  const { at, pacer, pass } = paced(t);
  pacer.changed();
  at.hidden = true;
  pass(60_000);
  pacer.changed();
  pass(60_000);
  assert.equal(at.runs, 0);
  at.hidden = false;
  pacer.shown();
  pass(QUIET_MS);
  assert.equal(at.runs, 1);
  pacer.shown();
  pass(60_000);
  assert.equal(at.runs, 1, 'nothing changed since');
});

test('only a change that touches letters of the page counts', () => {
  const element = (tagName: string, textContent: string) => ({ nodeType: 1, tagName, textContent }) as unknown as Node;
  const text = (textContent: string, parent = 'P') => ({ nodeType: 3, textContent, parentElement: { tagName: parent } }) as unknown as Node;
  const list = (added: Node[], removed: Node[] = []) => ({ type: 'childList', target: element('P', ''), addedNodes: added, removedNodes: removed }) as unknown as MutationRecord;
  const written = (target: Node) => ({ type: 'characterData', target, addedNodes: [], removedNodes: [] }) as unknown as MutationRecord;
  const comment = { nodeType: 8, textContent: 'a comment' } as unknown as Node;
  const gone = { nodeType: 3, textContent: 'a word', parentElement: null } as unknown as Node;
  for (const record of [list([element('ARTICLE', 'a post')]), list([text('a word')]), list([], [element('ARTICLE', 'a post')]), list([], [gone]), written(text('a word'))]) {
    assert.equal(bringsText(record), true);
  }
  assert.equal(bringsText(list([element('MENG-ROOT', ''), text(' \n')])), false, '<meng-root> has a closed shadow root and no text of its own');
  assert.equal(bringsText(list([text('0:13')])), false, 'a clock');
  assert.equal(bringsText(written(text('1,204'))), false, 'a counter');
  assert.equal(bringsText(list([element('SCRIPT', 'let x')])), false, 'not text of the page');
  assert.equal(bringsText(written(text('body { color: red }', 'STYLE'))), false);
  for (const record of [list([comment]), written(comment)]) assert.equal(bringsText(record), false);
});
