import happySvg from '@meng/ui/assets/mascot/chim-lac-happy.svg?raw';
import normalSvg from '@meng/ui/assets/mascot/chim-lac-normal.svg?raw';
import thinkSvg from '@meng/ui/assets/mascot/chim-lac-think.svg?raw';
import { NIGHT_STYLE, PAGE_STYLE, VIDEO_STYLE } from '@meng/ui/themes';
import { mount } from './float.ts';
import { inPlayer } from './images.ts';
import { wear } from './reading.ts';
import { toneBehind } from './tone.ts';

/** What the bird says about one image: reading it, done, nothing found, a failure, or how to start. */
export type BirdMood = 'reading' | 'done' | 'none' | 'failed' | 'hint';
export interface Bird {
  /** Shows the bird on the image with its words, for `ms`, or until hidden while `reading`, when the image also gets a veil. A press anywhere sends away a
   *  bird that is not reading. */
  show(image: Element, mood: BirdMood, lines: readonly string[], ms?: number): void;
  /** `now`: gone at once, with no fade, as before a picture of the tab is taken. */
  hide(now?: boolean): void;
  /** Whether the bird is saying something: not while it only reads, which is the reading frame's own sign, not a notice. */
  speaking(): boolean;
  /** The page covers the image the bird stands on, as its lightbox does, or shows it again: the bird and its veil hide meanwhile. */
  cover(image: Element, covered: boolean): void;
}

const POSE: Record<BirdMood, string> = { reading: thinkSvg, done: happySvg, none: normalSvg, failed: normalSvg, hint: thinkSvg };
/** The smallest size the outline of the `m` pose files is drawn for (Đông, 18/12/2026: a smaller bird). */
const SIZE = 56;
const INSET = 12;
/** An image shorter than this has no room for the bird inside it: the bird stands under it. */
const ROOMY = 150;
const LEAVE_MS = 160;
const MAX_SAY = 300;
const MIN_SAY = 160;
/** In a player the bird stands at the top left, beside the reading frame's bar at the top right, which takes about this much room once open. */
const TAB_ROOM = 180;

/** The style blocks of the mascot files go to the shadow root's own sheet, so neither the page's CSP on inline styles nor its own rules reach them. Drawn
 *  inline, the files' media queries would read the page's width: the `data-size="m"` rules give the outline the size 56 pixels need. */
