import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewerFileOf, viewerUrl } from '../src/pages/reader-link.ts';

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
