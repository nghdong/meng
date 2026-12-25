import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Layer, Rgb, Rgba, ToneSignals } from '../src/content/tone.ts';
import { backs, canvasUnder, DARK_BELOW, darkCanvas, flatten, groundOf, layerOf, luminance, parseColor, pictureOn, RETONE_AGAIN_MS, spread, verdict, watchTone } from '../src/content/tone.ts';

const WHITE: Rgb = [255, 255, 255];
const CHROME_DARK: Rgb = [18, 18, 18];
const NAVY: Rgb = [13, 17, 23];
const PAPER: Rgb = [250, 246, 238];

test('a computed colour is read in each form Chrome gives it', () => {
  assert.deepEqual(parseColor('rgb(13, 17, 23)'), [13, 17, 23, 1]);
  assert.deepEqual(parseColor('rgba(0, 0, 0, 0.6)'), [0, 0, 0, 0.6]);
  assert.deepEqual(parseColor('rgb(13 17 23 / 50%)'), [13, 17, 23, 0.5]);
  assert.deepEqual(parseColor('color(srgb 0.2 0.4 1 / 0.5)'), [51, 102, 255, 0.5]);
  assert.equal(parseColor('transparent'), null);
  assert.equal(parseColor('color(rec2020 0.1 0.1 0.1)'), null, 'a form worked out only by a canvas says nothing without one, it is not read as black');
});

const near = (got: readonly number[] | null, want: readonly number[], what: string): void => {
  assert.ok(got !== null, `${what}: read`);
  assert.equal(got.length, want.length, what);
  want.forEach((value, at) => assert.ok(Math.abs((got[at] ?? NaN) - value) < 1.5, `${what}: ${got.join(',')} is not ${want.join(',')}`));
};
test('the colours Tailwind 4 and shadcn write are read as Chrome paints them', () => {
  // What a 1×1 canvas in Chrome 158 paints for each.
  near(parseColor('oklch(0.145 0 0)'), [10, 10, 10, 1], 'shadcn background, dark');
  near(parseColor('oklch(0.985 0 0)'), [250, 250, 250, 1], 'shadcn background, light');
  near(parseColor('oklch(0.21 0.006 285.885)'), [24, 24, 27, 1], 'zinc 900');
  near(parseColor('oklch(0.627 0.258 29.23)'), [255, 0, 0, 1], 'red, clipped to sRGB');
  near(parseColor('oklch(0.145 0 0 / 0.5)'), [10, 10, 10, 0.5], 'with an alpha');
  near(parseColor('oklch(none 0 0)'), [0, 0, 0, 1], 'none counts as zero');
  near(parseColor('oklab(0.2 -0.01 0.02)'), [21, 23, 12, 1], 'oklab');
  near(parseColor('lab(8 0 -2)'), [23, 24, 26, 1], 'lab');
  near(parseColor('lch(54.29 106.84 40.85)'), [255, 0, 0, 1], 'lch red');
  near(parseColor('lab(100 0 0)'), [255, 255, 255, 1], 'lab white');
  near(parseColor('color(display-p3 0.05 0.07 0.09)'), [11, 18, 23, 1], 'display-p3');
  near(parseColor('color(display-p3 1 1 1 / 40%)'), [255, 255, 255, 0.4], 'display-p3 white, an alpha in %');
  near(parseColor('color(srgb-linear 0.2140 0.2140 0.2140)'), [127, 127, 127, 1], 'srgb-linear');
  near(parseColor('color(xyz-d65 0.9505 1 1.089)'), [255, 255, 255, 1], 'xyz white');
  near(parseColor('oklch(0.4 0.2 300)'), [92, 17, 160, 1], 'violet');
  near(parseColor('lab(40 60 -50)'), [153, 38, 178, 1], 'purple in lab');
  near(parseColor('color(display-p3 0.9 0.2 0.1)'), [250, 5, 0, 1], 'a red outside sRGB');
  near(parseColor('oklch(1.2e-05 0 0)'), [0, 0, 0, 1], 'a number written with an exponent');
  assert.ok(luminance(parseColor('oklch(0.145 0 0)') ?? [255, 255, 255, 1]) < DARK_BELOW, 'a shadcn dark page is dark');
  assert.ok(luminance(parseColor('oklch(0.97 0 0)') ?? [0, 0, 0, 1]) > DARK_BELOW);
  assert.deepEqual(layerOf('oklch(0 0 0 / 0)', 'none'), null, 'transparent in oklch paints nothing');
  near(layerOf('rgba(0, 0, 0, 0)', 'linear-gradient(oklch(0.145 0 0), lab(8 0 -2))') as readonly number[], [16.5, 17, 18, 1], 'a gradient written in oklch and lab');
});

