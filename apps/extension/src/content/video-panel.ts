import type { ReportReceipt } from '@meng/domain';
import birdSvg from '@meng/ui/assets/mascot/chim-lac-normal.svg?raw';
import type { Locale, Translate } from '@meng/ui/i18n';
import { altShortcut, translator } from '@meng/ui/i18n';
import { iconSvg } from '@meng/ui/icons';
import { MENG_COLORS, PAGE_STYLE } from '@meng/ui/themes';
import type { ContentRequest, VideoBackground, VideoPrefs, VideoView, VietnameseMode } from '../protocol.ts';
import { VIDEO_SIZES } from '../protocol.ts';
import type { Offer } from './captions.ts';
import { NUDGE, languageName } from './captions.ts';
import { mascotOf } from './mascot.ts';

/** The settings panel that Meng's M button opens on a YouTube player: Apple-style zones, the most changed settings on the first page and the rest one step in,
 *  back with the arrow at the top (Đông, 18/12/2026). Drawn as plain DOM in a closed shadow root, in the calm colours of the Meng 2 product.
 *  Built as its own file (`video-panel.js`), which `youtube.js` loads on the first press of the M button, or when the pointer or a key first reaches the subtitle's
 *  grip, since moving the subtitle lives here too, and so does the notice of a video with no English captions: a video that is only watched pays for none of them. */

/** The panel sits in the seat of YouTube's ⚙ menu and wears its clothes: dark, frosted, a 12 px radius, white text (Đông, 19/12/2026, canvas "Meng làm khách
 *  trên trang"). Meng keeps its red: the M badge, the switches that are on, the primary button and the wavy mark of a looked-up word. */
