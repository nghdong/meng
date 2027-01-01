import type { PageStyle } from '@meng/ui/themes';
import { NIGHT_STYLE, PAGE_STYLE, VIDEO_STYLE } from '@meng/ui/themes';
import { floatOf, mount } from './float.ts';
import { inPlayer, ours } from './images.ts';
import { onEnd } from './life.ts';
import type { PicturesAt, ToneBox } from './tone.ts';
import { toneBehind } from './tone.ts';

/** What Meng shows on one image: reading it, its text ready to pick (`fresh`: just read, so its bar opens by itself for a moment), or a red dot on an image it
 *  can read, until a time or while the pointer is on the image. `rest` marks an image read only in part whose other part now shows: a red dot to read the rest
 *  sits at the edge of the part read, a fraction of the image's height. */
export type Mark =
  | { kind: 'reading' }
  | { kind: 'ready'; count: number; partial: boolean; fresh: boolean; rest?: number }
  | { kind: 'dot'; until: number | 'hover' };

export interface ReadingTexts {
  busy: string;
  stop: string;
  words(count: number): string;
  partial: string;
  finish: string;
  readThis: string;
  readRest: string;
}
export interface ReadingHost {
  texts(): ReadingTexts;
  /** Thôi on an image being read. */
  stop(image: Element): void;
  /** Xong on a reading frame. */
  done(image: Element): void;
  /** A click on an image's red dot. */
  read(image: Element): void;
  /** Whether the reader has words of this image picked: its frame stays bright. */
  picking(image: Element): boolean;
  /** The page drew something over a framed image, such as its lightbox, or took it away: what else Meng shows on that image hides with the frame. */
  covered(image: Element, covered: boolean): void;
  /** The images read, at a point, and whether each is light or dark there. */
  pictures: PicturesAt;
}
export interface ReadingUi {
  set(image: Element, mark: Mark | null): void;
  get(image: Element): Mark | null;
  images(): Element[];
  /** A note at the pointer, or at the top right of the window with no pointer on the page, until `ms` pass, a press elsewhere, or Esc. */
  chip(at: { x: number; y: number } | null, title: string, text: string, button: { label: string; run(): void } | null, ms: number): void;
  /** Takes away the note and the dots: what Esc closes once no frame is open. The answer is whether the note was shown: a dot alone, such as the one of an
   *  image under the pointer, leaves that Esc to the page, whose lightbox it may close. */
  quiet(): boolean;
  /** Whether a red dot shows on an image, from Alt+M or the pointer. */
  dotted(): boolean;
  /** Whether the note shows, and takes it away. */
  chipShown(): boolean;
  hush(): void;
  /** The red M at the pointer that answers Alt+M at once, whatever comes next. The pointer is taken to rest there until it moves. */
  ack(x: number, y: number): void;
  /** Hides everything for a moment, or shows it again: nothing of Meng's may be in a picture of the tab. */
  veil(hidden: boolean): void;
  /** Takes everything away, as when the page moves to another address. */
  clear(): void;
}

/** The bar of a frame stays open this long after its image is read, and closes this long after the pointer leaves it. */
export const FRESH_MS = 2_600;
const LEAVE_MS = 380;
/** The M sits this far inside the top right corner of the image, the bar's edge 5 px from it: text in images starts at the top left, and the chim Lạc stands
 *  at the bottom left, or in a video player at the top left, off its controls. Nothing of a frame sits outside its image, so no text of the page is covered. */
const PIN = 5;
const TAB = 30;
const CHIP = { width: 292, height: 150, gap: 14 };

type Spot = { left: number; top: number };
type Box = { left: number; top: number; right: number; bottom: number };
/** Room kept between the note and a red dot, so the dot's ring and its glow stay in sight. */
const DOT_ROOM = 6;
/** Where the note of `size` goes, inside a window of `view`: beside the pointer `at` (below and to its right, else to its left, else above), or, with no
 *  pointer, in a corner of the window (top right first). The first of those places that covers none of the red `dots` wins: the note tells the reader to
 *  press them. When every place covers one, the first place stays. */
