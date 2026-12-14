import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_VIEW, viewKey, viewOf } from '../src/pages/pdf/view.ts';

test('a stored split view reads back, keyed by the fingerprint', () => {
  assert.deepEqual(viewOf({ split: true, ratio: 0.6, pages: [12, 80] }), { split: true, ratio: 0.6, pages: [12, 80] });
  assert.equal(viewKey('f00d'), 'pdfView:f00d');
});

test('what cannot be read falls back, and neither pane can be squeezed away', () => {
  assert.deepEqual(viewOf(undefined), DEFAULT_VIEW);
  assert.deepEqual(viewOf({ split: 'yes', ratio: 0.99, pages: [0, 'x'] }), { split: false, ratio: 0.8, pages: [1, 1] });
  assert.equal(viewOf({ ratio: 0.01 }).ratio, 0.2);
});