const C = {
  paper: 'rgba(28, 28, 28, .9)', surface: 'rgba(255, 255, 255, .06)', hair: 'rgba(255, 255, 255, .12)', hairSoft: 'rgba(255, 255, 255, .08)',
  ink: '#fff', inkSoft: 'rgba(255, 255, 255, .72)', inkMuted: 'rgba(255, 255, 255, .5)',
  cream: 'rgba(255, 255, 255, .1)', creamLine: 'rgba(255, 255, 255, .16)', sunk: 'rgba(255, 255, 255, .12)', sunkHover: 'rgba(255, 255, 255, .2)', fieldLine: 'rgba(255, 255, 255, .3)',
  redDeep: MENG_COLORS.redDeep, redPress: '#ff8f7d', redSoft: 'rgba(255, 107, 87, .18)', red: '#ff8f7d', onRed: MENG_COLORS.onRed,
  jade: '#7ad7a6', jadeSoft: 'rgba(80, 200, 140, .18)',
} as const;
const PANEL_CSS = `
.panel { width: 316px; max-width: var(--meng-yt-panel-max, 316px); max-height: var(--meng-yt-room, 400px); overflow-y: auto; overscroll-behavior: contain; box-sizing: border-box;
  padding: 10px; display: flex; flex-direction: column; gap: 8px; border: 1px solid ${C.hair}; border-radius: 12px; background: ${C.paper}; color: ${C.ink};
  backdrop-filter: blur(16px); color-scheme: dark;
  font: 400 14px/20px ${PAGE_STYLE.font}; text-align: left; box-shadow: 0 8px 28px rgba(0,0,0,.4); cursor: default; }
button { font: inherit; color: inherit; }
button:focus-visible { outline: 2px solid ${C.ink}; outline-offset: 2px; }
.head { display: flex; align-items: center; gap: 8px; min-height: 30px; padding: 0 2px; }
.badge { flex: none; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 7px; background: ${C.redDeep}; color: #fff; }
.name { flex: 1; font-size: 16px; line-height: 22px; font-weight: 650; }
.title { display: flex; align-items: center; gap: 4px; min-height: 32px; }
.title span { font-size: 15px; line-height: 20px; font-weight: 650; }
.note { margin: 0; padding: 0 4px; font-size: 12px; line-height: 17px; color: ${C.inkSoft}; }
.status { display: flex; gap: 10px; align-items: flex-start; padding: 10px; border-radius: 10px; background: ${C.hairSoft}; }
.status svg { flex: none; filter: drop-shadow(0 2px 4px rgba(0, 0, 0, .25)); }
.status > div { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; min-width: 0; font-size: 13px; line-height: 18px; color: ${C.inkSoft}; }
.status b { color: ${C.ink}; font-size: 14px; line-height: 19px; font-weight: 650; }
.cream { padding: 8px 10px; border: 1px solid ${C.creamLine}; border-radius: 10px; background: ${C.cream}; font-size: 13px; line-height: 18px; }
.group { flex: none; display: flex; flex-direction: column; border: 1px solid ${C.hair}; border-radius: 10px; background: ${C.surface}; overflow: hidden; }
.group > * + * { border-top: 1px solid ${C.hairSoft}; }
.row { display: flex; align-items: center; gap: 10px; min-height: 40px; box-sizing: border-box; padding: 7px 10px; }
/* A label that does not fit beside its control goes above it, never under it. */
.row.wrap { flex-wrap: wrap; }
.row.wrap .label { flex: 1 0 auto; }
.row.wrap .seg { flex: 0 1 auto; flex-wrap: wrap; }
.stack { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px 9px; }
.label { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.label b { font-weight: 650; }
.label.tight b { white-space: nowrap; }
.label small { font-size: 12px; line-height: 16px; color: ${C.inkSoft}; }
.nav { all: unset; display: flex; align-items: center; gap: 10px; min-height: 40px; box-sizing: border-box; padding: 6px 8px 6px 10px; font-weight: 550; cursor: pointer; }
.nav:hover, .pick:hover { background: ${C.cream}; }
.nav:focus-visible, .pick:focus-visible, .switch:focus-visible { outline: 2px solid ${C.ink}; outline-offset: -2px; }
.tile { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 7px; background: ${C.sunk}; color: ${C.ink}; }
.nav .text { flex: 1; min-width: min-content; }
.nav .value { min-width: 0; text-align: right; }
.nav .chev { flex: none; }
.nav .value, .nav .chev { color: ${C.inkMuted}; font-size: 13px; display: flex; }
.switch { all: unset; position: relative; flex: none; width: 40px; height: 24px; border-radius: 999px; background: ${C.fieldLine}; cursor: pointer; transition: background-color .16s ease-out; }
.switch::after { content: ''; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(31,11,5,.3); transition: translate .16s ease-out; }
.switch[aria-checked="true"] { background: ${C.redDeep}; }
.switch[aria-checked="true"]::after { translate: 16px 0; }
.seg { display: flex; gap: 2px; padding: 3px; border-radius: 10px; background: ${C.sunk}; }
.seg.tight { flex: none; }
.seg button { all: unset; flex: 1; min-height: 30px; padding: 0 6px; border-radius: 7px; color: ${C.inkSoft}; font-size: 13px; line-height: 18px; font-weight: 550; text-align: center; white-space: nowrap; cursor: pointer; box-sizing: border-box; }
.seg.tight button { flex: none; padding: 0 5px; min-width: 32px; }
.seg button[aria-pressed="true"] { background: rgba(255,255,255,.9); color: #0f0f0f; font-weight: 550; box-shadow: 0 1px 2px rgba(0,0,0,.3); }
.seg button:focus-visible { outline: 2px solid ${C.ink}; outline-offset: -2px; }
.btn { all: unset; flex: none; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; padding: 0 12px; border-radius: 8px;
  font-size: 14px; font-weight: 550; cursor: pointer; transition: background-color .15s ease-out, scale .15s ease-out; }
.btn:active { scale: .97; }
.btn:focus-visible { outline: 2px solid ${C.ink}; outline-offset: 2px; }
.btn.icon { width: 32px; height: 32px; padding: 0; }
.btn.secondary { background: ${C.sunk}; color: ${C.ink}; }
.btn.secondary:hover { background: ${C.sunkHover}; }
.btn.primary { background: ${C.redDeep}; color: ${C.onRed}; }
.btn.primary:hover { background: ${MENG_COLORS.redPress}; }
.btn.ghost { background: transparent; color: ${C.ink}; }
.btn.ghost:hover { background: ${C.sunkHover}; }
.btn.destructive { background: transparent; color: ${C.redPress}; }
.btn.destructive:hover { background: ${C.redSoft}; }
.btn[aria-disabled="true"], .btn[aria-disabled="true"]:hover { background: ${C.sunk}; color: ${C.inkMuted}; cursor: not-allowed; scale: 1; }
.btn.wide { flex: 1; }
.size-a { font-weight: 650; line-height: 1; }
.size-a.small { font-size: 12px; } .size-a.big { font-size: 17px; }
.dots { display: flex; align-items: center; gap: 4px; }
.dots span { width: 6px; height: 6px; border-radius: 50%; background: ${C.hair}; }
.dots span.on { background: ${C.ink}; }
kbd { flex: none; display: grid; place-items: center; min-width: 24px; height: 24px; padding: 0 5px; box-sizing: border-box; border: 1px solid rgba(255,255,255,.24); border-bottom-width: 2px; border-radius: 6px; background: rgba(255,255,255,.1); font: 550 12px/1 ${PAGE_STYLE.font}; }
.word { all: unset; display: flex; align-items: baseline; gap: 8px; min-height: 38px; box-sizing: border-box; padding: 8px 10px; cursor: pointer; }
.word:hover { background: ${C.cream}; }
.word:focus-visible { outline: 2px solid ${C.ink}; outline-offset: -2px; }
.word b { flex: none; font-weight: 650; text-decoration: underline wavy ${C.red} 1.5px; text-underline-offset: 4px; }
.word span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${C.inkSoft}; }
.word time { flex: none; color: ${C.inkMuted}; font-size: 12px; font-weight: 550; }
.pick { all: unset; display: flex; align-items: center; gap: 10px; min-height: 36px; box-sizing: border-box; padding: 0 10px; font-weight: 550; cursor: pointer; }
.pick[aria-checked="true"] { background: ${C.cream}; font-weight: 550; }
.pick .mark { flex: none; display: flex; opacity: 0; }
.pick[aria-checked="true"] .mark { opacity: 1; }
.pick span:first-child { flex: 1; }
.fact { display: flex; align-items: baseline; gap: 8px; padding: 6px 10px; background: rgba(255,255,255,.04); font-size: 13px; line-height: 18px; }
.fact span:first-child { flex: none; width: 70px; color: ${C.inkSoft}; }
.fact span:last-child { flex: 1; min-width: 0; font-weight: 550; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.peek { all: unset; display: flex; align-items: center; gap: 10px; min-height: 40px; box-sizing: border-box; padding: 6px 8px 6px 10px; cursor: pointer; }
.peek[aria-expanded="true"] { background: ${C.cream}; }
.peek .chev { flex: none; display: flex; color: ${C.inkMuted}; transition: rotate .16s ease-out; }
.peek[aria-expanded="true"] .chev { rotate: 180deg; }
.peek:focus-visible { outline: 2px solid ${C.ink}; outline-offset: -2px; }
.done { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 16px 12px 14px; text-align: center; }
.done .ok { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; background: ${C.jadeSoft}; color: ${C.jade}; }
.done b { font-size: 15px; font-weight: 650; }
.done small { font-size: 13px; line-height: 18px; color: ${C.inkSoft}; }
.pair { display: flex; gap: 8px; }
.alert { margin: 0; padding: 0 4px; font-size: 13px; font-weight: 550; color: ${C.redPress}; }
.all { all: unset; display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 26px; color: ${C.inkSoft}; font-size: 13px; font-weight: 550; cursor: pointer; border-radius: 6px; }
.all:hover { color: ${C.ink}; }
.all:focus-visible { outline: 2px solid ${C.ink}; outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { .switch, .switch::after, .btn, .peek .chev { transition: none; } }
`;