export function chipSpot(at: { x: number; y: number } | null, size: { width: number; height: number }, view: { width: number; height: number }, dots: Box[]): Spot {
  const fit = (left: number, top: number): Spot => ({
    left: Math.max(8, Math.min(left, view.width - size.width - 8)),
    top: Math.max(8, Math.min(top, view.height - size.height - 8)),
  });
  const { gap } = CHIP;
  const spots = at === null
    ? [fit(view.width - size.width - 16, 16), fit(view.width - size.width - 16, view.height), fit(16, 16), fit(16, view.height)]
    : [
        fit(at.x + gap, at.y + gap + 4),
        fit(at.x - gap - size.width, at.y + gap + 4),
        fit(at.x + gap, at.y - gap - size.height),
        fit(at.x - gap - size.width, at.y - gap - size.height),
      ];
  const covers = (spot: Spot): boolean => dots.some((dot) => dot.right + DOT_ROOM > spot.left && dot.left - DOT_ROOM < spot.left + size.width
    && dot.bottom + DOT_ROOM > spot.top && dot.top - DOT_ROOM < spot.top + size.height);
  return spots.find((spot) => !covers(spot)) ?? spots[0]!;
}

/** The colours a frame, a dot or the chim Lạc's words wear, as custom properties: the page's paper on the shadow root, and on each part that sits elsewhere
 *  its own, as the card does: `NIGHT_STYLE` on a dark page (`.night`), the player's dark inside a video player (`.video`). Each bar, dot and note dresses on its
 *  own, so a dark photo at the head of an article and a light figure in its text each get theirs. */
export const wear = (style: PageStyle): string => [
  `--bg: ${style.background}`, `--fg: ${style.foreground}`, `--line: ${style.border}`, `--hover: ${style.hover}`, `--muted: ${style.muted}`,
  `--muted-hover: ${style.mutedHover}`, `--soft: ${style.mutedForeground}`, `--faint: ${style.faintForeground}`, `--shadow: ${style.shadow}`,
  `--backdrop: ${style.backdrop}`,
].join('; ');