test('dark means white text reads better than black text on it', () => {
  assert.ok(luminance(NAVY) < DARK_BELOW);
  assert.ok(luminance([71, 85, 105]) < DARK_BELOW, 'slate');
  assert.ok(luminance([128, 128, 128]) > DARK_BELOW, 'mid grey still takes black text');
  assert.ok(luminance([244, 236, 216]) > DARK_BELOW, 'sepia');
});

test('what one element paints: a colour, nothing, or something Meng cannot read', () => {
  assert.deepEqual(layerOf('rgb(13, 17, 23)', 'none'), [13, 17, 23, 1]);
  assert.equal(layerOf('rgba(0, 0, 0, 0)', 'none'), null, 'a transparent element paints nothing');
  assert.equal(layerOf('rgb(255, 255, 255)', 'url("photo.jpg")'), 'blind', 'a picture as a background hides the colour under it');
  assert.equal(layerOf('rgba(0, 0, 0, 0)', 'linear-gradient(rgba(0, 0, 0, 0.5), rgba(0, 0, 0, 0.5)), url("photo.jpg")'), 'blind');
  assert.deepEqual(layerOf('rgba(0, 0, 0, 0)', 'linear-gradient(rgb(10, 20, 60), rgb(0, 0, 0))'), [5, 10, 30, 1], 'a gradient is the mean of its colours');
  assert.equal(layerOf('rgba(0, 0, 0, 0)', 'conic-gradient(red, blue)'), 'blind', 'colours by name are not read');
});

test('the colour at a point is its layers laid over each other on the canvas', () => {
  assert.deepEqual(flatten([null, [13, 17, 23, 1], [255, 255, 255, 1]], WHITE), NAVY, 'the top opaque layer is what shows');
  assert.deepEqual(flatten([], WHITE), WHITE, 'a page that paints nothing shows the canvas');
  assert.deepEqual(flatten([], CHROME_DARK), CHROME_DARK);
  assert.deepEqual(flatten([[0, 0, 0, 0.5]], WHITE), [127.5, 127.5, 127.5], 'a veil over the canvas');
  assert.equal(flatten(['blind'], WHITE), null, 'a picture says nothing');
  assert.equal(flatten([[0, 0, 0, 0.3], 'blind'], WHITE), null, 'nor does a thin veil over one');
  assert.deepEqual(flatten([[0, 0, 0, 0.7], 'blind'], WHITE), [0, 0, 0], 'a sheet that covers most of a picture speaks for it');
  assert.equal(flatten([], null), null, 'a frame that paints nothing shows the page around it, which it cannot read');
  assert.deepEqual(flatten([[255, 255, 255, 1]], null), [255, 255, 255]);
});

test('a picture Meng read speaks for the points on it, through what the page lays over it', () => {
  const holds = (...held: string[]) => ({ contains: (source: string) => held.includes(source) });
  const read = [{ source: 'figure', tone: 'light' }, { source: 'photo', tone: 'dark' }] as const;
  assert.deepEqual(pictureOn(holds('figure'), read), [255, 255, 255, 1]);
  assert.deepEqual(pictureOn(holds('photo', 'caption'), read), [18, 18, 18, 1], 'the link around a picture that takes no pointer');
  assert.equal(pictureOn(holds('button'), read), null, 'what lies over the picture is not the picture');
  assert.equal(pictureOn(holds('figure'), []), null, 'a picture not read stays blind');
  const light = pictureOn(holds('figure'), read);
  assert.deepEqual(verdict([flatten([null, light], CHROME_DARK)], [255, 255, 255, 1], CHROME_DARK, NAVY), { tone: 'light', by: 'behind' }, 'a white picture on a dark page with light text');
  assert.deepEqual(verdict([flatten([[0, 0, 0, 0.8], light], WHITE)], null, WHITE), { tone: 'dark', by: 'behind' }, 'the dark backdrop of a lightbox over it');
});

