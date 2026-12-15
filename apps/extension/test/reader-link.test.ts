import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickedOf, pickedViewerUrl, viewerFileOf, viewerUrl } from '../src/pages/reader-link.ts';

test('the reader address carries either a tab\'s file or the id of a file the side panel picked, never both', () => {
  const picked = new URL(pickedViewerUrl('abc-123'), 'chrome-extension://x/');
  assert.equal(pickedOf(picked.search), 'abc-123');
  assert.equal(viewerFileOf(picked.search), null);
  const file = new URL(viewerUrl('file:///Users/a/b c.pdf'), 'chrome-extension://x/');
  assert.equal(viewerFileOf(file.search), 'file:///Users/a/b c.pdf');
  assert.equal(pickedOf(file.search), null);
});
