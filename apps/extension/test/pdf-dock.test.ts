import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOCK, scrollRun, scrollStep } from '../src/pages/pdf/dock.ts';
import type { Chapter } from '../src/pages/pdf/outline.ts';
import { chapterAt } from '../src/pages/pdf/outline.ts';

test('the dock hides after more than 100px down in one run, and shows after more than 40px up', () => {
  const run = scrollRun(0);
  assert.equal(scrollStep(run, 60), null);
  assert.equal(scrollStep(run, DOCK.hideAfter), null);
  assert.equal(scrollStep(run, DOCK.hideAfter + 1), 'hide');
  assert.equal(scrollStep(run, 81), null);
  assert.equal(scrollStep(run, 60), 'show');
});

test('a change of direction starts a new run, so small back-and-forth scrolls do nothing', () => {
  const run = scrollRun(500);
  for (let i = 0; i < 10; i += 1) {
    assert.equal(scrollStep(run, 590), null);
    assert.equal(scrollStep(run, 500), 'show');
  }
  const jitter = scrollRun(500);
  for (let i = 0; i < 10; i += 1) {
    assert.equal(scrollStep(jitter, 590), null);
    assert.equal(scrollStep(jitter, 560), null);
  }
});

const chapter = (title: string, page: number | null, depth = 0): Chapter => ({ title, page, depth, dest: null, url: null });

test('the chapter of a page is the last outline entry that starts on or before it', () => {
  const list = [chapter('Preface', 7), chapter('Chapter 1', 12), chapter('Chapter 2', 40), chapter('Mending', 43, 1), chapter('Broken', null), chapter('Notes', 281)];
  assert.equal(chapterAt(list, 3), null);
  assert.equal(chapterAt(list, 12)?.title, 'Chapter 1');
  assert.equal(chapterAt(list, 42)?.title, 'Chapter 2');
  assert.equal(chapterAt(list, 50)?.title, 'Mending');
  assert.equal(chapterAt(list, 300)?.title, 'Notes');
  assert.equal(chapterAt([chapter('Part I', 5), chapter('Chapter 1', 5, 1)], 6)?.title, 'Chapter 1');
});