test('the points vote, then the text beside the box, then the scheme the page declares', () => {
  const read = (points: ReadonlyArray<Rgb | null>, text: readonly [number, number, number, number] | null, canvas: Rgb) => verdict(points, text, canvas);
  assert.deepEqual(read([NAVY, NAVY, NAVY, NAVY, NAVY], null, WHITE), { tone: 'dark', by: 'behind' });
  assert.deepEqual(read([PAPER, PAPER, PAPER, PAPER, PAPER], [230, 237, 243, 1], WHITE), { tone: 'light', by: 'behind' }, 'the page behind outvotes the colour of the text');
  assert.deepEqual(read([PAPER, PAPER, PAPER, NAVY, NAVY], null, WHITE), { tone: 'light', by: 'behind' }, 'a light page with a dark block of code under two corners');
  assert.deepEqual(read([NAVY, NAVY, NAVY, PAPER, null], null, WHITE), { tone: 'dark', by: 'behind' });
  assert.deepEqual(read([null, null, null, null, null], [255, 255, 255, 1], WHITE), { tone: 'dark', by: 'text' }, 'white text on a photo stands on something dark');
  assert.deepEqual(read([null, null, null, null, null], [31, 35, 40, 1], CHROME_DARK), { tone: 'light', by: 'text' });
  assert.deepEqual(read([NAVY, PAPER, null, null, null], [255, 255, 255, 1], WHITE), { tone: 'dark', by: 'text' }, 'a tie goes to the text');
  assert.deepEqual(read([null, null, null, null, null], [128, 128, 128, 1], CHROME_DARK), { tone: 'dark', by: 'scheme' }, 'grey text says nothing');
  assert.deepEqual(read([null, null, null, null, null], [255, 255, 255, 0], CHROME_DARK), { tone: 'dark', by: 'scheme' }, 'nor does text that is not shown');
  assert.deepEqual(read([null, null, null, null, null], null, WHITE), { tone: 'light', by: 'default' }, 'with nothing to go by, the card is as it always was');
});

test('a page that declares a dark scheme and paints nothing gets Chrome\'s dark canvas', () => {
  assert.equal(darkCanvas('dark', false), true, 'only dark: dark whatever Chrome is in');
  assert.equal(darkCanvas('light dark', true), true);
  assert.equal(darkCanvas('light dark', false), false);
  assert.equal(darkCanvas('dark light', true), true, 'the order of the two words does not matter');
  assert.equal(darkCanvas('light', true), false);
  assert.equal(darkCanvas('normal', true), false);
  assert.equal(darkCanvas('', true), false, 'a page that declares nothing is light, even in a dark Chrome');
  assert.equal(darkCanvas('only dark', false), true);
});

test('the background of the body is the background of the whole page', () => {
  const night = layerOf('rgb(13, 17, 23)', 'none');
  assert.deepEqual(spread(null, night), night, 'below a short body only the root is there, and it shows what the body paints');
  assert.deepEqual(flatten([spread(null, night)], WHITE), NAVY);
  assert.deepEqual(spread(layerOf('rgb(250, 246, 238)', 'none'), night), [250, 246, 238, 1], 'a root with a background of its own keeps it');
  assert.equal(spread(null, layerOf('rgb(0, 0, 0)', 'url("stars.jpg")')), 'blind', 'a picture spread over the page cannot be read either');
  assert.equal(spread(null, null), null, 'neither paints: the canvas shows');
});

test('Chrome\'s white canvas gives way only to light text that nothing it sits in explains', () => {
  const bare = (): boolean => false;
  const backed = (): boolean => true;
  const LIGHT_INK: Rgba = [230, 230, 230, 1];
  const DARK_INK: Rgba = [31, 35, 40, 1];
  assert.deepEqual(canvasUnder(WHITE, DARK_INK, true, bare), WHITE, 'dark text on a page that paints nothing: the canvas is white');
  assert.deepEqual(canvasUnder(WHITE, null, true, bare), WHITE);
  assert.deepEqual(canvasUnder(WHITE, [128, 128, 128, 1], true, bare), WHITE, 'grey text says nothing against it');
  assert.equal(canvasUnder(WHITE, LIGHT_INK, true, bare), null, 'light text that nothing backs stands on a backdrop no point sees, such as body::before');
  assert.deepEqual(canvasUnder(WHITE, LIGHT_INK, true, backed), WHITE, 'light text in a dark block of code: the block explains it, the page is still white');
  assert.deepEqual(canvasUnder(CHROME_DARK, DARK_INK, true, bare), CHROME_DARK, 'a scheme the page declares dark always counts');
  assert.equal(canvasUnder(WHITE, DARK_INK, false, bare), null, 'a frame never sees a canvas');
  let asked = 0;
  canvasUnder(WHITE, DARK_INK, true, () => { asked += 1; return false; });
  assert.equal(asked, 0, 'what backs the text is looked up only for light text');

  const backdrop = canvasUnder(WHITE, LIGHT_INK, true, bare);
  const points = [flatten([], backdrop), flatten([null], backdrop), flatten([], backdrop), flatten([], backdrop), flatten([], backdrop)];
  assert.deepEqual(verdict(points, LIGHT_INK, WHITE), { tone: 'dark', by: 'text' }, 'light text over a backdrop drawn by body::before');
  const page = canvasUnder(WHITE, LIGHT_INK, true, backed);
  const code = [flatten([[13, 17, 23, 1]], page), flatten([], page), flatten([], page), flatten([], page), flatten([], page)];
  assert.deepEqual(verdict(code, LIGHT_INK, WHITE), { tone: 'light', by: 'behind' }, 'a word in a dark block of code on a white page that paints nothing');
  const plain = canvasUnder(WHITE, DARK_INK, true, bare);
  const corners = [flatten([], plain), flatten([], plain), flatten([], plain), flatten([[13, 17, 23, 1]], plain), flatten([[13, 17, 23, 1]], plain)];
  assert.deepEqual(verdict(corners, DARK_INK, WHITE), { tone: 'light', by: 'behind' }, 'a light page that paints nothing, a dark block under two corners');
  assert.deepEqual(flatten([[0, 0, 0, 0.8]], null), [0, 0, 0], 'what covers most of a point still speaks for it');
});

