import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickedOf, pickedViewerUrl, viewerFileOf, viewerUrl } from '../src/pages/reader-link.ts';

test('the reader gets back the exact address of the file the side panel opened it on', () => {
  const file = 'https://arxiv.org/pdf/2401.00001?download=1&lang=vi#page=3';
  const url = viewerUrl(file);
  assert.ok(url.startsWith('viewer.html?'));
  assert.equal(viewerFileOf(new URL(url, 'chrome-extension://meng/').search), file);
});

test('a reader opened empty has no file', () => {
  assert.equal(viewerFileOf(''), null);
  assert.equal(viewerFileOf('?other=1'), null);
});

test('the reader address carries either a tab\'s file or the id of a file the side panel picked, never both', () => {
  const picked = new URL(pickedViewerUrl('abc-123'), 'chrome-extension://x/');
  assert.equal(pickedOf(picked.search), 'abc-123');
  assert.equal(viewerFileOf(picked.search), null);
  const file = new URL(viewerUrl('file:///Users/a/b c.pdf'), 'chrome-extension://x/');
  assert.equal(viewerFileOf(file.search), 'file:///Users/a/b c.pdf');
  assert.equal(pickedOf(file.search), null);
});