type IconNode = Parameters<typeof iconSvg>[0];
const P = (d: string): IconNode[number] => ['path', { d }];
/** Lucide icons drawn in the panel, as the mockup has them. */
const PANEL_ICONS = {
  chevronRight: [P('m9 18 6-6-6-6')],
  chevronLeft: [P('m15 18-6-6 6-6')],
  chevronDown: [P('m6 9 6 6 6-6')],
  list: [P('M3 12h.01'), P('M3 18h.01'), P('M3 6h.01'), P('M8 12h13'), P('M8 18h13'), P('M8 6h13')],
  type: [P('M4 7V4h16v3'), P('M9 20h6'), P('M12 4v16')],
  pointer: [P('M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z')],
  info: [['circle', { cx: '12', cy: '12', r: '10' }], P('M12 16v-4'), P('M12 8h.01')] as IconNode,
  flag: [P('M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z'), P('M4 22v-7')],
  out: [P('M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6'), P('m21 3-9 9'), P('M15 3h6v6')],
  check: [P('M20 6 9 17l-5-5')],
  m: [P('M6 17.5V6.5l6 7 6-7v11')],
  scan: [P('M3 7V5a2 2 0 0 1 2-2h2'), P('M17 3h2a2 2 0 0 1 2 2v2'), P('M21 17v2a2 2 0 0 1-2 2h-2'), P('M7 21H5a2 2 0 0 1-2-2v-2'), P('M7 8h8'), P('M7 12h10'), P('M7 16h6')],
} satisfies Record<string, IconNode>;
type PanelIcon = keyof typeof PANEL_ICONS;
const icon = (name: PanelIcon, size = 16): SVGSVGElement => iconSvg(PANEL_ICONS[name], { size });

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...children: Array<Node | string | null | false>): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag);
  if (className !== '') element.className = className;
  for (const child of children) if (child !== null && child !== false) element.append(child);
  return element;
};
/** A trusted click only: the page's scripts cannot press Meng's buttons. */
const onPress = <T extends HTMLElement>(element: T, run: () => void): T => {
  element.addEventListener('click', (event) => { if (event.isTrusted) run(); });
  return element;
};
const button = (className: string, run: () => void, ...children: Array<Node | string | null | false>): HTMLButtonElement => {
  const one = el('button', className, ...children);
  one.type = 'button';
  return onPress(one, run);
};
const toggle = (label: string, on: boolean, run: () => void): HTMLButtonElement => {
  const one = button('switch', run);
  one.setAttribute('role', 'switch');
  one.setAttribute('aria-checked', String(on));
  one.setAttribute('aria-label', label);
  return one;
};
/** A segmented control: one of a few values, each a button that says whether it is the one chosen. */
const segmented = <V extends string>(label: string, options: ReadonlyArray<readonly [V, string]>, value: V, pick: (value: V) => void, tight = false): HTMLDivElement => {
  const wrap = el('div', tight ? 'seg tight' : 'seg');
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', label);
  for (const [one, text] of options) {
    const choice = button('', () => pick(one), text);
    choice.setAttribute('aria-pressed', String(one === value));
    wrap.append(choice);
  }
  return wrap;
};
const label = (title: string, sub?: string): HTMLSpanElement => el('span', 'label', el('b', '', title), sub === undefined ? null : el('small', '', sub));
const row = (...children: Array<Node | string | null | false>): HTMLDivElement => el('div', 'row', ...children);
const group = (...children: Array<Node | null | false>): HTMLDivElement => el('div', 'group', ...children);
const note = (text: string): HTMLParagraphElement => el('p', 'note', text);
const nav = (tile: PanelIcon, text: string, value: string, run: () => void): HTMLButtonElement =>
  button('nav', run, el('span', 'tile', icon(tile, 15)), el('span', 'text', text), value === '' ? null : el('span', 'value', value), el('span', 'chev', icon('chevronRight', 15)));