const SHEET = `
:host { all: initial; ${wear(PAGE_STYLE)} }
.night { ${wear(NIGHT_STYLE)} }
.video { ${wear(VIDEO_STYLE)} }
* { box-sizing: border-box; }
button { all: unset; box-sizing: border-box; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }
.ring { position: fixed; pointer-events: none; border-radius: 5px; box-shadow: 0 0 0 2px #fff, 0 0 0 3px rgba(20, 20, 22, 0.62), 0 10px 30px rgba(20, 20, 22, 0.2);
  animation: meng-in 180ms ease-out; transition: box-shadow 220ms ease-out; }
.ring.rest { box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.92), 0 0 0 2px rgba(20, 20, 22, 0.3), 0 0 0 rgba(20, 20, 22, 0); }
.tab, .label { position: fixed; translate: -100% 0; display: flex; flex-direction: row-reverse; align-items: center; height: ${TAB}px; border: 1px solid var(--line);
  border-radius: ${PAGE_STYLE.controlRadius}; background: var(--bg); box-shadow: var(--shadow); color: var(--fg);
  backdrop-filter: var(--backdrop); font: 550 13px/1 ${PAGE_STYLE.font}; white-space: nowrap; animation: meng-in 180ms ease-out; }
.tab { gap: 8px; padding: 0 5px 0 10px; }
.label { gap: 7px; padding: 0 9px 0 11px; transition: background-color 160ms ease-out, scale 160ms ease-out; }
.label:hover { background: var(--hover); }
.tab.min, .label.min, .label.min:hover { width: ${TAB}px; padding: 0; gap: 0; justify-content: center; border-color: transparent; background: none; box-shadow: none; }
.tab.min > :not(.m), .label.min > :not(.dot) { display: none; }
.m { flex: none; display: inline-grid; place-items: center; width: 18px; height: 18px; border-radius: 5px; background: ${PAGE_STYLE.primary}; color: ${PAGE_STYLE.primaryForeground};
  font: 800 10px/1 ${PAGE_STYLE.font}; }
.tab.min .m { box-shadow: 0 0 0 1.5px #fff, 0 1px 5px rgba(20, 20, 22, 0.32); }
.tab.busy .m { animation: meng-busy 1s ease-in-out infinite; }
.tab b { font-weight: 650; }
.tab .mu { color: var(--faint); }
.x { display: inline-flex; align-items: center; gap: 6px; height: 22px; padding: 0 7px; border-radius: 6px; background: var(--muted);
  font: 550 12px/1 ${PAGE_STYLE.font}; transition: background-color 160ms ease-out, scale 160ms ease-out; }
.x:hover { background: var(--muted-hover); }
.label:active, .x:active, .chip button:active { scale: .97; }
.kc { padding: 0 4px; border: 1px solid var(--line); border-radius: 4px; background: var(--bg); font: 550 10px/13px ${PAGE_STYLE.font}; }
.dot { flex: none; width: 10px; height: 10px; border-radius: 50%; background: ${PAGE_STYLE.primary}; box-shadow: 0 0 0 1.5px #fff, 0 0 0 2.5px rgba(20, 20, 22, 0.12); }
.label.min .dot { box-shadow: 0 0 0 1.5px #fff, 0 1px 5px rgba(20, 20, 22, 0.32); animation: meng-pulse 1.1s ease-out 2; }
.chip { position: fixed; width: ${CHIP.width}px; padding: 10px 12px 11px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg);
  box-shadow: var(--shadow); color: var(--fg); font: 13.5px/19px ${PAGE_STYLE.font}; animation: meng-up 180ms ease-out; }
.chip b { display: block; font-weight: 650; }
.chip span { color: var(--soft); }
.chip button { display: inline-flex; align-items: center; height: 28px; margin-top: 8px; padding: 0 11px; border-radius: ${PAGE_STYLE.controlRadius}; background: var(--muted);
  font: 550 13px/1 ${PAGE_STYLE.font}; transition: background-color 160ms ease-out, scale 160ms ease-out; }
.chip button:hover { background: var(--muted-hover); }
.ack { position: fixed; width: 10px; height: 10px; margin: -5px 0 0 -5px; border-radius: 50%; background: ${PAGE_STYLE.primary}; box-shadow: 0 0 0 1.5px #fff;
  pointer-events: none; animation: meng-ackout 800ms ease-out forwards; }
.ack::after { content: ''; position: absolute; inset: -3px; border-radius: 50%; border: 2px solid ${PAGE_STYLE.primary}; animation: meng-ring 650ms ease-out forwards; }
[hidden] { display: none !important; }
@keyframes meng-in { from { opacity: 0; } }
@keyframes meng-up { from { opacity: 0; translate: 0 4px; } }
@keyframes meng-busy { 50% { opacity: 0.5; } }
@keyframes meng-pulse { from { box-shadow: 0 0 0 1.5px #fff, 0 0 0 2px rgba(198, 42, 26, 0.55); } to { box-shadow: 0 0 0 1.5px #fff, 0 0 0 10px rgba(198, 42, 26, 0); } }
@keyframes meng-ring { to { inset: -18px; opacity: 0; } }
@keyframes meng-ackout { 0%, 75% { opacity: 1; } 100% { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .ring, .tab, .label, .label .dot, .tab .m, .chip { animation: none !important; }
  .ring { transition: none; }
  .ack { animation: meng-ackout 800ms steps(1, end) forwards; }
  .ack::after { animation: none; inset: -9px; opacity: 0.45; }
}`;

/** The page sees none of these presses: inside its frame an image is Meng's, and a site that closes its lightbox on a click outside the picture must not see
 *  a click on Meng's bar as one. */