function poseOf(source: string): { svg: SVGElement; css: string } {
  const parsed = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement as unknown as SVGElement;
  const css = [...parsed.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n');
  for (const extra of parsed.querySelectorAll('style, metadata, title')) extra.remove();
  parsed.removeAttribute('role');
  parsed.removeAttribute('aria-label');
  parsed.setAttribute('aria-hidden', 'true');
  parsed.setAttribute('data-size', 'm');
  parsed.setAttribute('width', String(SIZE));
  parsed.setAttribute('height', String(SIZE));
  return { svg: parsed, css };
}

const SHEET = `
:host { all: initial; ${wear(PAGE_STYLE)} }
.night { ${wear(NIGHT_STYLE)} }
.video { ${wear(VIDEO_STYLE)} }
.veil { position: fixed; z-index: 2147482999; box-sizing: border-box; pointer-events: none; overflow: hidden; border-radius: 4px;
  background: rgba(20, 20, 22, 0.14); box-shadow: inset 0 0 0 2px rgba(255, 255, 255, 0.55); animation: meng-fade 180ms ease-out; }
.veil::after { content: ''; position: absolute; left: 0; right: 0; top: -18%; height: 18%; border-bottom: 2px solid rgba(255, 255, 255, 0.7);
  background: linear-gradient(180deg, rgba(255, 255, 255, 0), rgba(255, 255, 255, 0.16)); animation: meng-scan 1.8s ease-in-out infinite; }
.bird { position: fixed; z-index: 2147483000; translate: 0 -100%; display: flex; align-items: flex-end; gap: 6px; pointer-events: none; font: 13px/18px ${PAGE_STYLE.font};
  animation: meng-in 280ms cubic-bezier(0.2, 0.9, 0.3, 1.25); transform-origin: 24px 100%; }
.bird.top { translate: none; align-items: flex-start; }
.bird.top .say { margin: 10px 0 0; }
.bird.top .say::before { top: 12px; bottom: auto; }
.bird.leaving { opacity: 0; transform: translateY(8px); transition: opacity ${LEAVE_MS}ms ease-out, transform ${LEAVE_MS}ms ease-out; }
.bird svg { flex: none; filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.25)); }
.bird.reading svg { animation: meng-bob 1.4s ease-in-out infinite; }
.bird.done svg { animation: meng-hop 600ms ease-out 1; }
.say { position: relative; box-sizing: border-box; max-width: ${MAX_SAY}px; margin-bottom: 10px; padding: 7px 11px; border: 1px solid var(--line);
  border-radius: ${PAGE_STYLE.radius}; background: var(--bg); color: var(--fg); box-shadow: var(--shadow); backdrop-filter: var(--backdrop); }
.say::before { content: ''; position: absolute; left: -6px; bottom: 12px; width: 10px; height: 10px; background: var(--bg);
  border-left: 1px solid var(--line); border-bottom: 1px solid var(--line); transform: rotate(45deg); clip-path: polygon(0 0, 0 100%, 100% 100%); }
.say p { margin: 0; }
.say p + p { margin-top: 1px; color: var(--soft); font-size: 12px; line-height: 16px; }
.dots::after { content: ''; display: inline-block; width: 1.2em; text-align: left; animation: meng-dots 1.2s steps(4, end) infinite; }
@keyframes meng-fade { from { opacity: 0; } }
@keyframes meng-scan { to { top: 100%; } }
@keyframes meng-in { from { opacity: 0; transform: translateY(14px) scale(0.85); } }
@keyframes meng-bob { 50% { transform: translateY(-4px) rotate(-3deg); } }
@keyframes meng-hop { 30% { transform: translateY(-12px); } 60% { transform: none; } 80% { transform: translateY(-4px); } }
@keyframes meng-dots { 0% { content: ''; } 25% { content: '.'; } 50% { content: '..'; } 75% { content: '...'; } }
@media (prefers-reduced-motion: reduce) {
  .veil, .veil::after, .bird, .bird svg, .dots::after { animation: none !important; }
  .veil::after { display: none; }
  .dots::after { content: '...'; }
  .bird.leaving { transition: none; }
}`;

/** The chim Lạc on an image while Meng reads it and right after, in its own closed shadow root: its words are not the page's, nor the text read in images. It
 *  takes no click and goes by itself; it never stands in the picture Meng reads, since it comes only once that picture is taken. In a video player it stands at
 *  the top edge, off the player's controls, and wears the player's dark (`inPlayer`). */
export function createBird(): Bird {
  let holder: HTMLElement | null = null;
  let root: ShadowRoot | null = null;
  const poses = new Map<string, { svg: SVGElement; css: string }>();
  let shown: { image: Element; mood: BirdMood; bird: HTMLDivElement; say: HTMLDivElement; veil: HTMLDivElement | null; timer: ReturnType<typeof setTimeout> | null } | null = null;

  const pose = (mood: BirdMood): SVGElement => {
    const source = POSE[mood];
    let made = poses.get(source);
    if (made === undefined) {
      made = poseOf(source);
      poses.set(source, made);
    }
    return made.svg.cloneNode(true) as SVGElement;
  };
  const rootOf = (): ShadowRoot => {
    if (holder === null || root === null) {
      holder = document.createElement('meng-root');
      holder.dataset.mengRoot = 'bird';
      holder.setAttribute('aria-hidden', 'true');
      holder.style.cssText = 'all: initial; position: fixed; left: 0; top: 0; width: 0; height: 0; overflow: visible; z-index: 2147483647; display: block;';
      root = holder.attachShadow({ mode: 'closed' });
      for (const mood of Object.keys(POSE) as BirdMood[]) pose(mood);
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`${[...new Set([...poses.values()].map((one) => one.css))].join('\n')}\n${SHEET}`);
      root.adoptedStyleSheets = [sheet];
    }
    return root;
  };
  const place = (): void => {
    if (shown === null) return;
    const rect = shown.image.getBoundingClientRect();
    if (shown.veil !== null) Object.assign(shown.veil.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    const left = Math.min(Math.max(rect.left, 0) + INSET, innerWidth - SIZE - INSET);
    const roomy = rect.height >= ROOMY;
    const high = roomy && inPlayer(shown.image);
    shown.bird.classList.toggle('top', high);
    shown.say.style.maxWidth = '';
    if (high) {
      const top = Math.min(Math.max(rect.top, 0) + INSET, innerHeight - SIZE - INSET);
      const room = Math.min(rect.right, innerWidth) - left - SIZE - INSET - TAB_ROOM;
      Object.assign(shown.bird.style, { left: `${left}px`, top: `${top}px` });
      shown.say.style.maxWidth = `${Math.min(Math.max(room, MIN_SAY), MAX_SAY)}px`;
      return;
    }
    const bottom = roomy ? Math.min(rect.bottom, innerHeight) - INSET : rect.bottom + SIZE + 24;
    const y = Math.min(Math.max(bottom, Math.max(rect.top, 0) + SIZE + INSET), innerHeight - INSET);
    Object.assign(shown.bird.style, { left: `${left}px`, top: `${y}px` });
  };
  let placing = false;
  const later = (): void => {
    if (placing || shown === null) return;
    placing = true;
    requestAnimationFrame(() => {
      placing = false;
      place();
    });
  };
  addEventListener('scroll', later, { capture: true, passive: true });
  addEventListener('resize', later, { passive: true });

  const hide = (now = false): void => {
    if (shown === null) return;
    const { bird, veil, timer } = shown;
    shown = null;
    if (timer !== null) clearTimeout(timer);
    veil?.remove();
    if (now) return bird.remove();
    bird.classList.add('leaving');
    setTimeout(() => bird.remove(), LEAVE_MS);
  };
  addEventListener('mousedown', (event) => { if (event.isTrusted && shown !== null && shown.mood !== 'reading') hide(); }, true);
  const leave = (): void => hide();

  return {
    show(image, mood, lines, ms) {
      if (shown !== null) {
        if (shown.timer !== null) clearTimeout(shown.timer);
        shown.veil?.remove();
        shown.bird.remove();
        shown = null;
      }
      const into = rootOf();
      mount(holder!, image);
      const veil = mood === 'reading' ? document.createElement('div') : null;
      if (veil !== null) veil.className = 'veil';
      const bird = document.createElement('div');
      // Its words are dark on a dark page, as the card is.
      const look = inPlayer(image) ? ' video' : toneBehind(image.getBoundingClientRect(), image).tone === 'dark' ? ' night' : '';
      bird.className = `bird ${mood}${look}`;
      const say = document.createElement('div');
      say.className = 'say';
      lines.forEach((line, at) => {
        const text = document.createElement('p');
        text.textContent = line;
        if (at === 0 && mood === 'reading') text.className = 'dots';
        say.append(text);
      });
      bird.append(pose(mood), say);
      if (veil !== null) into.append(veil);
      // With nothing to say, as while reading once the reader knows how it goes, only the veil shows.
      if (lines.length > 0) into.append(bird);
      shown = { image, mood, bird, say, veil, timer: ms === undefined ? null : setTimeout(hide, ms) };
      place();
    },
    hide: (now) => (now === true ? hide(true) : leave()),
    speaking: () => shown !== null && shown.mood !== 'reading',
    cover(image, covered) {
      if (shown === null || shown.image !== image) return;
      for (const part of [shown.bird, shown.veil]) if (part !== null) part.style.visibility = covered ? 'hidden' : '';
    },
  };
}