test('only a dark, mostly opaque paint or a picture explains light text on it', () => {
  assert.equal(backs(layerOf('rgb(22, 27, 34)', 'none')), true, 'a dark block of code');
  assert.equal(backs(layerOf('oklch(0.21 0.006 285.885)', 'none')), true, 'a dark chip written in oklch');
  assert.equal(backs(layerOf('rgba(0, 0, 0, 0.6)', 'none')), true, 'a dark sheet that covers most of what is under it');
  assert.equal(backs('blind'), true, 'a picture');
  assert.equal(backs(layerOf('rgba(255, 255, 255, 0.06)', 'none')), false, 'a glassy card over a dark backdrop');
  assert.equal(backs(layerOf('rgba(0, 0, 0, 0.3)', 'none')), false, 'a thin dark veil');
  assert.equal(backs(layerOf('rgb(250, 246, 238)', 'none')), false, 'a light block');
  assert.equal(backs(null), false, 'nothing painted');
});

test('where pictures hide every point, what the page paints under everything decides', () => {
  const blind = [null, null, null, null, null];
  const night = groundOf(spread(null, layerOf('oklab(0.27 -0.003 -0.01)', 'none')), WHITE);
  assert.ok(night !== null && luminance(night) < DARK_BELOW, 'a body that paints dark in oklab, under a login page\'s full-window picture');
  assert.deepEqual(verdict(blind, null, WHITE, night), { tone: 'dark', by: 'ground' }, 'the notice there has no text beside it');
  assert.deepEqual(verdict(blind, [128, 128, 128, 1], WHITE, night), { tone: 'dark', by: 'ground' }, 'grey text says nothing');
  assert.deepEqual(verdict(blind, [31, 35, 40, 1], WHITE, night), { tone: 'light', by: 'text' }, 'the text beside the box still goes first');
  assert.deepEqual(verdict([PAPER, PAPER, null, null, null], null, WHITE, night), { tone: 'light', by: 'behind' }, 'and so do the points that could be read');
  assert.deepEqual(verdict(blind, null, WHITE, groundOf(layerOf('rgb(255, 255, 255)', 'none'), CHROME_DARK)), { tone: 'light', by: 'ground' });
  assert.equal(groundOf(null, WHITE), null, 'a page that paints nothing leaves it to the scheme');
  assert.deepEqual(verdict(blind, null, CHROME_DARK, groundOf(null, CHROME_DARK)), { tone: 'dark', by: 'scheme' });
  assert.equal(groundOf('blind', WHITE), null, 'a picture as the page\'s own background says nothing either');
  assert.deepEqual(groundOf(layerOf('rgba(0, 0, 0, 0.5)', 'none'), WHITE), [127.5, 127.5, 127.5], 'a veil the page paints lies on the canvas');
});

test('a card left open follows the page between dark and light: once a frame at most, again once the colours settle, and never after it closes', () => {
  let page: (() => void) | null = null;
  let scheme: (() => void) | null = null;
  const frames: Array<() => void> = [];
  const timers = new Map<number, () => void>();
  let next = 0;
  const stopped: string[] = [];
  const signals: ToneSignals = {
    page: (then) => { page = then; return () => { stopped.push('page'); }; },
    scheme: (then) => { scheme = then; return () => { stopped.push('scheme'); }; },
    frame: (run) => { frames.push(run); },
    later: (run, ms) => {
      assert.equal(ms, RETONE_AGAIN_MS);
      const id = next++;
      timers.set(id, run);
      return () => { timers.delete(id); };
    },
  };
  let reads = 0;
  const stop = watchTone(() => { reads++; }, signals);
  assert.equal(reads, 0, 'nothing is read until the page changes');
  page!();
  page!();
  scheme!();
  assert.equal(frames.length, 1, 'three changes in one frame are one read');
  frames.shift()!();
  assert.equal(reads, 1);
  assert.equal(timers.size, 1, 'one more read once a transition is over, the last change\'s');
  [...timers.values()][0]!();
  assert.equal(reads, 2);
  scheme!();
  stop();
  frames.shift()?.();
  for (const run of timers.values()) run();
  assert.equal(reads, 2, 'a card that closed reads nothing');
  assert.deepEqual(stopped.sort(), ['page', 'scheme']);
});