/** The top of a page one step in: the arrow back, or nothing when there is no way back (a report just sent), and the page's name. */
const title = (text: string, back: { label: string; run: () => void } | null): HTMLDivElement => {
  const head = el('div', 'title');
  if (back !== null) {
    const arrow = button('btn ghost icon', back.run, icon('chevronLeft', 18));
    arrow.setAttribute('aria-label', back.label);
    head.append(arrow);
  }
  head.append(el('span', '', text));
  return head;
};
const kbd = (key: string): HTMLElement => el('kbd', '', key);

const MODES: readonly VietnameseMode[] = ['paused', 'always', 'off'];
const VIEWS: readonly VideoView[] = ['sentence', 'short'];
const BACKGROUNDS: readonly VideoBackground[] = ['dark', 'soft', 'none'];
/** What a report of wrong subtitles can say. The code goes in the report's details for the people who read reports. */
const REPORT_KINDS = ['split', 'vietnamese', 'timing', 'other'] as const;
type ReportKindCode = typeof REPORT_KINDS[number];
/** The pages of the panel: the first one, its four zones, and the two steps of a report of wrong subtitles. */
type Page = 'main' | 'words' | 'display' | 'controls' | 'about' | 'report' | 'sent';

export const clock = (ms: number): string => {
  const all = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(all / 3600);
  const minutes = Math.floor((all % 3600) / 60);
  const seconds = String(all % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
};

/** A sentence of the subtitle, as the panel shows it and a report sends it. */
export interface PanelSentence { index: number; from: number; to: number; english: string; vietnamese: string }
/** What `youtube.js` tells the panel and does for it. `state`: how Meng's subtitles stand (`youtube.ts`). `track`: where the subtitle came from, or null before
 *  Meng has joined the captions. `places`: the words looked up in this video, in the order they are said. */
export interface PanelHost {
  videoId: string;
  locale(): Locale;
  prefs(): VideoPrefs;
  save(patch: Partial<VideoPrefs>): void;
  state(): 'off' | 'preparing' | 'on' | 'failed' | 'none';
  /** What the video's tracks give Meng, or null before the player's list is read. */
  offer(): Offer | null;
  cc(): boolean;
  track(): { heard: boolean; translated: boolean; written: boolean } | null;
  places(): Array<{ lookupId: string; text: string; meaning: string | null; from: number }>;
  /** Goes to the sentence of a looked-up place, paused, with the place's card open. */
  jump(lookupId: string): void;
  /** The sentence on screen, or the one the video is in, or that sentence by its index. */
  sentence(index?: number): PanelSentence | null;
  pause(): void;
  retry(): void;
  /** Sends a request to the background and waits for its answer. */
  ask<T>(request: Extract<ContentRequest, { type: 'video_report' | 'video_report_withdraw' | 'video_translate' | 'video_translations' | 'sign_in' | 'open_options' }>): Promise<T>;
  openOptions(): void;
  say(text: string, ms: number): void;
  close(): void;
}
export interface Panel { draw(): void; reset(): void }

/** What `youtube.js` gives the drag of its subtitle by the grip. `begin`: where the subtitle stands, in % of the player, and the player's size, measured once
 *  for the whole drag (null when the player is not drawn). `move`: puts it there, free while
 *  the hand moves. `drop`: where the hand let go, back to its own place when near it (`dropAt`). `done`: the drag is over, moved or not. */
export interface SubtitleDrag {
  box: HTMLElement;
  signal: AbortSignal;
  begin(): { x: number; y: number; width: number; height: number } | null;
  move(x: number, y: number): void;
  drop(): void;
  done(): void;
}
/** A press that moves less than this is no drag, so the two clicks of a double click stay on the grip. */
const DRAG_SLOP = 3;
/** Drags Meng's subtitle from the press `press` on its grip. The drag follows the pointer on the window, so a hand that runs ahead of the grip, over the video
 *  or out of the player, still moves it. This file may load after the press: a pointer already let go by then (no button held on its first move) ends it. */
export function dragSubtitle(press: PointerEvent, host: SubtitleDrag): void {
  const from = host.begin();
  if (from === null) {
    host.done();
    return;
  }
  let moved = false;
  const over = new AbortController();
  const listen = { capture: true, signal: AbortSignal.any([over.signal, host.signal]) };
  const end = (): void => {
    over.abort();
    host.box.classList.remove('meng-yt-dragging');
    host.done();
    if (!moved) return;
    host.drop();
    // The click that ends a drag lands on what the grip and the drop share, the player itself, which would take it as play or pause.
    const swallow = new AbortController();
    window.addEventListener('click', (click) => {
      click.stopPropagation();
      click.preventDefault();
    }, { capture: true, once: true, signal: swallow.signal });
    setTimeout(() => swallow.abort(), 0);
  };
  window.addEventListener('pointermove', (move) => {
    if (move.pointerId !== press.pointerId) return;
    move.stopPropagation();
    if ((move.buttons & 1) === 0) {
      end();
      return;
    }
    if (!moved && Math.hypot(move.clientX - press.clientX, move.clientY - press.clientY) < DRAG_SLOP) return;
    if (!moved) host.box.classList.add('meng-yt-dragging');
    moved = true;
    const { width, height } = from;
    // Free while the hand moves; it goes back to its place only when dropped near it.
    host.move(from.x + ((move.clientX - press.clientX) / width) * 100, Math.min(from.y + ((move.clientY - press.clientY) / height) * 100, 0));
  }, listen);
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, (up) => { if (up.pointerId === press.pointerId) end(); }, listen);
  host.signal.addEventListener('abort', () => host.done(), { once: true, signal: over.signal });
}

