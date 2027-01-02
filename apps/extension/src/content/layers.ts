import type { Capture, LookupId, PageKey } from '@meng/domain';
import { LIMITS } from '@meng/domain';
import type { Locale, MessageKey } from '@meng/ui/i18n';
import { altShortcut, translator } from '@meng/ui/i18n';
import type { PageStyle } from '@meng/ui/themes';
import { PAGE_STYLE } from '@meng/ui/themes';
import type { ContentRequest, OcrBox, OcrLayers, OcrRead, OcrTarget, OcrText, OcrTones } from '../protocol.ts';
import { OCR_TARGETS } from '../protocol.ts';
import { besideOf } from './drawn.ts';
import { indexText, offsetOf } from './surface.ts';
import type { Elsewhere } from './marks.ts';
import { markCss } from './marks.ts';
import { ROOT, asksToRead, bareImageAt, foreignAt, imageAt, keyOf, lettersOf, moving, ours, textIn } from './images.ts';
import type { BirdMood } from './bird.ts';
import { createBird } from './bird.ts';
import { floatOf, mount } from './float.ts';
import { onEnd } from './life.ts';
import type { Seen } from './partial.ts';
import { fragmentsOnly, joined, mergeRead, mergeTones, partial, seenOf, tonesUnder, unseen } from './partial.ts';
import { createReadingUi } from './reading.ts';
import { stageOf } from './stage.ts';
import type { PicturesAt } from './tone.ts';
import { styleBehind } from './tone.ts';

/** The text Meng read in images, laid over each image as invisible text the reader selects like any other: a double click or a drag, the M dot, the card.
 *  Built as its own file (`layers.js`), which `content.js` loads only on the first Alt+M on an image, or on a page that has a lookup made in an image.
 *  The layers sit in a closed shadow root of one `meng-ocr` element at the end of `<body>`, out of the page's reach: an image can show pixels the page itself may
 *  not read. The surface indexes their text through `adopt` like the page's own, so marks, the hover card and "look up here" work on them unchanged: each
 *  paragraph is a div, a block, and each word a span, with a space between. The page's own selection never enters a layer: the spans cannot be selected, and
 *  Meng keeps the words the reader picks itself (`selected`), drawn with classes like the marks (`paint`), since a selection or a highlight range in a layer
 *  would lead a page script to the shadow root and all its text. */
export interface LayerHost {
  ask<T>(request: ContentRequest): Promise<T>;
  locale(): Locale;
  /** How many more reads the chim Lạc tells how to pick words and that the image stays on this device (`ocrTipsLeft`). */
  tipsLeft(): number;
  page(): PageKey;
  /** The shadow root that holds the layers, for the surface to index. */
  adopt(root: ShadowRoot): void;
  /** The text of the layers changed: the page's observer cannot see it. */
  changed(): void;
}
export interface Layers {
  /** The image a double click at a point asks Meng to read, or null (`asksToRead`). Both presses must have fallen on it: a first one that opened a mail or a
   *  lightbox left the second on a picture the reader never pointed at. */
  asked(x: number, y: number): Element | null;
  /** Reads one image, given as the element under the pointer (a double click) or as its address (the image menu), and lays its text over it. An image whose
   *  text Meng already holds, from this visit or an earlier one, is not read again: its frame only opens again. With `at`, the point of a double click, the
   *  word there is picked once the text is in place; the answer is whether one was. */
  scan(source: Element | string, at?: { x: number; y: number }): Promise<boolean>;
  /** Alt+M with nothing selected. Every press answers at once with a red M at the pointer, then: the image under the pointer is read (or its frame opens again,
   *  or the bird says it has no text), or, with no image there, each image Meng can read gets a red dot and a note says so, or a note says there is nothing
   *  to look up. From then on, an image under the pointer that Meng can read shows its red dot. */
  press(image: Element | null, at: { x: number; y: number } | null): void;
  /** The words the reader picked in a layer with a double or triple click or a drag, or null. */
  selected(): Range | null;
  /** Draws the marks that fall in the layers. */
  paint(sets: Elsewhere): void;
  /** Lays text kept from an earlier visit over the images still on the page. Those layers let the pointer through: hover works, selection does not. */
  restore(layers: OcrLayers): void;
  /** The capture of a selection in a layer, with the page's text around the image as its `before` and `after`, since the layer itself sits at the end of the page. */
  patch(capture: Capture, range: Range): Capture;
  /** A lookup was made in a layer: kept on this device with the text of that image. */
  kept(lookupId: LookupId, range: Range): void;
  lookups(): LookupId[];
  /** The images read that hold a point, and whether each is light or dark there, for what Meng draws over them (`toneBehind`). */
  pictures: PicturesAt;
  /** Esc with no card open closes one layer of Meng's, from the inside out: a read in progress or the open frames the page does not cover, whose images let
   *  the pointer through again, then the note and the red dots. The answer is whether there was one besides dots, so the page does not get that Esc too. */
  off(): boolean;
  /** The page moved to another address: its layers go. */
  clear(): void;
}

