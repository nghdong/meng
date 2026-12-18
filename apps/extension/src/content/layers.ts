import type { Capture, LookupId, PageKey } from '@meng/domain';
import { LIMITS } from '@meng/domain';
import type { Locale, MessageKey } from '@meng/ui/i18n';
import { altShortcut, translator } from '@meng/ui/i18n';
import { PAGE_STYLE } from '@meng/ui/themes';
import type { ContentRequest, OcrBox, OcrLayers, OcrTarget, OcrText } from '../protocol.ts';
import type { TextIndex } from './surface.ts';
import { indexText, offsetOf } from './surface.ts';
import type { Elsewhere } from './marks.ts';
import { markCss } from './marks.ts';
import { ROOT, foreignAt, keyOf, lettersOf, ours, textIn } from './images.ts';
import type { BirdMood } from './bird.ts';
import { createBird } from './bird.ts';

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
  page(): PageKey;
  index(): TextIndex;
  /** The shadow root that holds the layers, for the surface to index. */
  adopt(root: ShadowRoot): void;
  /** The text of the layers changed: the page's observer cannot see it. */
  changed(): void;
}
export interface Layers {
  /** Whether Alt+M or a double click would act on this image: it has no live layer, or it shows another picture since. */
  fresh(element: Element): boolean;
  /** Reads one image, given as the element under the pointer (Alt+M, a double click) or as its address (the image menu), and lays its text over it. An image
   *  whose text Meng already holds, from this visit or an earlier one, is not read again: its layer only comes back to life. With `at`, the point of a double
   *  click, the word there is picked once the text is in place; the answer is whether one was. */
  scan(source: Element | string, at?: { x: number; y: number }): Promise<boolean>;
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
  /** Esc with nothing else open: the layers let the pointer through again, until the next Alt+M or double click on an image. */
  off(): void;
  /** The page moved to another address: its layers go. */
  clear(): void;
}

const TOAST_MS = 5_000;
const BIRD_MS = 4_000;
const HINT_MS = 8_000;
const FONT = 'Arial, Helvetica, sans-serif';

interface Layer { source: Element; key: string | null; text: OcrText; element: HTMLDivElement; words: Array<{ span: HTMLSpanElement; box: OcrBox; text: string }>; size: string }

