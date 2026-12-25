/**
 * Whether the page behind a box is dark, read from the page's own styles. Meng takes no screenshot for this and reads no pixel of the page: where a picture, a video or
 * a frame covers a point, that point says nothing, unless the reader had Meng read the text of that picture, which told where it is light and dark too.
 */
import type { PageStyle } from '@meng/ui/themes';
import { NIGHT_STYLE, PAGE_STYLE } from '@meng/ui/themes';

export type Rgb = readonly [number, number, number];
export type Rgba = readonly [number, number, number, number];
export type Tone = 'light' | 'dark';
/** `by` is what decided: the page behind the box, the colour of the text beside it, what the page paints under everything, the scheme the page declares, or
 *  nothing at all. */
export interface ToneReading { tone: Tone; by: 'behind' | 'text' | 'ground' | 'scheme' | 'default' }

const decode = (part: number): number => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
const linear = (channel: number): number => decode(channel / 255);
/** WCAG relative luminance. */
export const luminance = ([r, g, b]: Rgb | Rgba): number => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
/** Below this, white text reads better on a colour than black text does: that is what "dark" means here. */
export const DARK_BELOW = 0.179;
/** Text lighter than this stands on something dark. Between the two, a colour of text says nothing. */
const LIGHT_TEXT = 0.5;