/** A key on the grip: an arrow moves the subtitle a step from where it stands, Home puts it back. */
export function nudgeSubtitle(key: string, host: SubtitleDrag): void {
  const from = host.begin();
  if (from !== null) {
    const [x, y] = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] }[key] ?? [-from.x, -from.y];
    // A key moves it at once: a held arrow repeats faster than the slide, which would trail behind the hand.
    host.box.style.transition = 'none';
    host.move(from.x + x!, from.y + y!);
    host.drop();
    void getComputedStyle(host.box).translate;
    host.box.style.transition = '';
  }
  host.done();
}

const NOTE_CSS = `.note { display: flex; gap: 10px; padding: 10px 14px; border-radius: 12px; background: rgba(28, 28, 28, .92); text-align: left; font-size: 14px; line-height: 20px; box-shadow: 0 8px 24px rgba(0, 0, 0, .4); }
.note svg { flex: none; width: 22px; height: 22px; }
.meng-yt-f { fill: ${MENG_COLORS.redDeep}; stroke: ${MENG_COLORS.redDeep}; }
.meng-yt-g { fill: none; stroke: #fff; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
p { margin: 0; }
b { display: block; font-weight: 650; }
.note span { color: rgba(255, 255, 255, .78); font-weight: 400; }`;
/** The notice of a video Meng has nothing to join for, to draw in `root`: a title and a line under it, beside the M (`glyph`). */
export function noteOf(root: ShadowRoot, glyph: SVGElement, locale: Locale, kind: 'none' | 'empty' | 'live'): HTMLElement {
  const t = translator(locale);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(NOTE_CSS);
  root.adoptedStyleSheets = [root.adoptedStyleSheets[0]!, sheet];
  const words = el('p', '', el('b', '', t(`video.notice.${kind}`)), el('span', '', t(`video.notice.${kind}.body`)));
  const note = el('div', 'note', glyph.cloneNode(true), words);
  note.setAttribute('role', 'status');
  return note;
}

