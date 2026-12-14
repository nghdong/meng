import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textOfContent } from '../src/pages/pdf/text.ts';

test('page text read ahead matches what indexText reads from the text layer: runs joined, one line break per line end', () => {
  const items = [
    { type: 'beginMarkedContent' },
    { str: 'The tidal', hasEOL: false },
    { str: ' ', hasEOL: false },
    { str: 'harvest', hasEOL: true },
    { type: 'endMarkedContent' },
    { str: '', hasEOL: true },
    { str: 'came early.', hasEOL: true },
  ];
  assert.equal(textOfContent(items), 'The tidal harvest\ncame early.\n', 'an empty run at a line end adds no second break');
});

test('a page with no text, or one that starts with a line end, gives no leading break', () => {
  assert.equal(textOfContent([]), '');
  assert.equal(textOfContent([{ str: '', hasEOL: true }, { str: 'Word', hasEOL: false }]), 'Word');
});