type Triple = readonly [number, number, number];
const times = (m: readonly number[], [x, y, z]: Triple): Triple => [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
/** Linear light to an sRGB channel of 0 to 255, clipped to what a screen of sRGB shows. */
const encode = (light: number): number => {
  const part = Math.min(Math.max(light, 0), 1);
  return 255 * (part <= 0.0031308 ? 12.92 * part : 1.055 * part ** (1 / 2.4) - 0.055);
};
// The matrices of CSS Color 4, from each space to linear sRGB.
const FROM_XYZ65 = [3.2409699, -1.5373832, -0.4986108, -0.9692436, 1.8759675, 0.0415551, 0.0556301, -0.2039770, 1.0569715];
const FROM_XYZ50 = [3.1341359, -1.6173860, -0.4906622, -0.9787955, 1.9162544, 0.0334429, 0.0719554, -0.2289768, 1.4053860];
const FROM_P3 = [1.2249402, -0.2249402, 0, -0.0420570, 1.0420570, 0, -0.0196376, -0.0786360, 1.0982736];
const OKLAB_LMS = [1, 0.3963377774, 0.2158037573, 1, -0.1055613458, -0.0638541728, 1, -0.0894841775, -1.291485548];
const FROM_LMS = [4.0767416621, -3.3077115913, 0.2309699292, -1.2684380046, 2.6097574011, -0.3413193965, -0.0041960863, -0.7034186147, 1.707614701];
const fromOklab = (lab: Triple): Triple => {
  const [l, m, s] = times(OKLAB_LMS, lab);
  return times(FROM_LMS, [l ** 3, m ** 3, s ** 3]);
};
const KAPPA = 24389 / 27;
const EPSILON = 216 / 24389;
const fromLab = ([l, a, b]: Triple): Triple => {
  const fy = (l + 16) / 116;
  const cube = (f: number): number => (f ** 3 > EPSILON ? f ** 3 : (116 * f - 16) / KAPPA);
  // The white of D50, as CSS gives it.
  return times(FROM_XYZ50, [cube(fy + a / 500) * 0.9642957, l > KAPPA * EPSILON ? fy ** 3 : l / KAPPA, cube(fy - b / 200) * 0.8251046]);
};
const polar = ([l, c, h]: Triple): Triple => [l, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
/** For each function, what 100% of each channel is, and how its channels become linear sRGB (null: they are sRGB already, 0 to `scale`). */
const SPACES: Record<string, { scale: Triple; light: ((values: Triple) => Triple) | null }> = {
  rgb: { scale: [255, 255, 255], light: null },
  rgba: { scale: [255, 255, 255], light: null },
  oklab: { scale: [1, 0.4, 0.4], light: fromOklab },
  oklch: { scale: [1, 0.4, 1], light: (values) => fromOklab(polar(values)) },
  lab: { scale: [100, 125, 125], light: fromLab },
  lch: { scale: [100, 150, 1], light: (values) => fromLab(polar(values)) },
  srgb: { scale: [1, 1, 1], light: null },
  'srgb-linear': { scale: [1, 1, 1], light: (values) => values },
  'display-p3': { scale: [1, 1, 1], light: (values) => times(FROM_P3, [decode(values[0]), decode(values[1]), decode(values[2])]) },
  xyz: { scale: [1, 1, 1], light: (values) => times(FROM_XYZ65, values) },
  'xyz-d65': { scale: [1, 1, 1], light: (values) => times(FROM_XYZ65, values) },
  'xyz-d50': { scale: [1, 1, 1], light: (values) => times(FROM_XYZ50, values) },
};
const valueOf = (token: string, scale: number): number => (token === 'none' ? 0 : token.endsWith('%') ? (Number(token.slice(0, -1)) / 100) * scale : Number(token));

/** Colours of a form Meng does not work out itself, painted once each on a pixel of its own. */
const painted = new Map<string, Rgba | null>();
let pen: OffscreenCanvasRenderingContext2D | null | undefined;
/** The canvas does the work for any other form: the getter of `fillStyle` gives back what it was given, so only the painted pixel tells. No canvas, no colour. */
const paint = (text: string): Rgba | null => {
  const known = painted.get(text);
  if (known !== undefined) return known;
  pen ??= typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  if (pen === null) return null;
  let read: Rgba | null = null;
  if (CSS.supports('color', text)) {
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = text;
    pen.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = pen.getImageData(0, 0, 1, 1).data;
    read = [r, g, b, a / 255];
  }
  if (painted.size >= 256) painted.clear();
  painted.set(text, read);
  return read;
};

/** Reads a computed colour. Chrome keeps the form an author wrote: `rgb()` for hex, names and `hsl()`, but `oklch()`, `lab()` or `color(display-p3 …)` as
 *  written, which is how Tailwind 4 and shadcn write theirs. Null for a colour that cannot be read, which then says nothing, rather than read as black. */
export const parseColor = (text: string): Rgba | null => {
  const call = /^\s*([a-z]+)\(\s*([^()]*)\)\s*$/i.exec(text);
  if (call === null) return null;
  const [values = '', alpha] = (call[2] ?? '').split('/');
  const tokens = values.trim().split(/[\s,]+/);
  const name = (call[1] ?? '').toLowerCase() === 'color' ? (tokens.shift() ?? '') : (call[1] ?? '').toLowerCase();
  const space = SPACES[name];
  // Legacy rgba(r, g, b, a) puts its alpha with the channels.
  const opacity = alpha ?? (tokens.length === 4 ? tokens.pop() : undefined);
  if (space === undefined || tokens.length !== 3 || tokens.some((token) => !/^(-?[\d.]+(e[-+]?\d+)?%?|none)$/i.test(token))) return paint(text);
  const raw: Triple = [valueOf(tokens[0] ?? '', space.scale[0]), valueOf(tokens[1] ?? '', space.scale[1]), valueOf(tokens[2] ?? '', space.scale[2])];
  const shown = opacity === undefined ? 1 : valueOf(opacity.trim(), 1);
  if (space.light === null) {
    const unit = 255 / space.scale[0];
    return [raw[0] * unit, raw[1] * unit, raw[2] * unit, shown];
  }
  const [r, g, b] = space.light(raw);
  return [encode(r), encode(g), encode(b), shown];
};

/** What one element paints behind a point: a colour, nothing that can be read (`blind`: a picture as its background), or nothing at all (null). */
export type Layer = Rgba | 'blind' | null;
/** A gradient counts as the mean of the colours written in it: one from navy to black is dark, whatever its angle. */
export const layerOf = (backgroundColor: string, backgroundImage: string): Layer => {
  if (backgroundImage === 'none' || backgroundImage === '') {
    const color = parseColor(backgroundColor);
    return color === null || color[3] === 0 ? null : color;
  }
  if (!backgroundImage.includes('gradient(') || backgroundImage.includes('url(')) return 'blind';
  const stops = [...backgroundImage.matchAll(/(?:rgba?|oklch|oklab|lch|lab|color)\([^()]*\)/g)].map((match) => parseColor(match[0])).filter((stop) => stop !== null);
  if (stops.length === 0) return 'blind';
  const mean = (at: 0 | 1 | 2 | 3): number => stops.reduce((sum, stop) => sum + stop[at], 0) / stops.length;
  return [mean(0), mean(1), mean(2), mean(3)];
};

/** Enough of a point is covered for the layers above a picture to speak for it: a dark sheet at 70% over a photo is dark. */
const COVERED = 0.6;
/** The colour a page shows at a point: its layers there laid over each other, the top one first, on the canvas. Null when a layer that cannot be read
 *  shows through. Under a frame inside a page lies the page around it, which the frame cannot read, and under the top frame may lie a backdrop no point
 *  sees (`canvas` null, see `canvasUnder`): there only what covers most of a point speaks for it. */
export const flatten = (layers: readonly Layer[], canvas: Rgb | null): Rgb | null => {
  let seen: Rgb = [0, 0, 0];
  let cover = 0;
  const so = (): Rgb => [seen[0] / cover, seen[1] / cover, seen[2] / cover];
  for (const layer of layers) {
    if (layer === null) continue;
    if (layer === 'blind') return cover > COVERED ? so() : null;
    const share = (1 - cover) * layer[3];
    seen = [seen[0] + layer[0] * share, seen[1] + layer[1] * share, seen[2] + layer[2] * share];
    cover += share;
    if (cover >= 0.99) return so();
  }
  if (canvas === null) return cover > COVERED ? so() : null;
  const rest = 1 - cover;
  return [seen[0] + canvas[0] * rest, seen[1] + canvas[1] * rest, seen[2] + canvas[2] * rest];
};

const shadeOf = (text: Rgba | null): number | null => (text === null || text[3] <= 0.5 ? null : luminance(text));
/**
 * The points vote, and the side with more of them wins; a point that could not be read (null) has no vote. With no winner the text beside the box decides,
 * since light text stands on something dark, then the ground: what the page itself paints under everything (`groundOf`), which still shows where a picture
 * fills the whole window behind a login form; then the canvas: what Chrome paints under a page that declares a dark scheme and paints nothing itself.
 */
export const verdict = (points: ReadonlyArray<Rgb | null>, text: Rgba | null, canvas: Rgb, ground: Rgb | null = null): ToneReading => {
  const read = points.filter((point) => point !== null);
  const dark = read.filter((point) => luminance(point) < DARK_BELOW).length;
  const light = read.length - dark;
  if (dark !== light) return { tone: dark > light ? 'dark' : 'light', by: 'behind' };
  const shade = shadeOf(text);
  if (shade !== null && shade > LIGHT_TEXT) return { tone: 'dark', by: 'text' };
  if (shade !== null && shade < DARK_BELOW) return { tone: 'light', by: 'text' };
  if (ground !== null) return { tone: luminance(ground) < DARK_BELOW ? 'dark' : 'light', by: 'ground' };
  return luminance(canvas) < DARK_BELOW ? { tone: 'dark', by: 'scheme' } : { tone: 'light', by: 'default' };
};

/**
 * What shows under every layer the points can see: the canvas in the top frame, nothing a frame can read (null). Chrome's white canvas is not taken at its
 * word when the text beside the box is light and nothing it sits in paints what explains it (`backed` false, see `backs`): a page can paint its backdrop where no point looks,
 * as a `body::before` or a layer that takes no pointer, and that light text stands on it, not on white. Such points then say nothing, and the text decides.
 * Light text in a block that paints its own dark (a block of code, a dark header bar, a chip of code in a line) is explained by that block, and the white page
 * around it still votes. A dark canvas is the page's own declared scheme, so it always counts.
 */
export const canvasUnder = (canvas: Rgb, text: Rgba | null, top: boolean, backed: () => boolean): Rgb | null => {
  if (!top) return null;
  if (luminance(canvas) < DARK_BELOW) return canvas;
  const shade = shadeOf(text);
  return shade !== null && shade > LIGHT_TEXT && !backed() ? null : canvas;
};

/** Whether the canvas is dark, from the scheme a page declares (`declared`: the computed `color-scheme` of `<html>`, or the content of its
 *  `<meta name="color-scheme">`) and the scheme Chrome is in. A page that declares only `dark` is dark whatever Chrome says. */
export const darkCanvas = (declared: string, chromeDark: boolean): boolean => /\bdark\b/.test(declared) && (!/\blight\b/.test(declared) || chromeDark);

const MEDIA = /^(IMG|VIDEO|CANVAS|IFRAME|PICTURE|OBJECT|EMBED|SVG)$/i;
const CANVAS_LIGHT: Rgb = [255, 255, 255];
/** Chrome's own dark canvas. */
const CANVAS_DARK: Rgb = [18, 18, 18];
/** Five points of the box: its middle and one in each quarter. */
const SPOTS: ReadonlyArray<readonly [number, number]> = [[0.5, 0.5], [0.2, 0.25], [0.8, 0.25], [0.2, 0.75], [0.8, 0.75]];

const canvasOf = (): Rgb => {
  const own = getComputedStyle(document.documentElement).colorScheme;
  // The computed style does not show what a page says in its <meta>.
  const declared = own === 'normal' ? document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content ?? '' : own;
  return darkCanvas(declared, matchMedia('(prefers-color-scheme: dark)').matches) ? CANVAS_DARK : CANVAS_LIGHT;
};
/** What the root element paints. With no background of its own it takes the one of `<body>`, which CSS spreads over the whole canvas: beside and below
 *  a short body the page is as dark as inside it, though only `<html>` is there. */
export const spread = (root: Layer, body: Layer): Layer => root ?? body;
/** The colour a page paints under everything (`page`: what the root paints, `spread` from the body), on the canvas. Null when it paints nothing of its own,
 *  where the canvas speaks as the scheme instead, or a picture. */
export const groundOf = (page: Layer, canvas: Rgb): Rgb | null => (page === null || page === 'blind' ? null : flatten([page], canvas));
const paintOf = (element: Element): Layer => {
  const style = getComputedStyle(element);
  return layerOf(style.backgroundColor, style.backgroundImage);
};
/** A picture whose text Meng read, and what it shows at a point. */
export interface PictureTone { source: Element; tone: Tone }
/** The pictures read that hold a point. */
export type PicturesAt = (x: number, y: number) => readonly PictureTone[];
/** What a picture read paints at a point, when `element` is the topmost at that point to show it: the picture, or, for one that takes no pointer and so is not
 *  among the elements there, what holds it, right under it. */
export const pictureOn = <T extends { source: unknown; tone: Tone }>(element: { contains(source: T['source']): boolean }, read: readonly T[]): Rgba | null => {
  const picture = read.find(({ source }) => element.contains(source));
  return picture === undefined ? null : [...(picture.tone === 'dark' ? CANVAS_DARK : CANVAS_LIGHT), 1];
};
const layersAt = (x: number, y: number, pictures?: PicturesAt): Layer[] => {
  const layers: Layer[] = [];
  const read = pictures?.(x, y) ?? [];
  for (const element of document.elementsFromPoint(x, y)) {
    if (element.localName === 'meng-root') continue;
    const picture = pictureOn(element, read);
    if (picture !== null) {
      layers.push(picture);
      break;
    }
    if (MEDIA.test(element.tagName)) {
      layers.push('blind');
      break;
    }
    const layer = element === document.documentElement && document.body !== null ? spread(paintOf(element), paintOf(document.body)) : paintOf(element);
    layers.push(layer);
    if (layer === 'blind' || (layer !== null && layer[3] >= 0.99)) break;
  }
  return layers;
};

/** Whether one paint explains light text on it: a picture, or a colour that is dark and mostly opaque. A glassy card, white at 6% over a dark backdrop, or a
 *  light block explains nothing, and the backdrop no point sees still speaks through the text. */
export const backs = (layer: Layer): boolean => layer === 'blind' || (layer !== null && layer[3] >= 0.5 && luminance(layer) < DARK_BELOW);
/** Whether `element` or anything it sits in, up to `<html>` and across shadow roots, paints what explains light text (`backs`). */
const backedAt = (element: Element | null): boolean => {
  for (let at = element; at !== null; at = at.parentElement ?? (at.parentNode instanceof ShadowRoot ? at.parentNode.host : null)) {
    if (backs(paintOf(at))) return true;
  }
  return false;
};

export interface ToneBox { left: number; top: number; right: number; bottom: number }
/** The tone of the page behind `box`, in viewport coordinates. `near` is the element whose text colour breaks a tie: the one that holds the word looked up,
 *  or the image a label sits on. */
export const toneBehind = (box: ToneBox, near: Element | null, pictures?: PicturesAt): ToneReading => {
  const canvas = canvasOf();
  const within = (value: number, most: number): number => Math.min(Math.max(value, 1), most - 2);
  const width = document.documentElement.clientWidth;
  const height = document.documentElement.clientHeight;
  // A holder of Meng's own carries no colour of the page.
  const text = near === null || near.localName === 'meng-root' ? null : parseColor(getComputedStyle(near).color);
  const under = canvasUnder(canvas, text, window === window.top, () => backedAt(near));
  const points = SPOTS.map(([x, y]) => flatten(layersAt(within(box.left + (box.right - box.left) * x, width), within(box.top + (box.bottom - box.top) * y, height), pictures), under));
  const ground = document.body === null ? null : groundOf(spread(paintOf(document.documentElement), paintOf(document.body)), canvas);
  return verdict(points, text, canvas, ground);
};

/** What Meng wears on the page behind `box`: its day sheet on a light page, its night sheet on a dark one. */
export const styleBehind = (box: ToneBox, near: Element | null): PageStyle => (toneBehind(box, near).tone === 'dark' ? NIGHT_STYLE : PAGE_STYLE);

/** A page that switches between light and dark while Meng shows something on it, and how long its own colours may take to ease to the new look. */
export interface ToneSignals {
  /** Calls `then` on a change that may switch the page's look: an attribute of `<html>` or `<body>` (a class, a style, a `data-theme`), a sheet or a
   *  `<meta name="color-scheme">` added, removed or changed in `<head>`. Returns the stop. */
  page(then: () => void): () => void;
  /** Calls `then` when Chrome's own scheme changes, which a page that follows `prefers-color-scheme` follows at once. Returns the stop. */
  scheme(then: () => void): () => void;
  frame(run: () => void): void;
  later(run: () => void, ms: number): () => void;
}
/** A page that eases its colours (a transition on the background) reads half way after the first frame, so the look is read again once that is over. */
export const RETONE_AGAIN_MS = 400;
const DOM_SIGNALS: ToneSignals = {
  page(then) {
    const observer = new MutationObserver(then);
    observer.observe(document.documentElement, { attributes: true });
    if (document.body !== null) observer.observe(document.body, { attributes: true });
    if (document.head !== null) observer.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['content', 'media', 'href', 'disabled'] });
    return () => observer.disconnect();
  },
  scheme(then) {
    const query = matchMedia('(prefers-color-scheme: dark)');
    query.addEventListener('change', then);
    return () => query.removeEventListener('change', then);
  },
  frame: (run) => { requestAnimationFrame(run); },
  later(run, ms) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};
/** Calls `retone` once a frame at most while the page may have switched between light and dark, and once more when its colours have settled
 *  (`RETONE_AGAIN_MS`). Watch only while something of Meng's is on show. Returns the stop. */
export function watchTone(retone: () => void, signals: ToneSignals = DOM_SIGNALS): () => void {
  let queued = false;
  let stopped = false;
  let again: (() => void) | null = null;
  const changed = (): void => {
    if (stopped) return;
    again?.();
    again = signals.later(() => { if (!stopped) retone(); }, RETONE_AGAIN_MS);
    if (queued) return;
    queued = true;
    signals.frame(() => {
      queued = false;
      if (!stopped) retone();
    });
  };
  const stops = [signals.page(changed), signals.scheme(changed)];
  return () => {
    stopped = true;
    again?.();
    for (const stop of stops) stop();
  };
}
