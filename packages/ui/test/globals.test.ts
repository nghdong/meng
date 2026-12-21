import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MENG_COLORS, MENG_NIGHT, NIGHT_GREYS, NIGHT_STYLE, PAGE_STYLE } from '../src/themes.ts';

const css = readFileSync(new URL('../src/styles/globals.css', import.meta.url), 'utf8');

const NIGHT_AT = css.indexOf('@media (prefers-color-scheme: dark)');
/** The declarations of the first rule with `selector` at or after `from`. */
const blockAt = (from: number, selector: string): string => {
  const start = css.indexOf(`${selector} {`, from);
  assert.notEqual(start, -1, `${selector} is in globals.css`);
  return css.slice(start, css.indexOf('}', start));
};
const valuesOf = (block: string): Map<string, string> => new Map([...block.matchAll(/--([a-z-]+): ([^;]+);/g)].map(([, name = '', value = '']) => [name, value]));
const day = valuesOf(blockAt(0, '\n:root'));
const night = valuesOf(blockAt(NIGHT_AT, ':root[data-meng-scheme="auto"]'));
const kebab = (name: string): string => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

const linear = (channel: number): number => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
const luminance = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
};
const contrast = (a: string, b: string): number => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};

test('body carries the font and its size itself, since Chrome gives extension pages body { system-ui; 75% }', () => {
  const body = /\nhtml body \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(body, /font-family: var\(--font-sans\);/);
  assert.match(body, /font-size: 14px;/);
});

