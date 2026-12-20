import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const PAGES = '../src/pages/';
const KIT = '../../../packages/ui/src/components/';

/** Meng's pages in Chrome's frame, which dress as Chrome does. */
const FOLLOW = ['panel.html', 'options.html', 'quick.html', 'report.html'];
/** Meng's own house, and pages nobody sees: as by day, whatever Chrome is in. */
const STAY = ['viewer.html', 'ocr.html', 'probe.html'];

test('the side panel, the options, the quick lookup and the report follow Chrome\'s scheme; Meng PDF and the webapp do not', () => {
  for (const page of FOLLOW) {
    const html = read(PAGES + page);
    assert.match(html, /<html lang="vi" data-meng-scheme="auto">/, page);
    assert.match(html, /<meta name="color-scheme" content="light dark" \/>/, `${page} paints no white flash before its stylesheet comes`);
  }
  for (const page of [...STAY.map((name) => PAGES + name), '../../web/index.html']) {
    const html = read(page);
    assert.doesNotMatch(html, /data-meng-scheme|name="color-scheme"/, page);
  }
  assert.deepEqual(readdirSync(new URL(PAGES, import.meta.url)).filter((name) => name.endsWith('.html')).sort(), [...FOLLOW, ...STAY].sort(), 'a new page is put on one of the two lists');
});

/** The sources of the four pages, and the kit they are built from. On these a colour is a name that has a value by day and one by night. */
const SOURCES = [
  ...['panel.tsx', 'options.tsx', 'quick.tsx', 'quick-lookup.tsx', 'report.tsx', 'sign-in.tsx', 'news-view.tsx', 'panel.css', 'quick.css', 'styles.css'].map((name) => PAGES + name),
  ...readdirSync(new URL(KIT, import.meta.url)).map((name) => KIT + name),
];
/** What breaks at night, and what to write in its place. */
const TRAPS: ReadonlyArray<readonly [RegExp, string]> = [
  [/-\[#[0-9a-fA-F]{3,8}\]/, 'a colour written out in a class has one value; use a name of globals.css'],
  [/\b(?:bg|border|outline|ring|decoration)-(?:white|black)\b/, 'white and black do not turn; use surface, ink or knob'],
  [/\btext-red-deep\b|\btext-primary(?![\w-])/, 'red-deep is a fill; red as text is red-ink (a link, a mark) or red-press (an error)'],
  [/\bbg-red-press\b/, 'at night red-press is a text colour; the pressed fill is primary-active'],
];

test('the pages that follow Chrome name their colours, so each has a value by night', () => {
  for (const path of SOURCES) {
    read(path).split('\n').forEach((line, at) => {
      for (const [trap, why] of TRAPS) assert.doesNotMatch(line, trap, `${path.split('/').at(-1)}:${at + 1}: ${why}`);
      if (/\btext-white\b/.test(line)) assert.match(line, /\bbg-(?:red-deep|primary)\b/, `${path.split('/').at(-1)}:${at + 1}: white text only on the red fill`);
      if (/\bbg-yellow\b(?!\/)/.test(line)) assert.match(line, /\btext-on-yellow\b|\bbg-on-yellow\b/, `${path.split('/').at(-1)}:${at + 1}: what is written on yellow is on-yellow, at night too`);
    });
  }
});

test('nothing on those pages switches on the `dark:` classes the kit came with', () => {
  for (const path of [...FOLLOW.map((name) => PAGES + name), ...SOURCES.filter((name) => name.startsWith(PAGES))]) {
    assert.doesNotMatch(read(path), /class(?:Name)?="[^"]*\bdark\b[^:]|classList\.add\('dark'\)|\bdark:/, path);
  }
});
