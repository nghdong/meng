import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The landing deploys only apps/landing, so it holds copies of the brand icons the webapp links.
// The server answers /favicon.ico from the webapp's public folder, for pages that link no icon (privacy, sign-in).
const COPIES: [string, string][] = [
  ['apps/landing/icons/icon-16.png', 'assets/brand/icons/icon-16.png'],
  ['apps/landing/icons/icon-32.png', 'assets/brand/icons/icon-32.png'],
  ['apps/landing/icons/apple-touch-icon.png', 'assets/brand/icons/apple-touch-icon.png'],
  ['apps/landing/favicon.ico', 'assets/brand/icons/favicon.ico'],
  ['apps/web/public/favicon.ico', 'assets/brand/icons/favicon.ico'],
];

// The tab icons are the Meng 2 app icon the extension ships, not a second drawing of the bird.
const SAME_AS_APP_ICON: [string, string][] = [
  ['assets/brand/icons/icon-16.png', 'assets/brand/app-icon/icon-16.png'],
  ['assets/brand/icons/icon-32.png', 'assets/brand/app-icon/icon-32.png'],
  ['assets/brand/icons/icon-48.png', 'assets/brand/app-icon/icon-48.png'],
  ['assets/brand/icons/icon.svg', 'packages/ui/src/assets/logos/app-icon.svg'],
  ['assets/brand/icons/icon-small.svg', 'packages/ui/src/assets/logos/app-icon-small.svg'],
];

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url));

test('the landing and server favicons are the brand icons the webapp links', () => {
  for (const [copy, source] of COPIES) assert.ok(read(copy).equals(read(source)), `${copy} differs from ${source}`);
});

test('the brand icons are drawn from the Meng 2 app icon', () => {
  for (const [copy, source] of SAME_AS_APP_ICON) assert.ok(read(copy).equals(read(source)), `${copy} differs from ${source}`);
});

test('the landing tab icon is the small-size crop, not the whole-bird svg', () => {
  const html = read('apps/landing/index.html').toString();
  const icons = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
  // The query makes browsers that cached the old bird under the same path fetch the new icon.
  assert.deepEqual(icons, ['icons/icon-16.png?v=2', 'icons/icon-32.png?v=2', 'icons/apple-touch-icon.png?v=2']);
});
