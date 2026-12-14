import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../src/styles/globals.css', import.meta.url), 'utf8');

test('body carries the font and its size itself, since Chrome gives extension pages body { system-ui; 75% }', () => {
  const body = /\nhtml body \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(body, /font-family: var\(--font-sans\);/);
  assert.match(body, /font-size: 14px;/);
});

test('Meng 2 is light only and uses only its three soft shadows', () => {
  assert.doesNotMatch(css, /\n\.dark \{/);
  assert.deepEqual([...css.matchAll(/--shadow-([a-z-]+):/g)].map(([, name]) => name), ['float', 'dialog', 'bubble']);
  assert.match(css, /h1, h2, h3 \{\n    font-family: var\(--font-heading\);\n    font-weight: 800;/);
});
