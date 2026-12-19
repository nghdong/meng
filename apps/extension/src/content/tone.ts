/**
 * Whether the page behind a box is dark, read from the page's own styles. Meng takes no screenshot for this and reads no pixel: where a picture, a video or
 * a frame covers a point, that point says nothing.
 */
import type { PageStyle } from '@meng/ui/themes';
import { NIGHT_STYLE, PAGE_STYLE } from '@meng/ui/themes';

export type Rgb = readonly [number, number, number];
export type Rgba = readonly [number, number, number, number];
export type Tone = 'light' | 'dark';
/** `by` is what decided: the page behind the box, the colour of the text beside it, the scheme the page declares, or nothing at all. */
export interface ToneReading { tone: Tone; by: 'behind' | 'text' | 'scheme' | 'default' }

const linear = (channel: number): number => {
  const part = channel / 255;
  return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
};
/** WCAG relative luminance. */
export const luminance = ([r, g, b]: Rgb | Rgba): number => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
/** Below this, white text reads better on a colour than black text does: that is what "dark" means here. */
export const DARK_BELOW = 0.179;
/** Text lighter than this stands on something dark. Between the two, a colour of text says nothing. */
const LIGHT_TEXT = 0.5;

const alphaOf = (text: string | undefined): number => (text === undefined ? 1 : text.endsWith('%') ? Number(text.slice(0, -1)) / 100 : Number(text));
/** Reads `rgb()`, `rgba()` and `color(srgb …)`, the forms a computed style comes in. */
export const parseColor = (text: string): Rgba | null => {
  const rgb = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(text);
  if (rgb !== null) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), alphaOf(rgb[4])];
  const srgb = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/.exec(text);
  if (srgb !== null) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, alphaOf(srgb[4])];
  return null;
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
  const stops = [...backgroundImage.matchAll(/rgba?\([^)]*\)|color\(srgb[^)]*\)/g)].map((match) => parseColor(match[0])).filter((stop) => stop !== null);
  if (stops.length === 0) return 'blind';
  const mean = (at: 0 | 1 | 2 | 3): number => stops.reduce((sum, stop) => sum + stop[at], 0) / stops.length;
  return [mean(0), mean(1), mean(2), mean(3)];
};

/** Enough of a point is covered for the layers above a picture to speak for it: a dark sheet at 70% over a photo is dark. */
const COVERED = 0.6;
/** The colour a page shows at a point: its layers there laid over each other, the top one first, on the canvas. Null when a layer that cannot be read
 *  shows through. A frame inside a page has no canvas of its own (`canvas` null): the page around it shows through, which the frame cannot read either. */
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

/**
 * The points vote, and the side with more of them wins; a point that could not be read (null) has no vote. With no winner the text beside the box decides,
 * since light text stands on something dark, then the canvas: what Chrome paints under a page that declares a dark scheme and paints nothing itself.
 */
export const verdict = (points: ReadonlyArray<Rgb | null>, text: Rgba | null, canvas: Rgb): ToneReading => {
  const read = points.filter((point) => point !== null);
  const dark = read.filter((point) => luminance(point) < DARK_BELOW).length;
  const light = read.length - dark;
  if (dark !== light) return { tone: dark > light ? 'dark' : 'light', by: 'behind' };
  const shade = text === null || text[3] <= 0.5 ? null : luminance(text);
  if (shade !== null && shade > LIGHT_TEXT) return { tone: 'dark', by: 'text' };
  if (shade !== null && shade < DARK_BELOW) return { tone: 'light', by: 'text' };
  return luminance(canvas) < DARK_BELOW ? { tone: 'dark', by: 'scheme' } : { tone: 'light', by: 'default' };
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
const paintOf = (element: Element): Layer => {
  const style = getComputedStyle(element);
  return layerOf(style.backgroundColor, style.backgroundImage);
};
const layersAt = (x: number, y: number): Layer[] => {
  const layers: Layer[] = [];
  for (const element of document.elementsFromPoint(x, y)) {
    if (element.localName === 'meng-root') continue;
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

export interface ToneBox { left: number; top: number; right: number; bottom: number }
/** The tone of the page behind `box`, in viewport coordinates. `near` is the element whose text colour breaks a tie: the one that holds the word looked up,
 *  or the image a label sits on. */
export const toneBehind = (box: ToneBox, near: Element | null): ToneReading => {
  const canvas = canvasOf();
  const within = (value: number, most: number): number => Math.min(Math.max(value, 1), most - 2);
  const width = document.documentElement.clientWidth;
  const height = document.documentElement.clientHeight;
  const under = window === window.top ? canvas : null;
  const points = SPOTS.map(([x, y]) => flatten(layersAt(within(box.left + (box.right - box.left) * x, width), within(box.top + (box.bottom - box.top) * y, height)), under));
  // A holder of Meng's own carries no colour of the page.
  const text = near === null || near.localName === 'meng-root' ? null : parseColor(getComputedStyle(near).color);
  return verdict(points, text, canvas);
};

/** What Meng wears on the page behind `box`: its day sheet on a light page, its night sheet on a dark one. */
export const styleBehind = (box: ToneBox, near: Element | null): PageStyle => (toneBehind(box, near).tone === 'dark' ? NIGHT_STYLE : PAGE_STYLE);