const TOAST_MS = 5_000;
const BIRD_MS = 4_200;
const AGAIN_MS = 3_600;
const DONE_MS = 2_600;
const TAUGHT_MS = 5_200;
/** How long the red dots and the note answer an Alt+M away from any image, and the note that there is nothing to look up. */
const DOTS_MS = 7_000;
const NOTHING_MS = 4_000;
/** An image this big on screen gets a red dot: smaller ones are icons and avatars. Meng still reads a smaller one under the pointer. */
const DOT_MIN = { width: 120, height: 60 };
const DOTS_MOST = OCR_TARGETS;
const FONT = 'Arial, Helvetica, sans-serif';
/** A picture or a read that has not answered by then failed: Meng says so and takes the next Alt+M, rather than wait forever. */
const CAPTURE_MS = 10_000;
const READ_MS = 120_000;
const within = <T>(promise: Promise<T>, ms: number): Promise<T> => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('no answer')), ms);
  promise.then((value) => {
    clearTimeout(timer);
    resolve(value);
  }, (error: unknown) => {
    clearTimeout(timer);
    reject(error instanceof Error ? error : new Error(String(error)));
  });
});
/** What a player lays over its picture for the reader to press: its buttons, links, sliders and menus. */
const CONTROLS = 'button, a[href], input, select, textarea, label, summary, [role="button"], [role="slider"], [role="menu"], [role="menuitem"], [role="link"]';
/** Resolves once the page has painted what changed before it. */
const painted = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
/** Resolves once the width of the window has not changed for a moment, or after about a second. */
const still = async (): Promise<void> => {
  let last = -1;
  for (let step = 0; step < 8 && innerWidth !== last; step++) {
    last = innerWidth;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  await painted();
};

interface Layer {
  source: Element; key: string | null; text: OcrText; tones: OcrTones; element: HTMLDivElement; words: Array<{ span: HTMLSpanElement; box: OcrBox; text: string }>; size: string;
  /** Whether its frame is open: the reader picks its words, and the image is Meng's. */
  live: boolean;
  /** The part of the image read, null for text kept from an earlier visit. */
  seen: Seen | null;
  /** The page draws something over its image, such as a lightbox: the layer hides, as its frame does. */
  covered: boolean;
}

/** Whether the page's own text is drawn at a point, in the elements under the point down to the image. */
function textAt(source: Element, x: number, y: number): boolean {
  for (const element of document.elementsFromPoint(x, y)) {
    if (ours(element)) continue;
    if (element.matches('input, textarea, select') || textIn(element, x, y)) return true;
    if (element === source || element.contains(source)) return false;
  }
  return false;
}
/** Words of the image that the page's own text covers, such as a headline set over a banner, are left out: the page's text is already there to select.
 *  So are words under a form field, which are what the user typed there, and words under a frame: what a frame draws is not the image's. */
function uncovered(source: Element, text: OcrText): OcrText {
  const rect = source.getBoundingClientRect();
  const covered = (box: OcrBox): boolean => {
    const x = rect.left + (box[0] + box[2] / 2) * rect.width;
    const y = rect.top + (box[1] + box[3] / 2) * rect.height;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
    const left = rect.left + box[0] * rect.width;
    const top = rect.top + box[1] * rect.height;
    const right = left + box[2] * rect.width;
    const bottom = top + box[3] * rect.height;
    return textAt(source, x, y) || [[left, top], [right, top], [left, bottom], [right, bottom], [x, y]].some(([px, py]) => foreignAt(px!, py!));
  };
  return text.map((lines) => lines.map((line) => ({ ...line, words: line.words.filter((word) => !covered(word.box)) })).filter((line) => line.words.length > 0)).filter((lines) => lines.length > 0);
}

const measure = document.createElement('canvas').getContext('2d');
const CHOSEN = 'meng-chosen';
const FLASH = 'meng-flash';
const FLASH_MS = 1_200;
/** The words of an image light up for a moment once they can be picked: the layer itself is invisible. */
const SHEET = `span { all: initial; } span.${CHOSEN} { background: rgba(45, 120, 230, 0.32); } ${markCss(PAGE_STYLE, (name) => `span.${name}`)}
  span.${FLASH} { animation: meng-flash ${FLASH_MS}ms ease-out; } @keyframes meng-flash { from { background: rgba(255, 196, 0, 0.45); } to { background: transparent; } }
  @media (prefers-reduced-motion: reduce) { span.${FLASH} { animation-timing-function: steps(1, end); } }`;
const MARK_CLASSES = [CHOSEN, 'meng-mark', 'meng-pending', 'meng-mark-hot', 'meng-pending-hot', 'meng-focus'];

export function createLayers(host: LayerHost): Layers {
  const layers: Layer[] = [];
  const known = new Map<LookupId, string>();
  /** The pictures read with no text found, by image. */
  const read = new WeakMap<Element, string | null>();
  /** The images being read now, and whether the reader stopped that read. */
  const reading = new Map<Element, { stopped: boolean }>();
  let holder: HTMLElement | null = null;
  let root: ShadowRoot | null = null;
  let scanning = false;
  /** Alt+M was pressed on this page: Chrome lets Meng picture it, so an image under the pointer shows its red dot. */
  let armed = false;
  /** The reader had Meng picture an image of this page: a double click on another one asks for the same. */
  let used = false;
  /** The image under the first press of a double click. */
  let pressed: Element | null = null;
  /** The address of its picture then: a carousel shows its next one in the same element. */
  let pictured: string | null = null;
  const stage = stageOf();
  const t = (key: MessageKey, params: Record<string, string | number> = {}): string => translator(host.locale())(key, { key: altShortcut('M'), ...params });

  const rootOf = (): ShadowRoot => {
    if (holder !== null && root !== null) {
      if (!holder.isConnected) document.body.append(holder);
      return root;
    }
    holder = document.createElement(ROOT);
    holder.setAttribute('aria-hidden', 'true');
    holder.style.cssText = 'all: initial; position: absolute; left: 0; top: 0; width: 0; height: 0; overflow: visible; z-index: 2147483000; pointer-events: none; display: block;';
    root = holder.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(SHEET);
    root.adoptedStyleSheets = [sheet];
    host.adopt(root);
    document.body.append(holder);
    onEnd(() => holder?.remove());
    return root;
  };
  /** The layers live at the end of `<body>`, or inside the dialog or full-screen element that holds an open frame's image, in the top layer, where they stay
   *  above the page. */
  const home = (): void => {
    rootOf();
    // The dialog the layers went into may have closed since, and taken the layers of the other images with it.
    const floating = layers.find((layer) => layer.live && floatOf(layer.source) !== null);
    holder!.style.position = floating === undefined ? 'absolute' : 'fixed';
    mount(holder!, floating?.source ?? document.body, document.body);
    for (const layer of layers) layer.size = '';
  };
  /** Positions every layer on its image, all reads before all writes. A word's font fills its box's height, and is stretched to its box's width. An open
   *  layer covers its whole image, so a press between words reaches Meng too. */
  const place = (): void => {
    if (layers.length === 0) return;
    rootOf();
    if (holder!.parentElement !== document.body && floatOf(holder) === null) home();
    const origin = holder!.getBoundingClientRect();
    const rects = layers.map((layer) => (layer.source.isConnected ? layer.source.getBoundingClientRect() : null));
    layers.forEach((layer, at) => {
      const rect = rects[at];
      const shown = rect !== null && rect !== undefined && rect.width > 0 && rect.height > 0 && !layer.covered;
      layer.element.style.display = shown ? 'block' : 'none';
      if (!shown) return;
      layer.element.style.left = `${rect.left - origin.left}px`;
      layer.element.style.top = `${rect.top - origin.top}px`;
      layer.element.style.width = `${rect.width}px`;
      layer.element.style.height = `${rect.height}px`;
      // On a video only the words take a press here: the player's controls over the picture stay pressable (`onFramedVideo` keeps clicks on the picture).
      layer.element.style.pointerEvents = layer.live && !moving(layer.source) ? 'auto' : 'none';
      const size = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
      if (size === layer.size) return;
      layer.size = size;
      for (const { span, box, text } of layer.words) {
        const height = box[3] * rect.height;
        const width = box[2] * rect.width;
        const font = Math.max(4, height * 0.9);
        if (measure !== null) measure.font = `${font}px ${FONT}`;
        const natural = measure?.measureText(text).width ?? width;
        span.style.cssText = `position: absolute; left: ${box[0] * rect.width}px; top: ${box[1] * rect.height}px; height: ${height}px; line-height: ${height}px;`
          + ` font: ${font}px ${FONT}; white-space: pre; color: transparent; transform-origin: 0 0; transform: scaleX(${natural > 0 ? width / natural : 1});`
          + ` user-select: none; -webkit-user-select: none; cursor: text; pointer-events: ${layer.live ? 'auto' : 'none'};`;
      }
    });
  };
  let placing = false;
  const later = (): void => {
    if (placing || layers.length === 0) return;
    placing = true;
    requestAnimationFrame(() => {
      placing = false;
      place();
    });
  };
  addEventListener('resize', later, { passive: true });
  document.addEventListener('scroll', later, { capture: true, passive: true });
  addEventListener('load', later, { capture: true, passive: true });

  const pictures: PicturesAt = (x, y) => tonesUnder(layers, x, y);

  /** The framed images the page draws something over. */
  const hidden = new WeakSet<Element>();
  const ui = createReadingUi({
    texts: () => ({
      busy: t('ocr.busy'), stop: t('ocr.stop'), words: (count) => t('ocr.words', { count }), partial: t('ocr.partial'), finish: t('ocr.finish'),
      readThis: t('ocr.readThis'), readRest: t('ocr.readRest'),
    }),
    stop: (image) => stop(image),
    done: (image) => close(image),
    read: (image) => {
      const layer = liveFor(image);
      void readImages([image], 'click', undefined, layer?.seen ?? null);
    },
    pictures,
    picking: (image) => chosen !== null && chosen.layer.source === image,
    covered: (image, covered) => {
      if (covered) hidden.add(image);
      else hidden.delete(image);
      for (const layer of layers) if (layer.source === image) layer.covered = covered;
      bird.cover(image, covered);
      later();
    },
  });

  const drop = (layer: Layer): void => {
    if (chosen?.layer === layer) choose(null);
    layer.element.remove();
    layers.splice(layers.indexOf(layer), 1);
    host.changed();
  };
  const lay = (source: Element, key: string | null, { text, tones }: OcrRead, live: boolean, seen: Seen | null): Layer | undefined => {
    const old = layers.find((one) => one.source === source);
    if (old !== undefined) drop(old);
    if (text.length === 0) return undefined;
    const element = document.createElement('div');
    element.style.cssText = 'all: initial; position: absolute; display: block; pointer-events: none; cursor: default;';
    const words: Layer['words'] = [];
    for (const lines of text) {
      const paragraph = document.createElement('div');
      paragraph.style.cssText = 'all: initial; display: block; pointer-events: none; font-size: 0;';
      for (const line of lines) {
        for (const word of line.words) {
          const span = document.createElement('span');
          span.textContent = word.text;
          paragraph.append(span, ' ');
          words.push({ span, box: word.box, text: word.text });
        }
      }
      element.append(paragraph);
    }
    rootOf().append(element);
    const layer: Layer = { source, key, text, tones, element, words, size: '', live, seen, covered: hidden.has(source) };
    layers.push(layer);
    host.changed();
    return layer;
  };
  const countOf = (layer: Layer): number => layer.words.length;
  /** Opens or closes one frame: an open one takes the presses on its image, and shows its ring and its M. */
  const setLive = (layer: Layer, live: boolean, fresh = false): void => {
    layer.live = live;
    watchVideo(layer);
    if (!live) giveBack(layer.source);
    if (!live && chosen?.layer === layer) choose(null);
    home();
    place();
    ui.set(layer.source, live ? { kind: 'ready', count: countOf(layer), partial: layer.seen !== null && partial(layer.seen), fresh } : null);
  };
  /** Videos Meng stopped to read their picture. Once Meng is done with the picture, its frame closed or nothing read, such a video plays again as it was: a
   *  muted video that plays by itself on a page often has no button to play it again (break test of 19/12/2026). A video the reader plays or seeks meanwhile is
   *  the reader's again. */
  const stopped = new WeakSet<HTMLVideoElement>();
  const giveBack = (source: Element): void => {
    if (!(source instanceof HTMLVideoElement) || !stopped.has(source)) return;
    stopped.delete(source);
    if (source.paused) source.play().catch(() => {});
  };
  /** The frame of a video closes once the video plays or seeks: its text was the picture Meng read, which is gone (Đông, 19/12/2026). */
  const videoWatch = new WeakMap<Element, AbortController>();
  function watchVideo(layer: Layer): void {
    videoWatch.get(layer.source)?.abort();
    videoWatch.delete(layer.source);
    if (!layer.live || !(layer.source instanceof HTMLVideoElement)) return;
    const done = new AbortController();
    videoWatch.set(layer.source, done);
    const source = layer.source;
    for (const type of ['play', 'seeking']) {
      source.addEventListener(type, () => {
        stopped.delete(source);
        if (layer.live) setLive(layer, false);
      }, { signal: done.signal });
    }
  }
  const liveFor = (element: Element): Layer | undefined => layers.find((one) => one.source === element && one.live);
  /** A frame the page covers, as with its lightbox, is not the one the reader sees: that Esc is the page's. */
  const busyFrames = (): Element[] => [...reading.keys()].filter((image) => !hidden.has(image));
  const openFrames = (): Layer[] => layers.filter((layer) => layer.live && !hidden.has(layer.source));
  /** Stops the reads and closes the frames the reader sees. The answer is whether there was one. */
  const closeFrames = (): boolean => {
    const busy = busyFrames();
    const open = openFrames();
    if (busy.length === 0 && open.length === 0) return false;
    for (const image of busy) stop(image);
    for (const layer of open) setLive(layer, false);
    bird.hide();
    choose(null);
    return true;
  };

  let toast: { shown(): boolean; show(key: MessageKey, count?: number, ms?: number): void; hide(): void } | null = null;
  const say = (key: MessageKey, count?: number, ms = TOAST_MS): void => {
    toast ??= makeToast();
    stage.saying('toast');
    toast.show(key, count, ms);
  };
  const flash = (layer: Layer | undefined): void => {
    if (layer === undefined) return;
    for (const { span } of layer.words) span.classList.add(FLASH);
    setTimeout(() => { for (const { span } of layer.words) span.classList.remove(FLASH); }, FLASH_MS);
  };
  const bird = createBird(pictures);
  stage.join('frame', {
    open: () => busyFrames().length > 0 || openFrames().length > 0,
    held: () => [...busyFrames(), ...openFrames().map((layer) => layer.source)].map((image) => image.getBoundingClientRect()),
    close: () => {
      toast?.hide();
      closeFrames();
    },
  });
  stage.join('imageDot', { open: () => ui.dotted(), close: () => { ui.quiet(); } });
  stage.voice('bird', { open: () => bird.speaking(), close: () => bird.hide() });
  stage.voice('toast', { open: () => toast?.shown() ?? false, close: () => toast?.hide() });
  stage.voice('chip', { open: () => ui.chipShown(), close: () => ui.hush() });
  /** The bird says it on the image: the reader is looking there, not at the foot of the window. */
  const tell = (image: Element, mood: BirdMood, lines: string[], ms?: number): void => {
    if (lines.length > 0) stage.saying('bird');
    bird.show(image, mood, lines, ms);
  };
  /** The word of a layer under a point, with a little slack around each box, or -1. */
  const wordAt = (layer: Layer, x: number, y: number): number => {
    const SLACK = 3;
    return layer.words.findIndex(({ span }) => {
      const box = span.getBoundingClientRect();
      return x >= box.left - SLACK && x <= box.right + SLACK && y >= box.top - SLACK && y <= box.bottom + SLACK;
    });
  };
  const pickAt = (layer: Layer | undefined, at: { x: number; y: number } | undefined): boolean => {
    if (layer === undefined || at === undefined) return false;
    const word = wordAt(layer, at.x, at.y);
    if (word === -1) return false;
    choose({ layer, from: word, to: word });
    return true;
  };
  const makeToast = (): NonNullable<typeof toast> => {
    const holder = document.createElement('meng-root');
    holder.dataset.mengRoot = 'toast';
    // In full screen `mount` makes the holder a popover, whose own box the browser draws with a border at the middle of the window: an empty fixed box instead.
    holder.style.cssText = 'all: initial; position: fixed; left: 0; top: 0; width: 0; height: 0; overflow: visible; z-index: 2147483647; display: block;';
    const shadow = holder.attachShadow({ mode: 'closed' });
    onEnd(() => holder.remove());
    const sheet = new CSSStyleSheet();
    const sheetOf = (style: PageStyle): string => `.t { position: fixed; z-index: 2147483647; left: 50%; bottom: 24px; transform: translateX(-50%); box-sizing: border-box; max-width: min(520px, calc(100vw - 32px));
      padding: 10px 14px; border: 1px solid ${style.border}; border-radius: ${style.radius}; background: ${style.background}; color: ${style.foreground};
      font: 14px/20px ${style.font}; box-shadow: ${style.shadow}; pointer-events: none; }
      .t[hidden] { display: none; }`;
    let worn: PageStyle = PAGE_STYLE;
    sheet.replaceSync(sheetOf(worn));
    shadow.adoptedStyleSheets = [sheet];
    const box = document.createElement('div');
    box.className = 't';
    box.setAttribute('role', 'status');
    box.hidden = true;
    shadow.append(box);
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** A notice gone leaves nothing in the top layer, where it would outlast the full screen it was shown in. */
    const off = (): void => {
      box.hidden = true;
      if (holder.matches(':popover-open')) holder.hidePopover();
    };
    // The reader acting on the page, a double click on a word included, has read the notice.
    addEventListener('mousedown', (event) => { if (event.isTrusted && !box.hidden && scanning === false) off(); }, true);
    return {
      shown: () => !box.hidden,
      show(key, count, ms) {
        // In a full-screen element or a modal dialog, which alone shows over the page, the notice goes inside it.
        mount(holder, null);
        box.textContent = t(key, count === undefined ? {} : { count });
        box.hidden = false;
        // A notice on a dark page is dark, like the card.
        const style = styleBehind(box.getBoundingClientRect(), null);
        if (style !== worn) {
          worn = style;
          sheet.replaceSync(sheetOf(worn));
        }
        if (timer !== null) clearTimeout(timer);
        timer = ms === undefined ? null : setTimeout(off, ms);
      },
      hide: off,
    };
  };

  /** The words the reader picked, from `from` to `to` in one layer, and the drag that picks them. */
  let chosen: { layer: Layer; from: number; to: number } | null = null;
  let dragging: { layer: Layer; at: number | null; boxes: DOMRect[] } | null = null;
  const choose = (next: typeof chosen): void => {
    if (chosen === null && next === null) return;
    chosen = next;
    for (const layer of layers) layer.words.forEach(({ span }, at) => span.classList.toggle(CHOSEN, chosen?.layer === layer && at >= chosen.from && at <= chosen.to));
  };
  /** The word nearest to a point, among boxes measured when the drag began. */
  const nearest = (boxes: DOMRect[], x: number, y: number): number => {
    let best = 0;
    let far = Infinity;
    boxes.forEach((box, at) => {
      const dx = x < box.left ? box.left - x : x > box.right ? x - box.right : 0;
      const dy = y < box.top ? box.top - y : y > box.bottom ? y - box.bottom : 0;
      const distance = dy * 4 + dx;
      if (distance < far) [best, far] = [at, distance];
    });
    return best;
  };
  /** A press in an open layer: a double click on a word picks it, a triple click its paragraph, a drag the words it crosses, from the word nearest to where it
   *  began, even between words, since the whole image is Meng's. */
  function pick(event: MouseEvent): void {
    if (!event.isTrusted || event.button !== 0 || root === null) return;
    // Seen from the window, the press is on the holder: the closed root tells which of its elements is under the pointer.
    const target = root.elementsFromPoint(event.clientX, event.clientY).find((element): element is HTMLElement => element instanceof HTMLElement && layers.some((one) => one.live && one.element.contains(element)));
    if (target === undefined) return;
    const layer = layers.find((one) => one.live && one.element.contains(target));
    if (layer === undefined || layer.words.length === 0) return;
    event.preventDefault();
    const at = target instanceof HTMLSpanElement ? layer.words.findIndex((word) => word.span === target) : -1;
    dragging = null;
    if (at !== -1 && event.detail === 2) return choose({ layer, from: at, to: at });
    if (at !== -1 && event.detail >= 3) {
      const own = layer.words.map((word, index) => (word.span.parentElement === target.parentElement ? index : -1)).filter((index) => index !== -1);
      return choose({ layer, from: own[0]!, to: own.at(-1)! });
    }
    choose(null);
    dragging = { layer, at: at === -1 ? null : at, boxes: layer.words.map((word) => word.span.getBoundingClientRect()) };
  }
  addEventListener('mousedown', (event) => { if (event.isTrusted && (holder === null || event.target !== holder)) choose(null); }, true);
  /** While its frame is open the picture of a video is Meng's, as an image's is: a click or a double click on it, between the words or on one Meng missed, is the
   *  reader reading, so the player does not take it as play or full screen (real YouTube, 19/12/2026: a double click went full screen and the frame closed).
   *  The player's own controls laid over the picture, and text drawn over it such as Meng's subtitles, still take their presses; Esc, Xong, Space or the play
   *  button give the video back. */
  const onFramedVideo = (event: MouseEvent): boolean => {
    const target = event.target;
    if (!event.isTrusted || !(target instanceof Element) || ours(target) || target.closest(CONTROLS) !== null) return false;
    const { clientX: x, clientY: y } = event;
    if (textIn(target, x, y)) return false;
    return openFrames().some((layer) => {
      if (!moving(layer.source)) return false;
      const box = layer.source.getBoundingClientRect();
      return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    });
  };
  for (const type of ['click', 'dblclick'] as const) {
    addEventListener(type, (event) => {
      if (!onFramedVideo(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
  addEventListener('mousemove', (event) => {
    if (dragging === null || !event.isTrusted) return;
    if ((event.buttons & 1) === 0) {
      dragging = null;
      return;
    }
    const at = nearest(dragging.boxes, event.clientX, event.clientY);
    dragging.at ??= at;
    choose({ layer: dragging.layer, from: Math.min(dragging.at, at), to: Math.max(dragging.at, at) });
  }, { capture: true, passive: true });
  addEventListener('mouseup', () => { dragging = null; }, true);
  /** Inside an open frame, and on an image being read, the image is Meng's: the page hears no press on it, so a site does not open or close its lightbox,
   *  follow a link or drag the picture. The press stops at the window, before the listeners of the page down the tree, even those that listen on the way down. */
  const guard = (event: Event): void => {
    if (!event.isTrusted) return;
    if (holder !== null && event.target === holder) {
      event.stopImmediatePropagation();
      if (event.type === 'dragstart') event.preventDefault();
      if (event.type === 'mousedown') pick(event as MouseEvent);
      return;
    }
    if (reading.size === 0 || !(event instanceof MouseEvent)) return;
    const { clientX: x, clientY: y } = event;
    const busy = [...reading.keys()].some((image) => {
      if (ui.get(image) === null) return false;
      const rect = image.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom && !hidden.has(image);
    });
    if (!busy) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  for (const type of ['click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'dragstart']) addEventListener(type, guard, true);

  /** The layer that holds the text of the picture an image shows now, open or not. A canvas or a video has no address to tell its next picture by. */
  const heldFor = (element: Element): Layer | undefined => layers.find((one) => one.source === element && one.key !== null && one.key === keyOf(element));
  const layerOf = (range: Range): Layer | undefined => layers.find((one) => one.element.contains(range.startContainer));
  /** Whether Meng knows this picture has no text. */
  const empty = (element: Element): boolean => {
    const key = keyOf(element);
    return key !== null && read.get(element) === key;
  };
  /** Whether Meng could read this image now: it holds no text of its picture, knows of none in it, and is not reading it. */
  const unread = (element: Element): boolean => heldFor(element) === undefined && !empty(element) && !reading.has(element);
  /** The images on screen that Meng could read, big enough to hold text worth a dot, each the topmost element at the middle of its part on screen. */
  const onScreen = (): Element[] => {
    const found: Element[] = [];
    for (const element of document.querySelectorAll('img, [style*="url("]')) {
      if (found.length >= DOTS_MOST) break;
      if (ours(element)) continue;
      const rect = element.getBoundingClientRect();
      const left = Math.max(rect.left, 0);
      const top = Math.max(rect.top, 0);
      const right = Math.min(rect.right, innerWidth);
      const bottom = Math.min(rect.bottom, innerHeight);
      if (right - left < DOT_MIN.width || bottom - top < DOT_MIN.height) continue;
      if (imageAt((left + right) / 2, (top + bottom) / 2) !== element || !unread(element)) continue;
      found.push(element);
    }
    return found;
  };

  const stop = (image: Element): void => {
    const now = reading.get(image);
    if (now !== undefined) now.stopped = true;
    reading.delete(image);
    ui.set(image, null);
    bird.hide();
  };
  const close = (image: Element): void => {
    const layer = liveFor(image);
    if (layer !== undefined) setLive(layer, false);
    ui.set(image, null);
    bird.hide();
  };

  /** Reads images in one picture of the tab and lays their text over them. `by`: Alt+M (`key`), or a click Meng counts as the reader's ask (`click`: a double
   *  click on a word, a red dot, "read all"), which Chrome allows only once Alt+M opened the page to Meng. `seen`: the part of an image read before, whose
   *  text stays for the part still off screen. */
  const readImages = async (sources: Element[], by: 'key' | 'click', at?: { x: number; y: number }, seen: Seen | null = null): Promise<boolean> => {
    if (scanning || sources.length === 0) return false;
    scanning = true;
    toast?.hide();
    // Reading an image is a press of the reader's: a card or a panel open over the page closes, and is not pictured with it.
    stage.opening('frame');
    // Alt+M on a video reads the picture on screen now: the video stops on it, and plays again when the reader plays it (Đông, 19/12/2026).
    for (const source of sources) {
      if (!(source instanceof HTMLVideoElement) || source.paused) continue;
      source.pause();
      stopped.add(source);
    }
    // Nothing of Meng's may be in the picture, nor a menu of the page's: their words would be read as the image's. A video that stopped draws its subtitle's
    // Vietnamese line and its tools: they hide too, and the picture waits for the page to paint without them.
    bird.hide(true);
    ui.veil(true);
    const gone = stage.picturing(true);
    const first = sources[0]!;
    try {
      await gone;
      await painted();
      const measure = (): { width: number; targets: OcrTarget[] } => ({
        width: innerWidth,
        targets: sources.map((source) => {
          const rect = source.getBoundingClientRect();
          return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
        }),
      });
      let shot = measure();
      try {
        await within(host.ask(by === 'key' ? { type: 'ocr_capture' } : { type: 'ocr_capture', by: 'click' }), CAPTURE_MS);
        // The side panel that opens with the same Alt+M narrows the page while it is pictured, and the boxes measured before no longer fit the picture: once
        // the page is still, it is measured and pictured again, which Chrome allows now that Alt+M opened the page to Meng.
        if (innerWidth !== shot.width) {
          await still();
          shot = measure();
          await within(host.ask({ type: 'ocr_capture', by: 'click' }), CAPTURE_MS);
        }
      } catch {
        ui.veil(false);
        void stage.picturing(false);
        tell(first, 'failed', [t('ocr.blocked')], BIRD_MS);
        return false;
      }
      used = true;
      // Only now that the picture is taken: the frame, the bird and its veil must not be read with the image. The note and the other dots have done their part.
      ui.quiet();
      ui.veil(false);
      void stage.picturing(false);
      const asks = new Map(sources.map((source) => [source, { stopped: false }]));
      for (const [source, ask] of asks) {
        reading.set(source, ask);
        ui.set(source, { kind: 'reading' });
      }
      const teach = host.tipsLeft() > 0;
      tell(first, 'reading', teach ? [t('ocr.reading'), t('ocr.private')] : []);
      let reads: OcrRead[];
      try {
        reads = await within(host.ask<OcrRead[]>({ type: 'ocr_read', width: shot.width, targets: shot.targets }), READ_MS);
      } catch {
        for (const source of sources) stop(source);
        tell(first, 'failed', [t('ocr.failed')], BIRD_MS);
        return false;
      }
      let words = 0;
      const done: Layer[] = [];
      const none: Element[] = [];
      sources.forEach((source, index) => {
        const ask = asks.get(source)!;
        if (reading.get(source) === ask) reading.delete(source);
        if (ask.stopped || !source.isConnected) return;
        const now = seenOf(shot.targets[index]!, innerHeight);
        const given = reads[index];
        // No answer for this image is not an answer that it has no text.
        if (given === undefined) {
          ui.set(source, null);
          return;
        }
        const before = seen === null ? undefined : heldFor(source);
        const kept = uncovered(source, given.text);
        // Only on a video: an image whose one word is "OK" means it.
        const text = source instanceof HTMLVideoElement && fragmentsOnly(kept) ? [] : kept;
        const merged = before === undefined ? text : mergeRead(before.text, text, now);
        const count = merged.flat().reduce((sum, line) => sum + line.words.length, 0);
        if (count === 0) {
          read.set(source, keyOf(source));
          ui.set(source, null);
          none.push(source);
          return;
        }
        const layer = lay(source, keyOf(source), { text: merged, tones: before === undefined ? given.tones : mergeTones(before.tones, given.tones) }, true, before?.seen === null || before === undefined ? now : joined(before.seen, now))!;
        words += count;
        done.push(layer);
      });
      for (const layer of done) {
        setLive(layer, true, true);
        flash(layer);
      }
      if (done.length === 0 && none.length === 0) {
        bird.hide();
        return false;
      }
      if (done.length === 0) {
        tell(none.includes(first) ? first : none[0]!, 'none', [t(none.length > 1 ? 'ocr.noneMany' : 'ocr.none')], BIRD_MS);
        return false;
      }
      const on = done.find((layer) => layer.source === first) ?? done[0]!;
      const said = done.length === 1 && none.length === 0
        ? t('ocr.done', { count: words })
        : `${t('ocr.doneMany', { images: done.length, count: words })}${none.length > 0 ? ` ${t('ocr.noneSome', { count: none.length })}` : ''}`;
      tell(on.source, 'done', teach ? [said, t('ocr.how')] : [said], teach ? TAUGHT_MS : DONE_MS);
      if (teach) host.ask({ type: 'ocr_tip_shown' }).catch(() => {});
      return pickAt(on.source === first ? on : undefined, at);
    } finally {
      ui.veil(false);
      void stage.picturing(false);
      scanning = false;
      for (const source of sources) if (liveFor(source) === undefined) giveBack(source);
    }
  };

  /** An image already read: its frame opens again with no new picture, or what shows now of an image read in part is read too. */
  const reopen = (image: Element, held: Layer, at?: { x: number; y: number }): Promise<boolean> | boolean => {
    if (held.live && held.seen !== null && unseen(held.seen, seenOf(rectOf(image), innerHeight)) !== null) return readImages([image], at === undefined ? 'key' : 'click', at, held.seen);
    const was = held.live;
    if (!was) {
      // Opening the frame again is a press of the reader's. A frame that opens as a read ends is not: the reader may have opened a card meanwhile.
      stage.opening('frame');
      setLive(held, true, true);
    }
    if (at === undefined) {
      flash(held);
      if (was) tell(image, 'done', [t('ocr.again')], AGAIN_MS);
    }
    return pickAt(held, at);
  };
  const rectOf = (element: Element): { y: number; height: number } => {
    const rect = element.getBoundingClientRect();
    return { y: rect.top, height: rect.height };
  };

  /** Once Alt+M was pressed on the page, an image Meng can read shows its red dot while the pointer is on it, and so does a big image that comes up over the
   *  page, as a lightbox does. Never a video or a canvas (`moving`). The pointer is looked under only when it enters another element. */
  let hovering = false;
  let under: EventTarget | null = null;
  addEventListener('mousemove', (event) => {
    if (!armed || hovering || !event.isTrusted || event.buttons !== 0 || event.target === under) return;
    under = event.target;
    hovering = true;
    const { clientX, clientY } = event;
    requestAnimationFrame(() => {
      hovering = false;
      const image = imageAt(clientX, clientY);
      if (image === null || moving(image) || ui.get(image) !== null || !unread(image) || scanning || !stage.may('imageDot')) return;
      const rect = image.getBoundingClientRect();
      if (rect.width >= DOT_MIN.width && rect.height >= DOT_MIN.height) ui.set(image, { kind: 'dot', until: 'hover' });
    });
  }, { capture: true, passive: true });
  const offered = new WeakSet<Element>();
  /** What shows now of an open image read in part, and a big image newly over the page: looked at a moment after the reader scrolls, clicks or presses a key,
   *  and again once a lightbox had time to open, rather than on a timer. */
  const look = (): void => {
    later();
    for (const layer of layers) {
      if (!layer.live || layer.seen === null || !partial(layer.seen) || ui.get(layer.source)?.kind !== 'ready') continue;
      const rest = unseen(layer.seen, seenOf(rectOf(layer.source), innerHeight));
      const mark = ui.get(layer.source);
      if (mark?.kind === 'ready' && mark.rest !== (rest ?? undefined)) ui.set(layer.source, { ...mark, fresh: false, ...(rest === null ? { rest: undefined } : { rest }) });
    }
    if (!armed || scanning) return;
    const middle = imageAt(innerWidth / 2, innerHeight / 2);
    if (middle === null || moving(middle) || !stage.may('imageDot') || offered.has(middle) || ui.get(middle) !== null || !unread(middle) || !over(middle)) return;
    const rect = middle.getBoundingClientRect();
    if (rect.width * rect.height < innerWidth * innerHeight * 0.2) return;
    offered.add(middle);
    ui.set(middle, { kind: 'dot', until: Date.now() + DOTS_MS });
  };
  const looks: Array<ReturnType<typeof setTimeout>> = [];
  const soon = (...after: number[]): void => {
    if (!armed && !layers.some((layer) => layer.live && layer.seen !== null && partial(layer.seen))) return;
    for (const timer of looks.splice(0)) clearTimeout(timer);
    for (const ms of after) looks.push(setTimeout(look, ms));
  };
  document.addEventListener('scroll', () => soon(250), { capture: true, passive: true });
  for (const type of ['click', 'keyup']) addEventListener(type, (event) => { if (event.isTrusted) soon(350, 1_200); }, { capture: true, passive: true });
  /** Whether an image shows over the page, in a dialog, full screen or in a box fixed to the window. */
  const over = (element: Element): boolean => {
    if (floatOf(element) !== null) return true;
    let at: Element | null = element;
    for (let up = 0; up < 12 && at !== null && at !== document.body; up++, at = at.parentElement) if (getComputedStyle(at).position === 'fixed') return true;
    return false;
  };

  const scan = async (given: Element | string, at?: { x: number; y: number }): Promise<boolean> => {
      if (scanning) return false;
      const source = typeof given !== 'string' ? given : [...document.querySelectorAll('img')].find((image) => (image.currentSrc || image.src) === given);
      if (source === undefined) {
        if (typeof given === 'string') say('ocr.frame');
        return false;
      }
      // Esc, a reload or another visit left the text of this picture in place: it needs no new picture of the tab.
      const held = heldFor(source);
      if (held !== undefined) return reopen(source, held, at);
      if (empty(source)) {
        tell(source, 'none', [t('ocr.none')], BIRD_MS);
        return false;
      }
      return readImages([source], typeof given === 'string' || at === undefined ? 'key' : 'click', at);
  };

  addEventListener('mousedown', (event) => {
    if (!event.isTrusted || event.detail > 1) return;
    pressed = layers.length > 0 || used ? imageAt(event.clientX, event.clientY) : null;
    pictured = pressed === null ? null : keyOf(pressed);
  }, true);
  const asked = (x: number, y: number): Element | null => {
    if (pressed === null || scanning || imageAt(x, y) !== pressed || keyOf(pressed) !== pictured || reading.has(pressed)) return null;
    const layer = heldFor(pressed);
    const held = layer === undefined ? null : layer.live ? 'open' : !layer.covered && wordAt(layer, x, y) !== -1 ? 'word' : 'blank';
    const over = document.elementsFromPoint(x, y).find((element) => !ours(element)) ?? pressed;
    return asksToRead({ held, used, empty: empty(pressed), bare: bareImageAt(x, y) === pressed, cursor: getComputedStyle(over).cursor }) ? pressed : null;
  };

  const clear = (): void => {
    toast?.hide();
    bird.hide();
    choose(null);
    for (const image of [...reading.keys()]) stop(image);
    for (const layer of [...layers]) drop(layer);
    ui.clear();
    known.clear();
    armed = false;
    used = false;
  };
  onEnd(clear);
  return {
    asked,
    scan,
    press(image, at) {
      armed = true;
      if (at !== null) ui.ack(at.x, at.y);
      if (image !== null) {
        if (reading.has(image) || scanning) return;
        void scan(image);
        return;
      }
      const found = onScreen();
      stage.saying('chip');
      if (found.length > 0) {
        stage.opening('imageDot');
        const until = Date.now() + DOTS_MS;
        for (const one of found) ui.set(one, { kind: 'dot', until });
        ui.chip(at, t('ocr.unreadTitle', { count: found.length }), t('ocr.unread'),
          found.length > 1 ? { label: t('ocr.readAll', { count: found.length }), run: () => void readImages(found.filter((one) => one.isConnected && unread(one)), 'click') } : null, DOTS_MS);
        return;
      }
      const anyRead = layers.some((layer) => layer.source.isConnected && layer.live);
      ui.chip(at, t('ocr.nothingTitle'), t(anyRead ? 'ocr.nothingRead' : 'ocr.nothing'), null, NOTHING_MS);
    },
    restore(kept) {
      const images = [...document.querySelectorAll('img')];
      const styled = [...document.querySelectorAll('[style*="url("]')];
      for (const [key, { lookups, text, tones = [] }] of Object.entries(kept)) {
        for (const id of lookups) known.set(id, key);
        const source = images.find((image) => (image.currentSrc || image.src) === key) ?? styled.find((element) => keyOf(element) === key);
        if (source !== undefined && !layers.some((layer) => layer.source === source)) lay(source, key, { text, tones }, false, null);
      }
      place();
    },
    selected() {
      if (chosen === null || !chosen.layer.element.isConnected) return null;
      const first = chosen.layer.words[chosen.from]!.span.firstChild as Text;
      const last = chosen.layer.words[chosen.to]!.span.firstChild as Text;
      const range = document.createRange();
      range.setStart(first, lettersOf(first.data).start);
      range.setEnd(last, lettersOf(last.data).end);
      return range;
    },
    paint(sets) {
      for (const layer of layers) for (const { span } of layer.words) span.classList.remove(...MARK_CLASSES.filter((name) => name !== CHOSEN));
      for (const [name, ranges] of Object.entries(sets)) {
        for (const range of ranges) {
          const layer = layerOf(range);
          for (const { span } of layer?.words ?? []) if (range.intersectsNode(span)) span.classList.add(name);
        }
      }
    },
    patch(capture, range) {
      const layer = layerOf(range);
      if (layer === undefined) return capture;
      const own = indexText(layer.element);
      const start = offsetOf(own, range.startContainer, range.startOffset) ?? 0;
      const end = offsetOf(own, range.endContainer, range.endOffset) ?? start;
      const page = layer.source.isConnected ? besideOf(layer.source, document.body) : { before: '', after: '' };
      const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();
      return {
        ...capture,
        context: {
          ...capture.context,
          before: squash(`${page.before}\n${own.text.slice(0, start)}`).slice(-LIMITS.neighbor),
          after: squash(`${own.text.slice(end)}\n${page.after}`).slice(0, LIMITS.neighbor),
        },
      };
    },
    kept(lookupId, range) {
      const layer = layerOf(range);
      if (layer === undefined) return;
      known.set(lookupId, layer.key ?? '');
      if (layer.key !== null) host.ask({ type: 'ocr_keep', page: host.page(), layer: layer.key, lookupId, read: { text: layer.text, tones: layer.tones } }).catch(() => {});
    },
    lookups: () => [...known.keys()],
    pictures,
    off() {
      toast?.hide();
      if (closeFrames()) return true;
      bird.hide();
      return ui.quiet();
    },
    clear,
  };
}