/** Draws the panel into `root`, from its first page. `draw` again whenever what it shows may have changed; `reset` takes it back to its first page. */
export function createPanel(root: ShadowRoot, host: PanelHost): Panel {
  const sheet = new CSSStyleSheet();
  const bird = mascotOf(birdSvg, 44);
  sheet.replaceSync(`${bird.css}\n${PANEL_CSS}`);
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  let t: Translate = translator(host.locale());
  let page: Page = 'main';
  /** The report of wrong subtitles being written: the sentence it is about, the kind picked, whether the lines it sends are unfolded, and how sending went. */
  let report: { sentence: PanelSentence; kind: ReportKindCode | null; facts: boolean; phase: 'form' | 'sending' | 'failed' } | null = null;
  let sent: { id: ReportReceipt['id']; sentence: PanelSentence } | null = null;

  const goTo = (next: Page): void => {
    const keyboard = root.activeElement !== null;
    page = next;
    draw();
    // The first control of the new page takes the focus when the reader came by keyboard, as a menu does.
    if (keyboard) root.querySelector<HTMLElement>('button')?.focus();
  };
  const back = (to: Page) => ({ label: t('videoPanel.back'), run: () => goTo(to) });
  const sourceLine = (): string => {
    const track = host.track();
    const parts = [t(track?.heard === true ? 'videoPanel.report.source.heard' : 'videoPanel.report.source.written')];
    if (track?.translated === true) parts.push(t(track.written ? 'videoPanel.report.source.viWritten' : 'videoPanel.report.source.viMachine'));
    parts.push(t(`video.view.${host.prefs().view}`));
    return parts.join(' · ');
  };
  /** Why Meng shows no subtitle on this video, told by the chim Lạc at the top of the panel, or null when it can. */
  const why = (): 'none' | 'empty' | 'live' | 'failed' | null => {
    const offer = host.offer();
    if (offer !== null && offer.kind !== 'english') return offer.kind;
    return host.state() === 'failed' ? 'failed' : null;
  };
  /** The panel of a video Meng has nothing to join for, or failed to: the chim Lạc says why and what still works; the settings that would do nothing hide. */
  const pageWhy = (reason: 'none' | 'empty' | 'live' | 'failed'): Node[] => {
    const offer = host.offer();
    const code = offer?.kind === 'none' ? offer.language : null;
    const language = code === null ? null : languageName(code, host.locale());
    const key = altShortcut('M');
    const body = reason === 'none' ? (language === null ? t('videoPanel.why.noneAny') : t('videoPanel.why.none', { language })) : t(`videoPanel.why.${reason}`, { key });
    const words = el('div', '', el('b', '', reason === 'failed' ? t('videoPanel.failed') : t(`video.notice.${reason}`)), body,
      reason === 'failed' ? button('btn secondary', host.retry, t('videoPanel.retry')) : null);
    const status = el('div', 'status', bird.svg.cloneNode(true) as SVGElement, words);
    const head = el('div', 'head', el('span', 'badge', icon('m', 16)), el('span', 'name', t('video.button')));
    const frame = group(row(el('span', 'tile', icon('scan')), label(t('videoPanel.frame')), kbd(key)));
    const all = button('all', host.openOptions, t('videoPanel.allSettings'), icon('out', 13));
    return reason === 'none' || reason === 'empty' ? [head, status, note(t('videoPanel.why.tip')), frame, all] : [head, status, frame, all];
  };
  const pageMain = (): Node[] => {
    const reason = why();
    if (reason !== null) return pageWhy(reason);
    const prefs = host.prefs();
    const track = host.track();
    const head = el('div', 'head', el('span', 'badge', icon('m', 16)), el('span', 'name', t('video.button')), toggle(t('videoPanel.switch'), prefs.meng, () => host.save({ meng: !prefs.meng })));
    if (!prefs.meng) return [head, note(t('videoPanel.original'))];
    const dots = el('span', 'dots');
    VIDEO_SIZES.forEach((_, at) => dots.append(el('span', at <= prefs.size ? 'on' : '')));
    const step = (by: -1 | 1): HTMLButtonElement => {
      const end = by < 0 ? prefs.size === 0 : prefs.size === VIDEO_SIZES.length - 1;
      const one = button('btn secondary icon', () => { if (!end) host.save({ size: prefs.size + by }); }, el('span', `size-a ${by < 0 ? 'small' : 'big'}`, 'A'));
      one.setAttribute('aria-label', t(by < 0 ? 'videoPanel.size.down' : 'videoPanel.size.up'));
      if (end) one.setAttribute('aria-disabled', 'true');
      return one;
    };
    const settings = group(
      row(label(t('videoPanel.size'), t(`videoPanel.size.${prefs.size}` as 'videoPanel.size.0')), step(-1), dots, step(1)),
      track === null || !track.translated ? null
        : el('div', 'row wrap', el('span', 'label tight', el('b', '', t('video.menu.vietnamese'))), segmented(t('video.menu.vietnamese'), MODES.map((mode) => [mode, t(`video.vietnamese.${mode}`)] as const), prefs.vietnamese, (vietnamese) => host.save({ vietnamese }), true)),
      row(label(t('videoPanel.hover'), t(prefs.hoverPause ? 'videoPanel.hover.on' : 'videoPanel.hover.off')), toggle(t('videoPanel.hover'), prefs.hoverPause, () => host.save({ hoverPause: !prefs.hoverPause }))),
    );
    const zones = group(
      nav('list', t('videoPanel.zone.words'), track === null ? '' : String(host.places().length), () => goTo('words')),
      nav('type', t('videoPanel.zone.display'), t(`video.view.${prefs.view}`), () => goTo('display')),
      nav('pointer', t('videoPanel.zone.controls'), 'A · S · D', () => goTo('controls')),
      nav('info', t('videoPanel.zone.about'), '', () => goTo('about')),
    );
    // Text on a slide or a whiteboard is not in the captions: Alt+M on the video reads it. Meng never offers it by itself on a video, so the panel tells.
    const frame = group(row(el('span', 'tile', icon('scan')), label(t('videoPanel.frame'), t('videoPanel.frame.note', { key: altShortcut('M') })), kbd(altShortcut('M'))));
    const all = button('all', host.openOptions, t('videoPanel.allSettings'), icon('out', 13));
    return [head, note(t('videoPanel.cc')), settings, zones, frame, all];
  };
  const pageWords = (): Node[] => {
    const words = host.places();
    const list = group(...words.map((word) => button('word', () => host.jump(word.lookupId), el('b', '', word.text), el('span', '', word.meaning?.split('\n')[0] ?? ''), el('time', '', clock(word.from)))));
    return [title(t('videoPanel.zone.words'), back('main')), ...(words.length === 0 ? [el('div', 'cream', t('videoPanel.words.none'))] : [list, note(t('videoPanel.words.note'))])];
  };
  const pageDisplay = (): Node[] => {
    const prefs = host.prefs();
    return [
      title(t('videoPanel.zone.display'), back('main')),
      group(
        el('div', 'stack', label(t('video.menu.view'), t(`videoPanel.view.${prefs.view}.note` as 'videoPanel.view.sentence.note')),
          segmented(t('video.menu.view'), VIEWS.map((view) => [view, t(`video.view.${view}`)] as const), prefs.view, (view) => host.save({ view }))),
        el('div', 'stack', el('span', 'label', el('b', '', t('videoPanel.background'))),
          segmented(t('videoPanel.background'), BACKGROUNDS.map((one) => [one, t(`videoPanel.background.${one}`)] as const), prefs.background, (background) => host.save({ background }))),
      ),
      note(t('videoPanel.display.note')),
    ];
  };
  const pageControls = (): Node[] => {
    const prefs = host.prefs();
    return [
      title(t('videoPanel.zone.controls'), back('main')),
      group(
        row(label(t('videoPanel.hover'), t(prefs.hoverPause ? 'videoPanel.hover.on' : 'videoPanel.hover.off')), toggle(t('videoPanel.hover'), prefs.hoverPause, () => host.save({ hoverPause: !prefs.hoverPause }))),
        row(label(t('videoPanel.replay.title'), t('videoPanel.replay.note')), toggle(t('videoPanel.replay.title'), prefs.replay, () => host.save({ replay: !prefs.replay }))),
      ),
      group(
        row(kbd('A'), el('span', '', t('videoPanel.key.previous'))),
        row(kbd('S'), el('span', '', t('videoPanel.key.replay'))),
        row(kbd('D'), el('span', '', t('videoPanel.key.next'))),
      ),
      note(t('videoPanel.controls.note')),
    ];
  };
  const pageAbout = (): Node[] => {
    const track = host.track();
    const now = host.sentence();
    const sources = group(
      row(label(t('videoPanel.about.english'), t(track === null ? 'videoPanel.about.english.none' : track.heard ? 'videoPanel.about.english.heard' : 'videoPanel.about.english.written'))),
      row(label(t('video.menu.vietnamese'), t(track?.translated !== true ? 'videoPanel.about.vietnamese.none' : track.written ? 'videoPanel.about.vietnamese.written' : 'videoPanel.about.vietnamese.machine'))),
    );
    const flag = now === null ? null : group(nav('flag', t('videoPanel.report'), t('videoPanel.report.at', { time: clock(now.from) }), () => {
      report = { sentence: now, kind: null, facts: false, phase: 'form' };
      host.pause();
      goTo('report');
    }));
    return [title(t('videoPanel.zone.about'), back('main')), sources, ...(flag === null ? [] : [flag]), note(t('videoPanel.about.note'))];
  };
  const reportLines = (sentence: PanelSentence): Array<{ key: string; label: string; value: string }> => [
    { key: 'video', label: t('videoPanel.report.fact.video'), value: `https://www.youtube.com/watch?v=${host.videoId}&t=${Math.floor(sentence.from / 1000)}s` },
    { key: 'time', label: t('videoPanel.report.fact.time'), value: t('videoPanel.report.timeRange', { from: clock(sentence.from), to: clock(sentence.to) }) },
    { key: 'english', label: t('videoPanel.report.fact.english'), value: sentence.english },
    { key: 'vietnamese', label: t('videoPanel.report.fact.vietnamese'), value: sentence.vietnamese },
    { key: 'source', label: t('videoPanel.report.fact.source'), value: sourceLine() },
  ];
  const sendReport = (): void => {
    if (report === null || report.kind === null || report.phase === 'sending') return;
    const mine = report;
    const kind = report.kind;
    mine.phase = 'sending';
    draw();
    const details = [
      { key: 'surface', value: 'youtube_subtitles' },
      { key: 'problem', value: kind },
      ...reportLines(mine.sentence).map(({ key, value }) => ({ key, value })),
      { key: 'meng', value: chrome.runtime.getManifest().version },
    ];
    host.ask<ReportReceipt>({ type: 'video_report', message: t('videoPanel.report.message', { kind: t(`videoPanel.report.kind.${kind}`) }), details }).then((receipt) => {
      if (report !== mine) return;
      report = null;
      sent = { id: receipt.id, sentence: mine.sentence };
      goTo('sent');
    }, () => {
      if (report !== mine) return;
      mine.phase = 'failed';
      draw();
    });
  };
  const pageReport = (): Node[] => {
    if (report === null) return pageAbout();
    const mine = report;
    const picks = el('div', 'group');
    picks.setAttribute('role', 'radiogroup');
    picks.setAttribute('aria-label', t('videoPanel.report.question'));
    for (const kind of REPORT_KINDS) {
      const one = button('pick', () => {
        mine.kind = kind;
        if (mine.phase === 'failed') mine.phase = 'form';
        draw();
      }, el('span', '', t(`videoPanel.report.kind.${kind}`)), el('span', 'mark', icon('check', 16)));
      one.setAttribute('role', 'radio');
      one.setAttribute('aria-checked', String(mine.kind === kind));
      picks.append(one);
    }
    const peek = button('peek', () => {
      mine.facts = !mine.facts;
      draw();
    }, label(t('videoPanel.report.attached'), t('videoPanel.report.peek', { at: t('videoPanel.report.at', { time: clock(mine.sentence.from) }) })), el('span', 'chev', icon('chevronDown', 16)));
    peek.setAttribute('aria-expanded', String(mine.facts));
    const attached = group(peek, ...(mine.facts ? reportLines(mine.sentence).map((line) => el('div', 'fact', el('span', '', line.label), el('span', '', line.value))) : []));
    const go = button('btn primary', sendReport, t(mine.phase === 'sending' ? 'videoPanel.report.sending' : 'videoPanel.report.send'));
    if (mine.kind === null || mine.phase === 'sending') go.setAttribute('aria-disabled', 'true');
    return [
      title(t('videoPanel.report'), back('about')),
      el('span', 'label', el('b', '', t('videoPanel.report.question'))),
      picks,
      attached,
      go,
      ...(mine.phase === 'failed' ? [el('p', 'alert', t('videoPanel.report.failed'))] : []),
      note(t('videoPanel.report.privacy')),
    ];
  };
  const pageSent = (): Node[] => {
    if (sent === null) return pageAbout();
    const mine = sent;
    return [
      title(t('videoPanel.report'), null),
      group(el('div', 'done', el('span', 'ok', icon('check', 18)), el('b', '', t('videoPanel.report.sent')), el('small', '', t('videoPanel.report.code', { id: mine.id, time: clock(mine.sentence.from) })))),
      el('div', 'pair',
        button('btn secondary wide', () => {
          sent = null;
          goTo('main');
        }, t('videoPanel.report.done')),
        button('btn destructive wide', () => {
          host.ask<null>({ type: 'video_report_withdraw', id: mine.id }).then(() => {
            if (sent !== mine) return;
            sent = null;
            goTo('about');
          }, () => { if (sent === mine) host.say(t('videoPanel.report.withdrawFailed'), 5000); });
        }, t('videoPanel.report.withdraw'))),
      note(t('videoPanel.report.kept')),
    ];
  };
  const PAGES: Record<Page, () => Node[]> = { main: pageMain, words: pageWords, display: pageDisplay, controls: pageControls, about: pageAbout, report: pageReport, sent: pageSent };
  const draw = (): void => {
    if (t.locale !== host.locale()) t = translator(host.locale());
    const before = root.querySelector<HTMLElement>('.panel');
    const same = before?.dataset.page === page;
    const scroll = before?.scrollTop ?? 0;
    const buttons = [...root.querySelectorAll('button')];
    const focused = root.activeElement instanceof HTMLButtonElement ? buttons.indexOf(root.activeElement) : -1;
    const panel = el('div', 'panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', t('video.button'));
    panel.dataset.page = page;
    // On a video Meng has nothing to join for, turning CC on would not bring its subtitle back: the chim Lạc says so instead (`pageWhy`).
    if (!host.cc() && (page !== 'main' || why() === null)) panel.append(el('div', 'cream', t('videoPanel.ccOff')));
    panel.append(...PAGES[page]());
    root.replaceChildren(panel);
    if (!same) return;
    panel.scrollTop = scroll;
    // A redraw keeps the focus on the same control, so a switch pressed from the keyboard can be pressed again.
    if (focused !== -1) root.querySelectorAll('button')[focused]?.focus();
  };
  return {
    draw,
    reset: () => {
      page = 'main';
      report = null;
      sent = null;
    },
  };
}
