import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quoteOf } from '../src/lib/quote.ts';

test('a short text is quoted whole, its spaces squashed', () => {
  assert.equal(quoteOf('resilient'), 'resilient');
  assert.equal(quoteOf('  stay close\n to the work '), 'stay close to the work');
  assert.equal(quoteOf('x'.repeat(40)), 'x'.repeat(40));
});

test('a passage is quoted by its start, never cut inside a word', () => {
  assert.equal(quoteOf('Many of the engineers I admire took an individual contributor career path'), 'Many of the engineers I admire took an…');
  assert.equal(quoteOf('Many of the engineers I admire: took all of it, every day'), 'Many of the engineers I admire: took all…', 'the word that ends at the limit stays');
  assert.equal(quoteOf('They have seen many friends vanish away, and then some more'), 'They have seen many friends vanish away…', 'no comma before the ellipsis');
  assert.ok(quoteOf('word '.repeat(600)).length <= 41);
});

test('a word longer than the limit is cut inside, with no half of an emoji left', () => {
  assert.equal(quoteOf('p'.repeat(90)), `${'p'.repeat(40)}…`);
  assert.equal(quoteOf(`${'p'.repeat(39)}🦊${'q'.repeat(20)}`), `${'p'.repeat(39)}…`);
});