test('Meng 2 uses only its resting shadow and its three floating ones, and night is a second set of values, never a `.dark` class', () => {
  assert.doesNotMatch(css, /\n\.dark \{/);
  assert.deepEqual([...css.matchAll(/--shadow-([a-z-]+):/g)].map(([, name]) => name), ['xs', 'float', 'dialog', 'bubble']);
});

test('the product has three weights: 400, medium at 550 and semibold at 650, which headings take', () => {
  assert.match(css, /--font-weight-medium: 550;/);
  assert.match(css, /--font-weight-semibold: 650;/);
  assert.match(css, /h1, h2, h3 \{\n    font-family: var\(--font-heading\);\n    font-weight: 650;/);
});

test('the stylesheet and themes.ts hold the same colours by day and by night', () => {
  for (const [name, value] of Object.entries(MENG_COLORS)) {
    if (name === 'onRed') assert.equal(day.get('primary-foreground'), value);
    else assert.equal(day.get(kebab(name)), value, `--${kebab(name)} by day`);
  }
  for (const [name, value] of Object.entries(MENG_NIGHT)) {
    if (name === 'onRed') continue;
    assert.equal(night.get(kebab(name)) ?? day.get(kebab(name)), value, `--${kebab(name)} by night`);
  }
});

test('night comes only to a page that asks for it, and only when Chrome is dark', () => {
  assert.match(css, /\n:root \{\n {2}color-scheme: light;/);
  assert.ok(day.size > 40 && night.size > 25, 'both sets were read');
  assert.match(css.slice(NIGHT_AT, NIGHT_AT + 120), /@media \(prefers-color-scheme: dark\) \{\n {2}:root\[data-meng-scheme="auto"\] \{\n {4}color-scheme: dark;/);
  assert.equal([...css.matchAll(/prefers-color-scheme: dark/g)].length, 2, 'one block of night values and the rule that hides the night logo by day');
  for (const fill of ['red', 'red-deep', 'yellow', 'amber', 'on-yellow', 'primary-active', 'knob']) assert.equal(night.has(fill), false, `--${fill} is the same by day and by night`);
});

/** [text, background, least ratio]. Text is 4.5, the main text 7, and a line or a shape that has to be seen 3 (WCAG 1.4.3, 1.4.6, 1.4.11). */
const PAIRS: ReadonlyArray<readonly [keyof typeof MENG_COLORS, keyof typeof MENG_COLORS, number]> = [
  ['ink', 'paper', 7], ['ink', 'surface', 7], ['ink', 'well', 7], ['ink', 'sunk', 7], ['ink', 'sunkHover', 7], ['ink', 'cream', 7], ['ink', 'note', 7], ['ink', 'redSoft', 7],
  ['inkSoft', 'paper', 4.5], ['inkSoft', 'surface', 4.5], ['inkSoft', 'well', 4.5], ['inkSoft', 'sunk', 4.5], ['inkSoft', 'cream', 4.5],
  ['inkMuted', 'paper', 4.5], ['inkMuted', 'surface', 4.5], ['inkMuted', 'well', 4.5],
  ['onRed', 'redDeep', 4.5], ['redInk', 'paper', 4.5], ['redInk', 'surface', 4.5], ['redPress', 'surface', 4.5], ['redPress', 'paper', 4.5], ['redPress', 'redSoft', 4.5], ['redPress', 'redSoftHover', 4.5],
  ['onYellow', 'yellow', 7], ['yellow', 'onYellow', 7], ['jade', 'jadeSoft', 4.5], ['jade', 'surface', 4.5], ['bronze', 'surface', 4.5], ['bronze', 'cream', 4.5], ['onNight', 'night', 7],
  ['fieldLine', 'surface', 3], ['fieldLine', 'paper', 3], ['redDeep', 'paper', 3], ['redDeep', 'surface', 3], ['red', 'paper', 3], ['red', 'surface', 3],
];

test('every pair of text and background the pages use reads well, by day and by night', () => {
  for (const [name, palette] of [['day', MENG_COLORS], ['night', MENG_NIGHT]] as const) {
    for (const [text, background, least] of PAIRS) {
      const ratio = contrast(palette[text], palette[background]);
      assert.ok(ratio >= least, `${text} on ${background} by ${name}: ${ratio.toFixed(2)}, wants ${least}`);
    }
    assert.ok(contrast('#ffffff', day.get('primary-active') ?? '') >= 4.5, 'white on the red button under the pointer');
  }
  const raised = night.get('raised') ?? '';
  assert.ok(contrast(MENG_NIGHT.ink, raised) >= 7, 'the picked side of a two-way choice by night');
  assert.ok(luminance(raised) > luminance(MENG_NIGHT.sunk), 'by night what is raised is lighter than its track');
});

test('by night the layers still read as layers, and keep a trace of warmth', () => {
  assert.ok(contrast(MENG_NIGHT.surface, MENG_NIGHT.paper) >= 1.05);
  assert.ok(contrast(MENG_NIGHT.sunk, MENG_NIGHT.surface) >= 1.15);
  for (const name of ['paper', 'surface', 'sunk', 'hair', 'ink'] as const) {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(MENG_NIGHT[name].slice(at, at + 2), 16)) as [number, number, number];
    assert.ok(r > g && g > b, `${name} keeps a trace of warmth for Meng's brown ink, not Chrome's blue grey`);
  }
});

test('the card on a dark page reads as well as the card on a light one', () => {
  const pairs: ReadonlyArray<readonly [string, string, number]> = [
    [NIGHT_STYLE.foreground, NIGHT_STYLE.background, 7], [NIGHT_STYLE.mutedForeground, NIGHT_STYLE.background, 4.5], [NIGHT_STYLE.faintForeground, NIGHT_STYLE.background, 4.5],
    [NIGHT_STYLE.foreground, NIGHT_STYLE.muted, 7], [NIGHT_STYLE.link, NIGHT_STYLE.background, 4.5], [NIGHT_STYLE.error, NIGHT_STYLE.errorBackground, 4.5],
    [NIGHT_STYLE.foreground, NIGHT_STYLE.errorBackground, 7], [NIGHT_STYLE.foreground, NIGHT_STYLE.limitBackground, 7], [NIGHT_STYLE.success, NIGHT_STYLE.successBackground, 4.5],
    [NIGHT_STYLE.primaryForeground, NIGHT_STYLE.primary, 4.5], [NIGHT_STYLE.primaryForeground, NIGHT_STYLE.primaryHover, 4.5], ['#ffffff', NIGHT_STYLE.tooltipBackground, 7],
    [NIGHT_STYLE.accent, NIGHT_STYLE.background, 3], [PAGE_STYLE.foreground, PAGE_STYLE.background, 7], [PAGE_STYLE.link, PAGE_STYLE.background, 4.5],
  ];
  for (const [text, background, least] of pairs) assert.ok(contrast(text, background) >= least, `${text} on ${background}: ${contrast(text, background).toFixed(2)}, wants ${least}`);
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(NIGHT_GREYS.card.slice(at, at + 2), 16)) as [number, number, number];
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 6, 'neutral, not Meng\'s brown: the page behind is not Meng\'s');
  assert.equal(NIGHT_STYLE.primary, PAGE_STYLE.primary, 'the red M and the red button stay');
  assert.deepEqual(NIGHT_STYLE.markHot, PAGE_STYLE.markHot, 'and so does the wavy red mark');
});