/** Whether the page's own text is drawn at a point, in the elements under the point down to the image. */
function textAt(source: Element, x: number, y: number): boolean {
  for (const element of document.elementsFromPoint(x, y)) {
    if (ours(element)) continue;
    if (textIn(element, x, y)) return true;
    if (element === source || element.contains(source)) return false;
  }
  return false;
}
/** Words of the image that the page's own text covers, such as a headline set over a banner, are left out: the page's text is already there to select.
 *  So are words under a frame: what a frame draws is not the image's. */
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
  const read = new WeakMap<Element, string | null>();
  let holder: HTMLElement | null = null;
  let root: ShadowRoot | null = null;
  let scanning = false;
  let active = false;

  const rootOf = (): ShadowRoot => {
    if (holder !== null && root !== null) {
      if (!holder.isConnected) document.body.append(holder);
      return root;
    }
    holder = document.createElement(ROOT);
    holder.setAttribute('aria-hidden', 'true');
    holder.style.cssText = 'all: initial; position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 2147483000; pointer-events: none;';
    root = holder.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(SHEET);
    root.adoptedStyleSheets = [sheet];
    root.addEventListener('mousedown', (event) => pick(event as MouseEvent));
    host.adopt(root);
    document.body.append(holder);
    return root;
  };
  /** Positions every layer on its image, all reads before all writes. A word's font fills its box's height, and is stretched to its box's width. */
  const place = (): void => {
    if (layers.length === 0) return;
    rootOf();
    const origin = holder!.getBoundingClientRect();
    const rects = layers.map((layer) => (layer.source.isConnected ? layer.source.getBoundingClientRect() : null));
    layers.forEach((layer, at) => {
      const rect = rects[at];
      const shown = rect !== null && rect !== undefined && rect.width > 0 && rect.height > 0;
      layer.element.style.display = shown ? 'block' : 'none';
      if (!shown) return;
      layer.element.style.left = `${rect.left - origin.left}px`;
      layer.element.style.top = `${rect.top - origin.top}px`;
      layer.element.style.width = `${rect.width}px`;
      layer.element.style.height = `${rect.height}px`;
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
          + ` user-select: none; -webkit-user-select: none; cursor: text; pointer-events: ${layer.element.dataset.active === '' ? 'auto' : 'none'};`;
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
  setInterval(later, 1_000);

  const drop = (layer: Layer): void => {
    if (chosen?.layer === layer) choose(null);
    layer.element.remove();
    layers.splice(layers.indexOf(layer), 1);
    host.changed();
  };
  const lay = (source: Element, key: string | null, text: OcrText, live: boolean): void => {
    const old = layers.find((one) => one.source === source);
    if (old !== undefined) drop(old);
    if (text.length === 0) return;
    const element = document.createElement('div');
    element.style.cssText = 'all: initial; position: absolute; display: block; pointer-events: none;';
    if (live) element.dataset.active = '';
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
    layers.push({ source, key, text, element, words, size: '' });
    host.changed();
  };
  const activate = (live: boolean): void => {
    active = live;
    for (const layer of layers) {
      if (live) layer.element.dataset.active = '';
      else delete layer.element.dataset.active;
      layer.size = '';
    }
    place();
  };

  let toast: { show(key: MessageKey, count?: number, ms?: number): void; hide(): void } | null = null;
  const say = (key: MessageKey, count?: number, ms = TOAST_MS): void => {
    toast ??= makeToast();
    toast.show(key, count, ms);
  };
  const flash = (layer: Layer | undefined): void => {
    if (layer === undefined) return;
    for (const { span } of layer.words) span.classList.add(FLASH);
    setTimeout(() => { for (const { span } of layer.words) span.classList.remove(FLASH); }, FLASH_MS);
  };
  const bird = createBird();
  /** The bird says it on the image: the reader is looking there, not at the foot of the window. */
  const tell = (image: Element, mood: BirdMood, key: MessageKey, count?: number): void => {
    const t = translator(host.locale());
    const lines = [t(key, { key: altShortcut('M'), ...(count === undefined ? {} : { count }) })];
    if (mood === 'reading') lines.push(t('ocr.private'));
    bird.show(image, mood, lines, mood === 'reading' ? undefined : mood === 'hint' ? HINT_MS : BIRD_MS);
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
    const shadow = holder.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`.t { position: fixed; z-index: 2147483647; left: 50%; bottom: 24px; transform: translateX(-50%); box-sizing: border-box; max-width: min(520px, calc(100vw - 32px));
      padding: 10px 14px; border: 1px solid ${PAGE_STYLE.border}; border-radius: ${PAGE_STYLE.radius}; background: ${PAGE_STYLE.background}; color: ${PAGE_STYLE.foreground};
      font: 14px/20px ${PAGE_STYLE.font}; box-shadow: ${PAGE_STYLE.shadow}; pointer-events: none; }
      .t[hidden] { display: none; }`);
    shadow.adoptedStyleSheets = [sheet];
    const box = document.createElement('div');
    box.className = 't';
    box.setAttribute('role', 'status');
    box.hidden = true;
    shadow.append(box);
    let timer: ReturnType<typeof setTimeout> | null = null;
    // The reader acting on the page, a double click on a word included, has read the notice.
    addEventListener('mousedown', (event) => { if (event.isTrusted && !box.hidden && scanning === false) box.hidden = true; }, true);
    return {
      show(key, count, ms) {
        if (!holder.isConnected) document.documentElement.append(holder);
        box.textContent = translator(host.locale())(key, { key: altShortcut('M'), ...(count === undefined ? {} : { count }) });
        box.hidden = false;
        if (timer !== null) clearTimeout(timer);
        timer = ms === undefined ? null : setTimeout(() => { box.hidden = true; }, ms);
      },
      hide() {
        box.hidden = true;
      },
    };
  };

  /** The words the reader picked, from `from` to `to` in one layer, and the drag that picks them. */
  let chosen: { layer: Layer; from: number; to: number } | null = null;
  let dragging: { layer: Layer; at: number; boxes: DOMRect[] } | null = null;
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
  /** A press on a word of a layer: a double click picks the word, a triple click its paragraph, a drag the words it crosses. */
  function pick(event: MouseEvent): void {
    if (!event.isTrusted || event.button !== 0 || !(event.target instanceof HTMLSpanElement)) return;
    const span = event.target;
    const layer = layers.find((one) => one.element.contains(span));
    const at = layer?.words.findIndex((word) => word.span === span) ?? -1;
    if (layer === undefined || at === -1) return;
    dragging = null;
    if (event.detail === 2) return choose({ layer, from: at, to: at });
    if (event.detail >= 3) {
      const own = layer.words.map((word, index) => (word.span.parentElement === span.parentElement ? index : -1)).filter((index) => index !== -1);
      return choose({ layer, from: own[0]!, to: own.at(-1)! });
    }
    choose(null);
    dragging = { layer, at, boxes: layer.words.map((word) => word.span.getBoundingClientRect()) };
  }
  addEventListener('mousedown', (event) => { if (event.isTrusted && (holder === null || event.target !== holder)) choose(null); }, true);
  addEventListener('mousemove', (event) => {
    if (dragging === null || !event.isTrusted) return;
    if ((event.buttons & 1) === 0) {
      dragging = null;
      return;
    }
    const at = nearest(dragging.boxes, event.clientX, event.clientY);
    choose({ layer: dragging.layer, from: Math.min(dragging.at, at), to: Math.max(dragging.at, at) });
  }, { capture: true, passive: true });
  addEventListener('mouseup', () => { dragging = null; }, true);

  /** The layer that holds the text of the picture an image shows now, live or not. A canvas or a video has no address to tell its next picture by. */
  const heldFor = (element: Element): Layer | undefined => layers.find((one) => one.source === element && one.key !== null && one.key === keyOf(element));
  const fresh = (element: Element): boolean => !layers.some((one) => one.source === element && one.element.dataset.active === '' && one.key === keyOf(element));
  const layerOf = (range: Range): Layer | undefined => layers.find((one) => one.element.contains(range.startContainer));
  return {
    fresh: (element) => !scanning && fresh(element),
    async scan(given, at) {
      if (scanning) return false;
      const sources = typeof given !== 'string'
        ? (fresh(given) ? [given] : [])
        : [...document.querySelectorAll('img')].filter((image) => (image.currentSrc || image.src) === given).slice(0, 1);
      if (sources.length === 0) {
        if (typeof given === 'string') say('ocr.frame');
        return false;
      }
      // Esc, a reload or another visit left the text of this picture in place: it needs no new picture of the tab.
      const held = heldFor(sources[0]!);
      if (held !== undefined) {
        activate(true);
        if (at === undefined) flash(held);
        return pickAt(held, at);
      }
      const key = keyOf(sources[0]!);
      if (key !== null && read.get(sources[0]!) === key) {
        tell(sources[0]!, 'none', 'ocr.none');
        return false;
      }
      scanning = true;
      toast?.hide();
      bird.hide();
      try {
        const targets: OcrTarget[] = sources.map((source) => {
          const rect = source.getBoundingClientRect();
          return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
        });
        try {
          await host.ask(at === undefined ? { type: 'ocr_capture' } : { type: 'ocr_capture', by: 'click' });
        } catch {
          // Chrome lets a double click take a picture only once Alt+M or the image menu opened the page to Meng.
          tell(sources[0]!, 'hint', at === undefined ? 'ocr.blocked' : 'ocr.hint');
          return false;
        }
        // Only now that the picture is taken: the bird and its veil must not be read with the image.
        tell(sources[0]!, 'reading', 'ocr.reading');
        let texts: OcrText[];
        try {
          texts = await host.ask<OcrText[]>({ type: 'ocr_read', width: innerWidth, targets });
        } catch {
          tell(sources[0]!, 'failed', 'ocr.failed');
          return false;
        }
        let count = 0;
        sources.forEach((source, index) => {
          read.set(source, keyOf(source));
          const text = uncovered(source, texts[index] ?? []);
          count += text.flat().reduce((sum, line) => sum + line.words.length, 0);
          lay(source, keyOf(source), text, true);
        });
        activate(true);
        flash(heldFor(sources[0]!));
        tell(sources[0]!, count === 0 ? 'none' : 'done', count === 0 ? 'ocr.none' : 'ocr.done', count);
        return pickAt(heldFor(sources[0]!), at);
      } finally {
        scanning = false;
      }
    },
    restore(kept) {
      const images = [...document.querySelectorAll('img')];
      const styled = [...document.querySelectorAll('[style*="url("]')];
      for (const [key, { lookups, text }] of Object.entries(kept)) {
        for (const id of lookups) known.set(id, key);
        const source = images.find((image) => (image.currentSrc || image.src) === key) ?? styled.find((element) => keyOf(element) === key);
        if (source !== undefined && !layers.some((layer) => layer.source === source)) lay(source, key, text, false);
      }
      activate(active);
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
      let pageBefore = '';
      let pageAfter = '';
      if (layer.source.isConnected && layer.source.parentNode !== null) {
        const all = host.index();
        const at = offsetOf(all, layer.source.parentNode, [...layer.source.parentNode.childNodes].indexOf(layer.source as ChildNode)) ?? 0;
        pageBefore = all.text.slice(Math.max(0, at - LIMITS.neighbor), at);
        pageAfter = all.text.slice(at, at + LIMITS.neighbor);
      }
      const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();
      return {
        ...capture,
        context: {
          ...capture.context,
          before: squash(`${pageBefore}\n${own.text.slice(0, start)}`).slice(-LIMITS.neighbor),
          after: squash(`${own.text.slice(end)}\n${pageAfter}`).slice(0, LIMITS.neighbor),
        },
      };
    },
    kept(lookupId, range) {
      const layer = layerOf(range);
      if (layer === undefined) return;
      known.set(lookupId, layer.key ?? '');
      if (layer.key !== null) host.ask({ type: 'ocr_keep', page: host.page(), layer: layer.key, lookupId, text: layer.text }).catch(() => {});
    },
    lookups: () => [...known.keys()],
    off() {
      toast?.hide();
      bird.hide();
      choose(null);
      if (active) activate(false);
    },
    clear() {
      toast?.hide();
      bird.hide();
      choose(null);
      for (const layer of [...layers]) drop(layer);
      known.clear();
      active = false;
    },
  };
}