const STOPPED = ['click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'contextmenu'];

interface Item {
  image: Element; mark: Mark; ring: HTMLDivElement | null; tab: HTMLDivElement | null; label: HTMLButtonElement | null; openUntil: number; over: boolean;
  leaving: ReturnType<typeof setTimeout> | null; covered: boolean; night: boolean;
}

/** The reading frames, red dots and notes Meng draws over images, in a closed shadow root of their own: a ring around each image Meng reads, with one red M
 *  inside its top right corner, which opens into the count of words and Xong only under the pointer (Đông, 18/12/2026: show little, more on the way). */
export function createReadingUi(host: ReadingHost): ReadingUi {
  const holder = document.createElement('meng-root');
  holder.dataset.mengRoot = 'reading';
  // One step under the card: a card opened over a frame covers it whole, whichever of the two came first on the page (`stage.ts`, rule 8).
  holder.style.cssText = 'all: initial; position: fixed; left: 0; top: 0; width: 0; height: 0; overflow: visible; z-index: 2147483646; display: block;';
  const root = holder.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(SHEET);
  root.adoptedStyleSheets = [sheet];
  /** A frame and a note are guests on the page, so they dress for it when they come: dark on a dark page. On a picture not read yet
   *  mostly the colour of the page's text decides; once it is read, the picture does. */
  const dark = (box: ToneBox, near: Element | null, pictures?: PicturesAt): boolean => toneBehind(box, near, pictures).tone === 'dark';
  const actions = new WeakMap<Element, () => void>();
  // Meng's own presses stop at the window, before any listener of the page, even one that listens while the press goes down: a click runs its button here.
  for (const type of STOPPED) {
    addEventListener(type, (event) => {
      if (event.target !== holder) return;
      event.stopImmediatePropagation();
      if (type !== 'click' || !event.isTrusted) return;
      const { clientX, clientY, detail } = event as MouseEvent;
      const at = detail === 0 ? root.activeElement : root.elementsFromPoint(clientX, clientY).find((element) => element.closest('button') !== null)?.closest('button');
      const run = at === null || at === undefined ? undefined : actions.get(at.closest('button') ?? at);
      run?.();
    }, true);
  }
  const items = new Map<Element, Item>();
  let chip: { element: HTMLDivElement; at: { x: number; y: number } | null; timer: ReturnType<typeof setTimeout> } | null = null;
  /** The note sits beside the pointer, inside the window, which shrinks when the side panel opens, and off the red dots it speaks of (`chipSpot`). */
  const placeChip = (): void => {
    if (chip === null) return;
    const { at, element } = chip;
    const view = { width: document.documentElement.clientWidth || innerWidth, height: innerHeight };
    const size = { width: element.offsetWidth || CHIP.width, height: element.offsetHeight || CHIP.height };
    const dots = [...items.values()].flatMap((item) => (item.mark.kind === 'dot' && item.label !== null ? [item.label.getBoundingClientRect()] : []));
    const spot = chipSpot(at, size, view, dots);
    Object.assign(element.style, { left: `${spot.left}px`, top: `${spot.top}px` });
  };
  let pointer: { x: number; y: number } | null = null;

  const show = (near: Element | null): void => mount(holder, near);
  const remove = (item: Item): void => {
    item.ring?.remove();
    item.tab?.remove();
    item.label?.remove();
    if (item.leaving !== null) clearTimeout(item.leaving);
    items.delete(item.image);
    if (item.covered) host.covered(item.image, false);
  };
  const hover = (item: Item, over: boolean): void => {
    if (item.leaving !== null) clearTimeout(item.leaving);
    item.leaving = null;
    if (over) {
      item.over = true;
      draw(item);
      return;
    }
    item.leaving = setTimeout(() => {
      item.leaving = null;
      item.over = false;
      if (item.mark.kind === 'dot' && item.mark.until === 'hover' && !within(item)) remove(item);
      else draw(item);
    }, LEAVE_MS);
  };
  const button = (text: string, run: () => void, key?: string): HTMLButtonElement => {
    const made = document.createElement('button');
    made.className = 'x';
    made.type = 'button';
    made.append(text);
    if (key !== undefined) {
      const kc = document.createElement('span');
      kc.className = 'kc';
      kc.textContent = key;
      made.append(' ', kc);
    }
    actions.set(made, run);
    return made;
  };
  /** Builds the parts of one item for its mark, then places it. */
  const draw = (item: Item): void => {
    const { mark, image } = item;
    const t = host.texts();
    const framed = mark.kind !== 'dot';
    if (framed && item.ring === null) {
      item.ring = document.createElement('div');
      item.ring.className = 'ring';
      root.prepend(item.ring);
    }
    if (!framed) {
      item.ring?.remove();
      item.ring = null;
    }
    if (framed) {
      const rest = mark.kind === 'ready' ? mark.rest : undefined;
      if (rest === undefined) {
        item.label?.remove();
        item.label = null;
      } else {
        dotOf(item, true);
      }
      if (item.tab === null) {
        item.tab = document.createElement('div');
        item.tab.addEventListener('mouseenter', () => hover(item, true));
        item.tab.addEventListener('mouseleave', () => hover(item, false));
        root.append(item.tab);
      }
      const open = item.over || Date.now() < item.openUntil;
      item.tab.className = `tab${open ? '' : ' min'}${mark.kind === 'reading' ? ' busy' : ''}${inPlayer(image) ? ' video' : item.night ? ' night' : ''}`;
      const m = document.createElement('span');
      m.className = 'm';
      m.textContent = 'M';
      const parts: Node[] = [m];
      if (mark.kind === 'reading') {
        const busy = document.createElement('span');
        busy.textContent = t.busy;
        parts.push(button(t.stop, () => host.stop(image)), busy);
      } else {
        const count = document.createElement('span');
        const words = document.createElement('b');
        words.textContent = t.words(mark.count);
        count.append(words);
        if (mark.partial) {
          const note = document.createElement('span');
          note.className = 'mu';
          note.textContent = ` · ${t.partial}`;
          count.append(note);
        }
        parts.push(button(t.finish, () => host.done(image), 'Esc'), count);
      }
      item.tab.replaceChildren(...parts);
      item.tab.setAttribute('aria-label', mark.kind === 'reading' ? t.busy : t.words(mark.count));
    } else {
      item.tab?.remove();
      item.tab = null;
      dotOf(item, false);
    }
    place(item);
  };
  /** The red dot of an image not read yet, or of the part of one not read yet (`rest`), which opens into its words under the pointer. */
  const dotOf = (item: Item, rest: boolean): void => {
    const t = host.texts();
    if (item.label === null) {
      const label = document.createElement('button');
      label.type = 'button';
      label.addEventListener('mouseenter', () => {
        label.classList.remove('min');
        if (!rest) hover(item, true);
      });
      label.addEventListener('mouseleave', () => {
        label.classList.add('min');
        if (!rest) hover(item, false);
      });
      actions.set(label, () => host.read(item.image));
      item.label = label;
      root.append(label);
    }
    const text = rest ? t.readRest : t.readThis;
    item.label.className = `label${!rest && item.over ? '' : ' min'}${inPlayer(item.image) ? ' video' : item.night ? ' night' : ''}`;
    item.label.setAttribute('aria-label', text);
    const dot = document.createElement('span');
    dot.className = 'dot';
    const words = document.createElement('span');
    words.textContent = text;
    item.label.replaceChildren(dot, words);
  };

  /** Whether the page draws something else over the image at a point: its menu, its dialog, its lightbox. What belongs to the image's own card, such as a
   *  caption or a gradient laid on it, shares an ancestor with the image a few levels up, below `<body>`. */
  const coveredAt = (image: Element, x: number, y: number): boolean => {
    const top = document.elementsFromPoint(x, y).find((element) => !ours(element));
    if (top === undefined || top === image || image.contains(top) || top.contains(image)) return false;
    let near: Element | null = image.parentElement;
    for (let up = 0; up < 3 && near !== null && near !== document.body; up++, near = near.parentElement) if (near.contains(top)) return false;
    return true;
  };
  const within = (item: Item): boolean => {
    if (pointer === null || !item.image.isConnected) return false;
    const rect = item.image.getBoundingClientRect();
    return pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom;
  };
  /** Each part goes on its image's box, cut to the window: the M stays in the corner that shows. */
  const place = (item: Item): void => {
    const rect = item.image.isConnected ? item.image.getBoundingClientRect() : null;
    const box = rect === null ? null : { left: Math.max(rect.left, 0), top: Math.max(rect.top, 0), right: Math.min(rect.right, innerWidth), bottom: Math.min(rect.bottom, innerHeight) };
    const fits = rect !== null && box !== null && box.right - box.left >= TAB + PIN && box.bottom - box.top >= TAB + PIN;
    const covered = fits && coveredAt(item.image, Math.max(box.left, box.right - PIN - TAB / 2), box.top + PIN + TAB / 2);
    const shown = fits && !covered;
    if (covered !== item.covered && item.mark.kind !== 'dot') {
      item.covered = covered;
      host.covered(item.image, covered);
    }
    for (const part of [item.ring, item.tab, item.label]) if (part !== null) part.hidden = !shown;
    if (!shown || rect === null || box === null) return;
    if (item.ring !== null) {
      Object.assign(item.ring.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      item.ring.classList.toggle('rest', item.mark.kind === 'ready' && !item.over && !within(item) && Date.now() >= item.openUntil && !host.picking(item.image));
    }
    const pin = item.tab ?? item.label;
    if (pin !== null) Object.assign(pin.style, { left: `${box.right - PIN}px`, top: `${box.top + PIN}px` });
    if (item.tab !== null && item.label !== null && item.mark.kind === 'ready' && item.mark.rest !== undefined) {
      const edge = rect.top + item.mark.rest * rect.height - TAB / 2;
      const top = Math.min(Math.max(edge, box.top + PIN + TAB + 8), box.bottom - PIN - TAB);
      Object.assign(item.label.style, { left: `${box.right - PIN}px`, top: `${top}px` });
    }
  };
  /** A dialog the holder went into closed: the frames of the other images would close with it. */
  const rehome = (): void => {
    if (holder.parentElement === document.documentElement || floatOf(holder) !== null) return;
    show([...items.keys()].find((image) => floatOf(image) !== null) ?? null);
  };
  /** Dots run out and bars close on time, and the page may cover an image with no event Meng hears: checked twice a second, only while something shows. */
  let ticking: ReturnType<typeof setInterval> | null = null;
  onEnd(() => {
    holder.remove();
    if (ticking !== null) clearInterval(ticking);
  });
  const tick = (): void => {
    if (items.size > 0 || chip !== null) {
      ticking ??= setInterval(later, 500);
    } else if (ticking !== null) {
      clearInterval(ticking);
      ticking = null;
    }
  };
  let placing = false;
  const later = (): void => {
    tick();
    if (placing || items.size === 0) return;
    placing = true;
    requestAnimationFrame(() => {
      placing = false;
      rehome();
      const now = Date.now();
      for (const item of [...items.values()]) {
        const gone = item.mark.kind === 'dot' && !item.over && (item.mark.until === 'hover' ? !within(item) && item.leaving === null : now >= item.mark.until);
        if (!item.image.isConnected || gone) remove(item);
        else if (item.mark.kind === 'ready' && item.openUntil !== 0 && now >= item.openUntil && !item.over) {
          item.openUntil = 0;
          draw(item);
        } else place(item);
      }
    });
  };
  addEventListener('resize', () => {
    placeChip();
    later();
  }, { passive: true });
  document.addEventListener('scroll', later, { capture: true, passive: true });
  addEventListener('mousemove', (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    later();
  }, { capture: true, passive: true });
  document.documentElement.addEventListener('mouseleave', () => {
    pointer = null;
    later();
  });

  const hideChip = (): boolean => {
    if (chip === null) return false;
    clearTimeout(chip.timer);
    chip.element.remove();
    chip = null;
    return true;
  };
  addEventListener('mousedown', (event) => { if (event.isTrusted && event.target !== holder) hideChip(); }, true);

  return {
    set(image, mark) {
      const item = items.get(image);
      if (mark === null) {
        if (item !== undefined) remove(item);
        return;
      }
      show(image);
      const next: Item = item ?? {
        image, mark, ring: null, tab: null, label: null, openUntil: 0, over: false, leaving: null, covered: false, night: dark(image.getBoundingClientRect(), image, host.pictures),
      };
      if (mark.kind === 'ready' && next.mark.kind !== 'ready') next.night = dark(image.getBoundingClientRect(), image, host.pictures);
      next.mark = mark;
      if (mark.kind === 'ready' && mark.fresh) next.openUntil = Date.now() + FRESH_MS;
      if (mark.kind === 'reading') next.openUntil = 0;
      items.set(image, next);
      draw(next);
      tick();
    },
    get: (image) => items.get(image)?.mark ?? null,
    images: () => [...items.keys()],
    chip(at, title, text, action, ms) {
      hideChip();
      show(null);
      const element = document.createElement('div');
      element.className = 'chip';
      element.setAttribute('role', 'status');
      const bold = document.createElement('b');
      bold.textContent = title;
      const rest = document.createElement('span');
      rest.textContent = text;
      element.append(bold, rest);
      if (action !== null) {
        const go = document.createElement('button');
        go.type = 'button';
        go.textContent = action.label;
        actions.set(go, () => {
          hideChip();
          action.run();
        });
        const line = document.createElement('div');
        line.append(go);
        element.append(line);
      }
      root.append(element);
      chip = { element, at, timer: setTimeout(hideChip, ms) };
      placeChip();
      element.classList.toggle('night', dark(element.getBoundingClientRect(), at === null ? null : document.elementFromPoint(at.x, at.y)));
      tick();
    },
    quiet() {
      const dots = [...items.values()].filter((item) => item.mark.kind === 'dot');
      for (const item of dots) remove(item);
      return hideChip();
    },
    dotted: () => [...items.values()].some((item) => item.mark.kind === 'dot'),
    chipShown: () => chip !== null,
    hush: () => { hideChip(); },
    ack(x, y) {
      pointer = { x, y };
      show(null);
      const ack = document.createElement('div');
      ack.className = 'ack';
      Object.assign(ack.style, { left: `${x}px`, top: `${y}px` });
      root.append(ack);
      setTimeout(() => ack.remove(), 820);
    },
    veil(hidden) {
      holder.style.visibility = hidden ? 'hidden' : 'visible';
    },
    clear() {
      for (const item of [...items.values()]) remove(item);
      hideChip();
    },
  };
}
