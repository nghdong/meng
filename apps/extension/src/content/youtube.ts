import type { Locale } from '@meng/ui/i18n';
import { translator } from '@meng/ui/i18n';
import { VIDEO_ICONS, iconSvg } from '@meng/ui/icons';
import { MENG_COLORS, PAGE_FONT } from '@meng/ui/themes';
import type { BackgroundNotice, ContentRequest, ExtensionPrefs, Reply, VideoBackground, VideoPrefs, VideoView, VietnameseMode } from '../protocol.ts';
import { VIDEO_SIZES, videoPrefsOf } from '../protocol.ts';
import type { CaptionEvent, Offer, Sentence, Timed, TrackList, Unit } from './captions.ts';
import { captionsUrl, dropAt, holds, offerOf, pagesOf, pickTracks, punctuated, sentencesOf, timedSentences, trackListOf, unitAt, watchId, withVietnamese, wordsOf } from './captions.ts';
import type { Guest } from './host.ts';
import { surfaceHost } from './host.ts';
import { adopt, life, onEnd } from './life.ts';
import type { Surfaced } from './page.ts';
import { TRACKS_ANSWER, TRACKS_WANTED } from './tracks.ts';
import { pageStage } from './stage.ts';
import type { VideoAi } from './video-ai.ts';
import type { Panel, PanelHost, PanelSentence, SubtitleDrag } from './video-panel.ts';

/** Meng's subtitles on a YouTube watch page: the video's own captions joined back into sentences (`captions.ts`), drawn as real text inside the player, so the
 *  page's surface looks a word up, underlines it and lists it in the side panel like any other text of the page. This script is loaded on YouTube only, and does
 *  nothing outside a watch page but wait for one. The captions and their translation are read from YouTube, by the page
 *  itself, and a sentence leaves the page only when the reader presses the AI button (`video-ai.ts`) or sends a report of it. */

/** A pointer that rests this long on the subtitle pauses the video; one that crosses it on its way elsewhere does not (Đông, 18/12/2026). */
const HOVER_REST_MS = 300;
const HOVER_RESUME_MS = 280;
/** In the short view a pointer that rests this long on a paused subtitle opens the whole sentence. Longer than an underlined word waits for its hover card (200 ms),
 *  so on such a word the card comes first and the words stay where they are. */
const OPEN_REST_MS = 250;
/** The opened sentence moves the words: a click this soon after takes the word the pointer was on before it opened. */
const OPEN_SETTLE_MS = 400;
const NOW = 'meng-yt-now';
/** In the view of whole sentences: the box shows a whole sentence; a part already said; a part on another page of a long sentence; the last part of a page that is not the last. */
const WHOLE = 'meng-yt-whole';
const SAID = 'meng-yt-said';
const AWAY = 'meng-yt-away';
const MORE = 'meng-yt-more';
/** In the short view: the box shows one piece of a longer sentence of a paused video; the whole sentence opened around its piece. */
const PIECE = 'meng-yt-piece';
const OPEN = 'meng-yt-open';
const DARK = 'rgba(8, 8, 8, .78)';
/** The gap kept between the subtitle and the player's edge or an open panel; the width Meng's panel takes with its margin; the least room a subtitle steps aside into. */
const EDGE = 12;
const PANEL_ROOM = 316 + EDGE;
const ASIDE_MIN = 200;
/** The page's part of the look: what must be in the page's own tree, where the subtitle's text is. Sizes are in `em` of the subtitle's font, which follows the player's size.
 *  YouTube lays its "View products" and "Includes paid promotion" badges in boxes as wide as the player, over the subtitle, which take the pointer where nothing shows: only the badges keep it, and not a label with no link, which YouTube turns off itself. */
const PAGE_CSS = `
#movie_player.meng-yt-on .ytp-caption-window-container, #movie_player.meng-yt-quiet .ytp-caption-window-container { display: none !important; }
#movie_player.ad-showing .meng-yt { display: none !important; }
#movie_player.meng-yt-veiled :is(.meng-yt, .meng-yt-m, .ytp-tooltip) { visibility: hidden !important; }
#movie_player.meng-yt-panel-shown :is(.ytp-fullscreen-quick-actions, .ytp-cards-button, .ytp-cards-teaser) { display: none !important; }
#movie_player.meng-yt-on :is(.ytp-suggested-action, .ytp-paid-content-overlay) { pointer-events: none; }
#movie_player.meng-yt-on :is(.ytp-suggested-action, .ytp-paid-content-overlay) > :is(.ytp-suggested-action-badge, [href]:not([href="#"])) { pointer-events: auto; }
.meng-yt { position: absolute; inset: 0; z-index: 45; pointer-events: none; font-size: var(--meng-yt-size, 20px); }
#movie_player.ytp-fullscreen:has(.ytp-fullscreen-quick-actions > *) .meng-yt { --meng-yt-row: 56px; padding-bottom: 56px; }
.meng-yt-box { position: absolute; left: var(--meng-yt-left, 50%); bottom: calc(var(--meng-yt-bar, 60px) + var(--meng-yt-row, 0px) + .5em + var(--meng-yt-slot, 0em)); transform: translateX(-50%); width: max-content;
  max-width: var(--meng-yt-max, 94%); translate: var(--meng-yt-dx, 0px) var(--meng-yt-dy, 0px); transition: translate .25s cubic-bezier(.2, .8, .2, 1);
  box-sizing: border-box; padding: .2em .6em .28em; border-radius: .35em; background: var(--meng-yt-bg, ${DARK}); color: #fff; font: 500 1em/1.32 ${PAGE_FONT}; letter-spacing: 0;
  text-align: center; text-shadow: var(--meng-yt-shadow, none); pointer-events: auto; cursor: pointer; user-select: text; -webkit-user-select: text; }
.meng-yt-box[hidden] { display: none; }
.meng-yt-box.meng-yt-dragging { transition: none; cursor: grabbing; }
.meng-yt-grip { position: absolute; right: 100%; top: 50%; transform: translateY(-50%); padding-right: .3em; opacity: 0; transition: opacity .12s linear; }
.meng-yt-box:hover .meng-yt-grip, .meng-yt-held .meng-yt-grip, .meng-yt-dragging .meng-yt-grip, .meng-yt-grip:focus-within { opacity: 1; }
.meng-yt-s, .meng-yt-u { display: none; margin: 0; padding: 0; }
.meng-yt-s.${NOW}, .meng-yt-u.${NOW}, .meng-yt-l { display: block; }
.meng-yt-l { overflow-wrap: anywhere; text-wrap: balance; }
.meng-yt-box:is(.${WHOLE}, .${OPEN}) { font-size: .9em; max-width: min(var(--meng-yt-max, 86%), 38em); }
.${WHOLE} .meng-yt-s.${NOW} { overflow-wrap: anywhere; text-wrap: pretty; }
.${WHOLE} .meng-yt-u.${NOW}, .${WHOLE} .meng-yt-u, .${WHOLE} .meng-yt-l { display: inline; }
.${WHOLE} .meng-yt-u { color: rgba(255, 255, 255, .56); transition: color .12s linear; }
.${WHOLE} .meng-yt-u.${SAID} { color: rgba(255, 255, 255, .76); }
.${WHOLE} .meng-yt-u.${NOW} { color: #fff; }
.${WHOLE} .meng-yt-u.${AWAY} { display: none; }
.${WHOLE}.meng-yt-held .meng-yt-u.${AWAY} { display: inline; }
.${WHOLE}:not(.meng-yt-held) .meng-yt-u.${MORE}::after { content: '…'; }
.${PIECE} { padding-inline: 1.2em; }
.${PIECE} .meng-yt-u.${NOW}:not(:first-child) .meng-yt-l:first-child::before, .${PIECE} .meng-yt-u.${NOW}:not(:last-child) .meng-yt-l:last-child::after { content: '…'; position: absolute; }
.${PIECE} .meng-yt-l::before { margin-left: -1em; }
.${OPEN} { min-width: min(var(--meng-yt-piece), var(--meng-yt-max, 94%)); }
.${OPEN} .meng-yt-vi { min-width: 100%; min-height: 1.9em; }
.${OPEN} .meng-yt-u { display: block; }
.${OPEN} .meng-yt-u:not(.${NOW}) { color: rgba(255, 255, 255, .76); animation: meng-yt-in .16s ease-out; }
.${OPEN} .meng-yt-u:not(.${NOW}) .meng-yt-l { display: inline; }
@keyframes meng-yt-in { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .${WHOLE} .meng-yt-u, .meng-yt-box, .meng-yt-grip { transition: none; } .meng-yt-u { animation: none !important; } }
.meng-yt-en ::selection { background: rgba(255, 210, 63, .55); color: #fff; }
.meng-yt-en::highlight(meng-yt-word), .meng-yt-en *::highlight(meng-yt-word) { background-color: rgba(255, 255, 255, .22); }
.meng-yt-en::highlight(meng-mark), .meng-yt-en *::highlight(meng-mark) { text-decoration: underline wavy #ff8f7d 1.5px; text-underline-offset: .2em; }
.meng-yt-en::highlight(meng-pending), .meng-yt-en *::highlight(meng-pending) { text-decoration: underline dotted #f2c078 2px; text-underline-offset: .2em; }
.meng-yt-en::highlight(meng-mark-hot), .meng-yt-en *::highlight(meng-mark-hot) { text-decoration: underline wavy #ff6b57 2px; text-underline-offset: .2em; background-color: rgba(255, 255, 255, .16); }
.meng-yt-tools { position: absolute; left: 50%; bottom: 100%; transform: translateX(-50%); padding-bottom: .3em; display: none; }
.meng-yt-held .meng-yt-tools { display: block; }
:is(html, #movie_player):has(> meng-root[data-meng-popup="open"]) .meng-yt-tools { display: none; }
.meng-yt-vi { position: absolute; left: 50%; top: 100%; transform: translateX(-50%); padding-top: .22em; width: max-content; max-width: min(var(--meng-yt-wide, 600px), 32em); display: none; }
.meng-yt-vi-shown .meng-yt-vi { display: block; }
.meng-yt-menu { position: absolute; right: 12px; bottom: calc(var(--meng-yt-bar, 60px) + 8px); pointer-events: auto; font-size: 14px; }
.meng-yt-pill { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); max-width: 90%; }
.meng-yt-tip { position: absolute; bottom: calc(var(--meng-yt-bar, 60px) + 6px); transform: translateX(-50%); }
.meng-yt-m { display: inline-flex !important; align-items: center; justify-content: center; vertical-align: top; position: relative; }
.meng-yt-m svg { display: block; width: 24px !important; height: 24px !important; padding: 0 !important; flex: none; }
.ytp-big-mode .meng-yt-m svg { width: 32px !important; height: 32px !important; }
.meng-yt-m .meng-yt-f { fill: none; stroke: #fff; stroke-width: 1.8; }
.meng-yt-m .meng-yt-g { fill: none; stroke: #fff; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.meng-yt-m-on .meng-yt-f { fill: ${MENG_COLORS.redDeep}; stroke: ${MENG_COLORS.redDeep}; }
.meng-yt-m-busy svg { animation: meng-yt-pulse .8s ease-in-out infinite alternate; }
.meng-yt-m-dash::after, .meng-yt-m-warn::after { content: ''; position: absolute; left: calc(50% + 5px); top: calc(50% - 12px); width: 10px; height: 10px; border-radius: 50%;
  background: linear-gradient(#101010, #101010) center / 6px 1.6px no-repeat, #c9c7c4; box-shadow: 0 0 0 2px #101010; }
.meng-yt-m-warn::after { background-color: #ffd23f; }
@keyframes meng-yt-pulse { from { opacity: .3; } to { opacity: 1; } }
`;
const TOOLS_CSS = `
div { display: flex; gap: 2px; padding: 3px; border-radius: 999px; background: ${DARK}; }
button { all: unset; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; color: #fff; cursor: pointer; }
button:hover { background: rgba(255, 255, 255, .22); }
button:focus-visible { outline: 2px solid #fff; }
`;
const GRIP_CSS = `
button { all: unset; display: grid; place-items: center; width: 1.1em; min-width: 18px; height: 1.6em; min-height: 26px; border-radius: .3em; background: ${DARK}; color: rgba(255, 255, 255, .8);
  cursor: grab; touch-action: none; }
button:hover { color: #fff; background: rgba(40, 40, 40, .9); }
button:active { cursor: grabbing; }
button:focus-visible { outline: 2px solid #fff; }
svg { display: block; width: 16px; height: 16px; }
`;
/** Lucide's grip-vertical: six dots. */
const GRIP_ICON: Parameters<typeof iconSvg>[0] = [5, 12, 19].flatMap((cy) => [9, 15].map((cx): [string, Record<string, string>] => ['circle', { cx: String(cx), cy: String(cy), r: '1' }]));
const VIETNAMESE_CSS = `
.frame { width: fit-content; margin: auto; padding: .15em .6em .2em; border-radius: .35em; background: var(--meng-yt-bg, ${DARK}); color: #ffe9a8; font: 500 .8em/1.3 ${PAGE_FONT}; text-align: center;
  text-shadow: var(--meng-yt-shadow, none); cursor: default; user-select: none; }
.text { text-wrap: pretty; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.whole .text { display: block; }
button { all: unset; padding: .2em .9em .26em; border-radius: 999px; background: ${DARK}; color: #fff; font: 500 .8em/1.34 ${PAGE_FONT}; cursor: pointer; }
button:hover { background: rgba(40, 40, 40, .92); }
button:focus-visible { outline: 2px solid #fff; }
[hidden] { display: none; }
`;
const PILL_CSS = `div { padding: 6px 12px; border-radius: 14px; background: rgba(8, 8, 8, .85); color: #fff; font: 500 13px/1.4 ${PAGE_FONT}; text-align: center; text-wrap: balance; }`;
/** Meng's tooltip on its M button, drawn as YouTube draws its own: at once, dark, above the controls. */
const TIP_CSS = `div { padding: 5px 9px; border-radius: 4px; background: rgba(28, 28, 28, .9); color: #fff; font: 500 13px/18px ${PAGE_FONT}; white-space: nowrap; }`;
/** The videos whose "no English captions" notice the reader has seen in this tab: it shows once a video. */
const noticed = new Set<string>();
const WORD = /[\p{L}\p{M}\p{N}'’-]/u;
/** Past this length a lookup is a passage, at a passage's price (`deriveKeys`): of a longer chain of words joined by hyphens, a click takes the one link under the pointer. */
const WORD_MAX = 40;
const MODES: readonly VietnameseMode[] = ['paused', 'always', 'off'];
const VIEWS: readonly VideoView[] = ['sentence', 'short'];
const BACKGROUNDS: Record<VideoBackground, { fill: string; shadow: string }> = {
  dark: { fill: DARK, shadow: 'none' },
  soft: { fill: 'rgba(8, 8, 8, .42)', shadow: '0 0 3px rgba(0, 0, 0, .6)' },
  none: { fill: 'transparent', shadow: '0 0 2px #000, 0 0 2px #000, 0 0 3px #000, 0 0 5px #000, 0 1px 4px #000' },
};

/** Loads a file of the extension the first time it is wanted. A load that failed, as after the extension was reloaded under the page, is tried again the next
 *  time. */
const lazy = <T>(load: () => Promise<T>): (() => Promise<T>) => {
  let loading: Promise<T> | null = null;
  return () => (loading ??= load().catch((error: unknown) => {
    loading = null;
    throw error;
  }));
};
/** The settings panel and the subtitle's drag. */
const panelModule = lazy(async () => import(/* @vite-ignore */ chrome.runtime.getURL('video-panel.js')) as Promise<typeof import('./video-panel.ts')>);
/** The AI button at the end of the Vietnamese line. */
const aiModule = lazy(async () => import(/* @vite-ignore */ chrome.runtime.getURL('video-ai.js')) as Promise<typeof import('./video-ai.ts')>);

const sleep = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });
/** Reads until there is a value or `ms` have passed. */
async function until<T>(read: () => T | null | undefined | false, ms: number, every = 250): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== null && value !== undefined && value !== false) return value;
    if (Date.now() >= end) return null;
    await sleep(every);
  }
}
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};
/** Meng's own controls sit in closed shadow roots under `<meng-root>`, which the page's surface skips: they are not text of the page, and the page's rules do not reach them. */
function shadowed(className: string, css: string): { host: HTMLElement; root: ShadowRoot } {
  const host = document.createElement('meng-root');
  host.className = className;
  host.dataset.mengRoot = 'video';
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];
  return { host, root };
}
const send = (request: ContentRequest): void => {
  try {
    void (chrome.runtime.sendMessage(request) as Promise<unknown>).catch(() => {});
  } catch {}
};
/** A request whose answer the panel waits for. A background that does not answer, or an extension reloaded under the page, fails it. */
const ask = async <T>(request: ContentRequest): Promise<T> => {
  const reply = await (chrome.runtime.sendMessage(request) as Promise<Reply<T> | undefined>);
  if (reply === undefined || !reply.ok) throw new Error(reply === undefined ? 'no answer' : reply.error.code);
  return reply.value;
};

/** The player's own requests for captions, by video: the newest address of each. Watched from the first watch page of this tab. The player asks only while its CC
 *  is on, and Meng waits for that: it never presses CC itself, since the reader alone decides whether a video shows captions (Đông, 18/12/2026). */
const requests = new Map<string, string>();
let watching = false;
function watchRequests(): void {
  if (watching) return;
  watching = true;
  const note = (address: string): void => {
    if (!address.includes('/api/timedtext')) return;
    try {
      const id = new URL(address).searchParams.get('v');
      if (id !== null) requests.set(id, address);
    } catch {}
  };
  for (const [, address] of life().given.captions ?? []) note(address);
  // The buffer of past requests is often full on YouTube, so the observer's `buffered` entries are only a head start.
  const observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) note(entry.name); });
  observer.observe({ type: 'resource', buffered: true });
  onEnd(() => observer.disconnect());
}
const askTracks = (): Promise<TrackList | null> => new Promise((done) => {
  const finish = (list: TrackList | null): void => {
    clearTimeout(timer);
    document.removeEventListener(TRACKS_ANSWER, heard);
    done(list);
  };
  const heard = (event: Event): void => {
    let answer: unknown = null;
    try {
      answer = JSON.parse(String((event as CustomEvent<unknown>).detail));
    } catch {}
    finish(trackListOf(answer, location.origin));
  };
  const timer = setTimeout(() => finish(null), 1000);
  document.addEventListener(TRACKS_ANSWER, heard);
  document.dispatchEvent(new Event(TRACKS_WANTED));
});

type State = 'off' | 'preparing' | 'on' | 'failed' | 'none';
/** `written`: the Vietnamese is the video's own written track, not YouTube's translation. */
interface Track { sentences: Sentence[]; units: Array<Unit & { sentence: number; page: number; element: HTMLElement }>; heard: boolean; translation: (() => Promise<Timed[]>) | null; translated: boolean; written: boolean }
interface Open { id: string; player: HTMLElement; guest: Guest; prefs(next: ExtensionPrefs): void; close(): void }

function openVideo(id: string, surface: Surfaced, player: HTMLElement, video: HTMLVideoElement, first: ExtensionPrefs): Open {
  // `content.js` runs on the page before `youtube.js` and made the page's stage.
  const stage = pageStage();
  const stop = new AbortController();
  const { signal } = stop;
  let locale: Locale = first.locale;
  let t = translator(locale);
  // Read again here: a background of an older build, still running after an update, sends prefs without the fields this script knows.
  let prefs = videoPrefsOf(first.video);
  let state: State = 'off';
  /** What the video's tracks give Meng, once the player's list for this video is read. */
  let offer: Offer | null = null;
  let track: Track | null = null;
  let shown = -1;
  /** Each `enable` and `disable` takes a turn; an older `enable` still waiting on YouTube gives up when it sees a newer one. */
  let turn = 0;

  const layer = make('div', 'meng-yt');
  const box = make('div', 'meng-yt-box');
  const english = make('div', 'meng-yt-en');
  english.lang = 'en';
  english.translate = false;
  const tools = shadowed('meng-yt-tools', TOOLS_CSS);
  const vietnamese = shadowed('meng-yt-vi', VIETNAMESE_CSS);
  // The cut to two lines is on the text, inside the padded frame: a cut on the frame itself lets the top of the third line show in its padding.
  const vietnameseFrame = make('div', 'frame');
  const vietnameseLine = make('div', 'text');
  vietnameseLine.lang = 'vi';
  vietnameseFrame.append(vietnameseLine);
  /** Stands where the Vietnamese does under a piece of a sentence: half a sentence is not translated. */
  const openButton = make('button', '');
  openButton.type = 'button';
  vietnamese.root.append(vietnameseFrame, openButton);
  const pill = shadowed('meng-yt-pill', PILL_CSS);
  const tip = shadowed('meng-yt-tip', TIP_CSS);
  const menu = shadowed('meng-yt-menu', '');
  // The lookup card opens over this box, on the picture, not over the line under the word.
  box.dataset.mengClear = '';
  box.hidden = true;
  const grip = shadowed('meng-yt-grip', GRIP_CSS);
  const gripButton = document.createElement('button');
  gripButton.type = 'button';
  gripButton.append(iconSvg(GRIP_ICON, { size: 16 }));
  grip.root.append(gripButton);
  box.append(grip.host, tools.host, english, vietnamese.host);
  layer.append(box);
  player.append(layer);

  const mButton = make('button', 'ytp-button meng-yt-m');
  mButton.type = 'button';
  const SVG = 'http://www.w3.org/2000/svg';
  const glyph = document.createElementNS(SVG, 'svg');
  glyph.setAttribute('viewBox', '0 0 24 24');
  glyph.setAttribute('aria-hidden', 'true');
  const frame = document.createElementNS(SVG, 'rect');
  for (const [name, value] of Object.entries({ x: '3.5', y: '4.5', width: '17', height: '15', rx: '3.5', class: 'meng-yt-f' })) frame.setAttribute(name, value);
  const letter = document.createElementNS(SVG, 'path');
  letter.setAttribute('d', 'M8.2 15.6V8.4l3.8 4.5 3.8-4.5v7.2');
  letter.setAttribute('class', 'meng-yt-g');
  glyph.append(frame, letter);
  mButton.append(glyph);
  mButton.setAttribute('aria-haspopup', 'dialog');
  mButton.setAttribute('aria-expanded', 'false');
  const beside = player.querySelector('.ytp-subtitles-button') ?? player.querySelector('.ytp-settings-button');
  if (beside?.parentElement) beside.parentElement.insertBefore(mButton, beside);
  else player.querySelector('.ytp-right-controls')?.prepend(mButton);
  // In fullscreen the lookup card goes inside the player, next to the subtitle, whatever element YouTube put in fullscreen (`popup.ts`).
  player.dataset.mengHome = '';

  /** The size YouTube gives its own captions on a player this big (4.4% of its height, measured on YouTube, 18/12/2026), times the step the reader chose. */
  const measure = (): void => {
    const { clientWidth: width, clientHeight: height } = player;
    const film = Math.min(height * 0.05, (width * 0.9) / 21, 44);
    const bar = player.querySelector('.ytp-chrome-bottom')?.clientHeight ?? 48;
    layer.style.setProperty('--meng-yt-size', `${Math.max(11, film * (VIDEO_SIZES[prefs.size] ?? 1)).toFixed(1)}px`);
    layer.style.setProperty('--meng-yt-bar', `${bar}px`);
    layer.style.setProperty('--meng-yt-room', `${Math.max(120, height - bar - 20)}px`);
    layer.style.setProperty('--meng-yt-panel-max', `${Math.max(220, width - 24)}px`);
    const { fill, shadow } = BACKGROUNDS[prefs.background];
    layer.style.setProperty('--meng-yt-bg', fill);
    layer.style.setProperty('--meng-yt-shadow', shadow);
    aside();
  };
  /** YouTube's own menus on this player (⚙, the share panel) and its right-click menu, each a `.ytp-popup` that YouTube hides with `display: none`: the open
   *  one, or null. A popup of another player on the page, such as the mini player's, is not this player's. */
  const hostMenu = (): HTMLElement | null => [...player.querySelectorAll<HTMLElement>('.ytp-popup'), ...document.querySelectorAll<HTMLElement>('.ytp-contextmenu')]
    .find((one) => one.checkVisibility()) ?? null;
  const settingsButton = (): HTMLElement | null => player.querySelector<HTMLElement>('.ytp-settings-button');
  /** Closes YouTube's ⚙ menu, as a click outside it would: its own button toggles it. Another menu of YouTube's is left to YouTube. */
  const closeHostMenu = (): void => {
    if (hostMenu()?.classList.contains('ytp-settings-menu') === true) settingsButton()?.click();
  };
  /** The left edge of a panel open on the player, Meng's or YouTube's ⚙ menu, from the player's left, or null. Meng's panel is loaded on its first press:
   *  until it draws, it takes the width it will have. */
  const panelLeft = (): number | null => {
    const open = panelOpen ? menu.host : hostMenu();
    if (open === null || !open.isConnected || !player.contains(open)) return null;
    const rect = open.getBoundingClientRect();
    const frame = player.getBoundingClientRect();
    return (rect.width > 0 ? rect.left : frame.right - PANEL_ROOM) - frame.left;
  };
  /** The subtitle steps aside from a panel open on the player rather than run under it: it keeps to the room left of the panel, with its grip. Where that room
   *  is too narrow for a line, as on a small player, it stays where it is. */
  const aside = (): void => {
    const { width } = player.getBoundingClientRect();
    const left = panelLeft();
    const gripWidth = grip.host.getBoundingClientRect().width;
    const room = left === null ? -1 : left - 2 * EDGE - gripWidth;
    if (room >= ASIDE_MIN) {
      layer.style.setProperty('--meng-yt-left', `${(EDGE + gripWidth + room / 2).toFixed(1)}px`);
      layer.style.setProperty('--meng-yt-max', `${Math.round(room)}px`);
      layer.style.setProperty('--meng-yt-wide', `${Math.round(room)}px`);
    } else {
      layer.style.removeProperty('--meng-yt-left');
      layer.style.removeProperty('--meng-yt-max');
      layer.style.setProperty('--meng-yt-wide', `${Math.round(width * 0.94)}px`);
    }
    place();
  };

  /** Where the reader dragged the subtitle, in % of the player from its own place, so it stays put when the player grows or goes full screen. Kept for this
   *  video only: the next video, or a double click on the grip, puts it back (Đông, 19/12/2026, canvas "Meng làm khách trên trang"). YouTube's own captions
   *  can be dragged too, and Meng's take their place. `drawn` is where it stands, in px: a longer sentence, the Vietnamese line or an open panel may keep it
   *  short of where the reader put it, and the next shorter sentence goes back there. */
  const offset = { x: 0, y: 0 };
  let drawn = { x: 0, y: 0 };
  /** The box of the subtitle with all that goes with it, as drawn now: its grip at the left, its tools above, its Vietnamese line below. */
  const whole = (): { left: number; right: number; top: number } => {
    const boxes = [box, grip.host, tools.host, vietnamese.host].map((one) => one.getBoundingClientRect()).filter((one) => one.width > 0 && one.height > 0);
    return { left: Math.min(...boxes.map((one) => one.left)), right: Math.max(...boxes.map((one) => one.right)), top: Math.min(...boxes.map((one) => one.top)) };
  };
  /** What `place` reads from the page: the player, where the subtitle's whole box would stand at its own place, and the right edge of its room. */
  type Room = { frame: DOMRect; home: { left: number; right: number; top: number } | null; right: number };
  const roomNow = (): Room | null => {
    const frame = player.getBoundingClientRect();
    if (frame.width === 0 || frame.height === 0) return null;
    if (box.hidden) return { frame, home: null, right: frame.width };
    // Where it would stand at its own place, from where it stands now: the translate read is the one drawn, midway through its transition too.
    const [nowX = 0, nowY = 0] = getComputedStyle(box).translate.split(' ').map((one) => Number.parseFloat(one) || 0);
    const now = whole();
    const home = { left: now.left - nowX - frame.left, right: now.right - nowX - frame.left, top: now.top - nowY - frame.top };
    return { frame, home, right: Math.min(frame.width, panelLeft() ?? frame.width) - EDGE };
  };
  /** Draws the subtitle at its offset, kept with all that goes with it inside the picture and left of an open panel, above the player's controls and never
   *  lower than its own place. Called again whenever the subtitle or the player changes size, so a longer sentence never runs out of the picture. A drag
   *  passes the room it measured when it began, so a move of the pointer reads nothing from YouTube's heavy page. */
  const place = (room = roomNow()): void => {
    if (room === null) return;
    const { frame, home } = room;
    let x = (offset.x / 100) * frame.width;
    let y = (offset.y / 100) * frame.height;
    if (home !== null) {
      // Too wide for the room, it keeps to the left edge.
      x = Math.max(Math.min(x, room.right - home.right), EDGE - home.left);
      y = Math.min(Math.max(y, EDGE - home.top), 0);
    }
    if (Math.abs(x - drawn.x) < 0.5 && Math.abs(y - drawn.y) < 0.5) return;
    drawn = { x, y };
    layer.style.setProperty('--meng-yt-dx', `${x.toFixed(1)}px`);
    layer.style.setProperty('--meng-yt-dy', `${y.toFixed(1)}px`);
    if (surface.cardOpen()) surface.moved();
  };
  /** Where it stands, in % of the player: a drag or a key starts from what the reader sees. */
  const standing = (frame: DOMRect = player.getBoundingClientRect()): { x: number; y: number } => {
    const { width, height } = frame;
    return width === 0 || height === 0 ? { ...offset } : { x: (drawn.x / width) * 100, y: (drawn.y / height) * 100 };
  };
  const moveTo = (x: number, y: number): void => {
    Object.assign(offset, dropAt(x, y));
    place();
  };
  /** The drag itself is in `video-panel.js`, loaded once the pointer or a key reaches the grip, so a video that is only watched never pays for it. `pressed` is the
   *  pointer of a press on the grip until its drag ends. */
  let pressed: number | null = null;
  let dragRoom: Room | null = null;
  const subtitleDrag: SubtitleDrag = {
    box, signal,
    begin: () => {
      dragRoom = roomNow();
      return dragRoom === null ? null : { ...standing(dragRoom.frame), width: dragRoom.frame.width, height: dragRoom.frame.height };
    },
    move: (x, y) => {
      offset.x = x;
      offset.y = y;
      place(dragRoom ?? undefined);
    },
    drop: () => moveTo(offset.x, offset.y),
    done: () => {
      pressed = null;
      dragRoom = null;
    },
  };
  grip.host.addEventListener('pointerenter', () => { void panelModule().catch(() => {}); }, { signal });
  gripButton.addEventListener('pointerdown', (event) => {
    if (!event.isTrusted || event.button !== 0 || pressed !== null) return;
    event.preventDefault();
    pressed = event.pointerId;
    void panelModule().then((module) => module.dragSubtitle(event, subtitleDrag), () => { pressed = null; });
  });
  gripButton.addEventListener('dblclick', () => moveTo(0, 0));
  // From the keyboard: the arrows move it a step from where it stands, Home puts it back.
  gripButton.addEventListener('keydown', (event) => {
    if (!/^(Arrow|Home$)/.test(event.key)) return;
    event.preventDefault();
    void panelModule().then((module) => module.nudgeSubtitle(event.key, subtitleDrag), () => {});
  });
  // A press on the grip is not a lookup, nor the player's play or pause.
  for (const type of ['click', 'dblclick', 'mousedown', 'keydown']) grip.host.addEventListener(type, (event) => { if (type !== 'keydown' || (event as KeyboardEvent).key !== 'Escape') event.stopPropagation(); });

  const ad = (): boolean => player.classList.contains('ad-showing');
  /** The pointer is on the subtitle; Meng paused the video for it; the reader took the video back while still on it, so the hover does not pause again until the pointer has left. */
  let inside = false;
  /** The pointer last moved on the subtitle itself, not on its grip or its tools, where a rest opens nothing: the box grows over them. */
  let onWords = false;
  // The version before may have paused it, and left that for this one to end (`Handover`).
  const { given } = life();
  const { again } = given;
  delete given.again;
  let held = again !== undefined && video.paused;
  let released = false;
  /** The play or pause Meng itself just asked for, so the video's event is not read as the reader's. */
  let expecting: 'play' | 'pause' | null = null;
  /** The sentence of the last lookup: when Meng resumes the video after it, the sentence plays again from its start. */
  let lookedUp: number | null = null;
  /** The unit of the word whose card is open, kept on screen while the card is: the card stands on its word, and a subtitle gone from under it would leave the
   *  card open out of sight, where the next Esc would go to it. -1 when no card of a subtitle word is open. */
  let pinned = -1;
  /** In the short view: the whole sentence is opened up around its piece, and when it was; where the pointer last moved to, and the word there. */
  let open = false;
  let openedAt = 0;
  /** Null while its file loads, or when the load failed. */
  let ai: VideoAi | null | undefined;
  let pointer = { x: 0, y: 0 };
  let aim: Range | null = null;
  let entering: ReturnType<typeof setTimeout> | null = null;
  let leaving: ReturnType<typeof setTimeout> | null = null;
  let pillTimer: ReturnType<typeof setTimeout> | null = null;

  /** The unit whose text holds `node`, or -1. */
  const unitOf = (node: Node): number => {
    const element = (node instanceof Element ? node : node.parentElement)?.closest('.meng-yt-u');
    return track?.units.findIndex((unit) => unit.element === element) ?? -1;
  };
  /** The units of the sentence that unit `index` is part of, which lie together. */
  const around = (index: number): Track['units'] => {
    const units = track?.units ?? [];
    const sentence = units[index]?.sentence;
    let from = index;
    while (from > 0 && units[from - 1]!.sentence === sentence) from--;
    let to = index;
    while (to < units.length && units[to]!.sentence === sentence) to++;
    return units.slice(from, to);
  };
  /** The translation under unit `index`: its own part in the short view; once the sentence is opened there, and in the view of whole sentences, the whole sentence's,
   *  or its page's while a long one plays.
   *  A sentence's units hold either the same whole translation or each its own part of it (`withVietnamese`), so the distinct ones, in order, make up the text. */
  const vietnameseOf = (index: number): string => {
    const unit = track?.units[index];
    if (unit === undefined || unit.vietnamese === null) return '';
    if (prefs.view !== 'sentence' && !open) return unit.vietnamese;
    const whole = open || inside || video.paused;
    return [...new Set(around(index).filter((one) => whole || one.page === unit.page).map((one) => one.vietnamese ?? ''))].join(' ').trim();
  };
  const reflect = (): void => {
    const unit = shown === -1 ? null : track?.units[shown] ?? null;
    // The short view keeps the line's place on a video with no translation too: the button that opens a sentence stands there.
    const slot = track !== null && (track.translation !== null || prefs.view === 'short') && prefs.vietnamese !== 'off';
    const part = prefs.view === 'short' && unit !== null && around(shown).length > 1;
    open &&= part;
    const piece = part && !open && video.paused;
    // An opened sentence with no Vietnamese keeps the empty line, or the pointer that pressed the button there would be off the subtitle.
    const visible = slot && unit !== null && (piece || open || (unit.vietnamese !== null && (prefs.vietnamese === 'always' || video.paused)));
    box.classList.toggle('meng-yt-held', inside || video.paused);
    box.classList.toggle(WHOLE, prefs.view === 'sentence');
    box.classList.toggle(PIECE, piece);
    box.classList.toggle(OPEN, open);
    box.classList.toggle('meng-yt-vi-shown', visible);
    vietnameseFrame.hidden = piece || unit?.vietnamese == null;
    openButton.hidden = !piece;
    const whole = visible && (video.paused || open);
    const plain = shown === -1 ? '' : vietnameseOf(shown);
    if (visible && plain !== '' && ai === undefined) {
      ai = null;
      void aiModule().then((module) => {
        ai = module.createVideoAi(panelHost, { root: vietnamese.root, frame: vietnameseFrame, text: vietnameseLine, signal, opened: () => openedAt, redraw: reflect });
        reflect();
      }, () => {});
    }
    const said = ai?.line(plain, !piece && (whole || inside)) ?? plain;
    if (vietnameseLine.textContent !== said) vietnameseLine.textContent = said;
    // A Vietnamese line longer than two lines is cut while the video plays, so the subtitle keeps its height. Paused, it shows whole, and the subtitle moves up
    // by what it needs over the two lines kept for it, so it never runs under the player's controls.
    vietnameseFrame.classList.toggle('whole', whole);
    layer.style.setProperty('--meng-yt-slot', !slot ? '0em' : whole ? `max(2.5em, ${vietnamese.host.offsetHeight}px - .1em)` : '2.5em');
    // The subtitle may have moved under a still pointer: an open card follows its word.
    if (surface.cardOpen()) surface.moved();
  };
  const sized = new ResizeObserver(() => {
    measure();
    reflect();
  });
  sized.observe(player);
  // A longer sentence, the Vietnamese line or the tools that show on a pause change the subtitle's size: it is kept inside the picture again before it paints.
  const fitted = new ResizeObserver(() => place());
  for (const one of [layer, box, tools.host, vietnamese.host]) fitted.observe(one);
  /** The subtitle leaves the open card's word: the card closes for real, and the video stays as the reader has it. */
  const letGo = (): void => {
    pinned = -1;
    if (!surface.cardOpen()) return;
    lookedUp = null;
    held = false;
    surface.closeCard();
  };
  const show = (index: number): void => {
    // The sentences stay after the captions are turned off, but nothing of them shows until Meng's subtitles are on again.
    if (index !== -1 && state !== 'on') index = -1;
    if (pinned !== -1 && index !== pinned) letGo();
    if (index === shown || track === null) return;
    const before = shown === -1 ? null : track.units[shown]!;
    const next = index === -1 ? null : track.units[index]!;
    before?.element.classList.remove(NOW);
    if (before?.sentence !== next?.sentence) {
      before?.element.parentElement?.classList.remove(NOW);
      open = false;
      // A seek of a paused video brings another sentence under a pointer that rests there already.
      if (inside && video.paused) wait();
    }
    next?.element.classList.add(NOW);
    next?.element.parentElement?.classList.add(NOW);
    // The parts already said dim less than the parts to come; the other pages of a long sentence wait until the video stops.
    if (next !== null) for (const one of around(index)) {
      one.element.classList.toggle(SAID, one.from < next.from);
      one.element.classList.toggle(AWAY, one.page !== next.page);
    }
    shown = index;
    box.hidden = index === -1;
    CSS.highlights.delete('meng-yt-word');
    reflect();
  };
  const sync = (): void => {
    if (track === null || state !== 'on') return;
    const time = video.currentTime * 1000;
    if (pinned !== -1 && surface.cardOpen() && holds(track.sentences[track.units[pinned]!.sentence]!, time, video.paused)) {
      show(pinned);
      return;
    }
    // With the hover pause off, the sentence under the pointer stays while the video plays on, and catches up once the pointer leaves.
    if (inside && !prefs.hoverPause && shown !== -1 && !video.paused) return;
    let index = unitAt(track.units, time);
    // A video paused in the silence after a sentence keeps the sentence on screen, to be read and looked up.
    if (index === -1 && video.paused && shown !== -1 && time >= track.units[shown]!.from - 200 && time < track.units[shown]!.to + 3000) index = shown;
    // A whole sentence stays through a long pause inside it.
    if (index === -1 && prefs.view === 'sentence' && shown !== -1) {
      const sentence = track.sentences[track.units[shown]!.sentence]!;
      if (time >= sentence.from && time < sentence.to) index = shown;
    }
    show(index);
  };
  let looping = false;
  const loop = (): void => {
    looping = false;
    if (signal.aborted || track === null || state !== 'on') return;
    sync();
    if (video.paused || video.ended) return;
    looping = true;
    if (typeof video.requestVideoFrameCallback === 'function') video.requestVideoFrameCallback(loop);
    else requestAnimationFrame(loop);
  };
  const follow = (): void => { if (!looping) loop(); };

  const pause = (): void => {
    if (video.paused) return;
    expecting = 'pause';
    held = true;
    video.pause();
  };
  const play = (): void => {
    held = false;
    if (!video.paused) return;
    expecting = 'play';
    void video.play().catch(() => { expecting = null; });
  };
  const selecting = (): boolean => {
    const selection = document.getSelection();
    return selection !== null && !selection.isCollapsed && english.contains(selection.anchorNode);
  };
  /** The words must stay where they are: a card stands on one, or some are selected or being dragged over. */
  const busy = (): boolean => surface.cardOpen() || selecting() || box.matches('div:active');
  /** Opens the whole sentence around its piece, in the short view. The box stays at least as wide as the piece's, so a pointer at the end of a line does not fall
   *  out of it. The word under the pointer is read again: the subtitle may have changed since the last move. */
  const unfold = (): void => {
    aim = wordAt(pointer.x, pointer.y);
    box.style.setProperty('--meng-yt-piece', `${box.offsetWidth}px`);
    open = true;
    openedAt = Date.now();
    CSS.highlights.delete('meng-yt-word');
    reflect();
  };
  openButton.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!event.isTrusted) return;
    unfold();
    // Pressed from the keyboard: the button is gone now, and the focus with it.
    if (event.detail === 0) tools.root.querySelectorAll('button')[1]?.focus();
  });
  /** The pointer has rested on the subtitle: the video pauses, and in the short view the whole sentence opens if the pointer is on the words or the line under them
   *  (`onWords`), unless the video plays on past it. */
  const rest = (): void => {
    if (!inside) return;
    if (prefs.hoverPause && !released && !ad()) pause();
    if (!onWords || open || prefs.view !== 'short' || (prefs.hoverPause && !video.paused)) return;
    if (busy()) entering = setTimeout(rest, 500);
    else unfold();
  };
  const wait = (): void => {
    if (entering !== null) clearTimeout(entering);
    entering = setTimeout(rest, video.paused ? OPEN_REST_MS : HOVER_REST_MS);
  };
  /** Folds an opened sentence and gives the video back once nothing holds them: the pointer has left the subtitle, no card is open and no text of it is selected. After
   *  a lookup the sentence plays again from its start. */
  const settle = (): void => {
    if (signal.aborted || inside || !(held || open)) return;
    if (busy()) {
      leaving = setTimeout(settle, 500);
      return;
    }
    open = false;
    if (!held) {
      reflect();
      return;
    }
    if (prefs.replay && lookedUp !== null && track?.sentences[lookedUp] !== undefined) video.currentTime = track.sentences[lookedUp]!.from / 1000;
    lookedUp = null;
    play();
  };
  const go = (step: -1 | 0 | 1): void => {
    if (track === null || ad()) return;
    const time = video.currentTime * 1000;
    const current = shown !== -1 ? track.units[shown]!.sentence : track.sentences.findLastIndex((sentence) => sentence.from <= time);
    const target = track.sentences[Math.min(Math.max(current + step, 0), track.sentences.length - 1)];
    if (target === undefined) return;
    lookedUp = null;
    if (inside) released = true;
    document.getSelection()?.removeAllRanges();
    video.currentTime = target.from / 1000;
    play();
    sync();
  };

  const wordAt = (x: number, y: number): Range | null => {
    const caret = document.caretPositionFromPoint(x, y);
    const node = caret?.offsetNode;
    if (!(node instanceof Text) || !english.contains(node)) return null;
    let from = Math.min(caret!.offset, node.length);
    let to = from;
    while (from > 0 && WORD.test(node.data[from - 1]!)) from--;
    while (to < node.length && WORD.test(node.data[to]!)) to++;
    if (to - from > WORD_MAX) {
      const at = Math.min(Math.max(caret!.offset, from), to - 1);
      const before = node.data.lastIndexOf('-', at - 1);
      const after = node.data.indexOf('-', at);
      if (before >= from) from = before + 1;
      if (after !== -1 && after < to) to = after;
    }
    if (from >= to) return null;
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    const rect = range.getBoundingClientRect();
    return x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 2 && y <= rect.bottom + 2 ? range : null;
  };
  let pointing = false;
  box.addEventListener('mousemove', (event) => {
    // Chrome sends a mouse move with no movement when the layout changes under a still pointer: a subtitle that grows under it is not a hover.
    if (!event.isTrusted || (event.movementX === 0 && event.movementY === 0)) return;
    pointer = { x: event.clientX, y: event.clientY };
    if (!pointing) {
      pointing = true;
      requestAnimationFrame(() => {
        pointing = false;
        aim = inside ? wordAt(pointer.x, pointer.y) : null;
        if (aim === null) CSS.highlights.delete('meng-yt-word');
        else CSS.highlights.set('meng-yt-word', new Highlight(aim));
      });
    }
    // Each move starts the wait again: only a pointer that rests pauses the video.
    onWords = event.target !== grip.host && event.target !== tools.host;
    wait();
    if (inside) return;
    inside = true;
    if (leaving !== null) clearTimeout(leaving);
    reflect();
  }, { signal });
  box.addEventListener('mouseleave', () => {
    CSS.highlights.delete('meng-yt-word');
    if (!inside) return;
    inside = false;
    released = false;
    if (entering !== null) clearTimeout(entering);
    leaving = setTimeout(settle, HOVER_RESUME_MS);
    sync();
    reflect();
  }, { signal });
  // The player takes a click as play or pause and a double click as fullscreen. On the subtitle a click is a lookup, and a drag selects a phrase for the M dot.
  box.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!event.isTrusted || event.button !== 0 || event.detail > 1 || selecting()) return;
    const word = open && Date.now() - openedAt < OPEN_SETTLE_MS ? aim : english.contains(event.target as Node) ? wordAt(event.clientX, event.clientY) : null;
    if (word === null) return;
    // YouTube never hears this click, so its ⚙ menu would stay open over the card.
    closeHostMenu();
    surface.lookUpAt(word);
  }, { signal });
  box.addEventListener('dblclick', (event) => event.stopPropagation(), { signal });

  const drawTools = (): void => {
    const row = make('div', '');
    // Each key written whole, so the build keeps only the messages this file names (`VIDEO_MESSAGES`).
    for (const [name, key, step] of [['previous', 'video.previous', -1], ['replay', 'video.replay', 0], ['next', 'video.next', 1]] as const) {
      const one = make('button', '');
      one.type = 'button';
      one.title = t(key);
      one.setAttribute('aria-label', one.title);
      one.append(iconSvg(VIDEO_ICONS[name], { size: 16 }));
      one.addEventListener('click', (event) => { if (event.isTrusted) go(step); });
      row.append(one);
    }
    tools.root.replaceChildren(row);
    openButton.textContent = t('video.whole');
    gripButton.title = t('video.grip');
    gripButton.setAttribute('aria-label', gripButton.title);
  };
  drawTools();
  // A key pressed on one of Meng's buttons is for that button: the player would take Space as play and pause as well.
  for (const host of [tools.host, vietnamese.host, menu.host]) host.addEventListener('keydown', (event) => { if (event.key !== 'Escape') event.stopPropagation(); }, { signal });
  // Esc gives the keys back to the player.
  for (const { host, root } of [tools, vietnamese, grip]) host.addEventListener('keydown', (event) => { if (event.key === 'Escape') (root.activeElement as HTMLElement | null)?.blur(); }, { signal });
  for (const host of [tools.host, menu.host]) {
    host.addEventListener('click', (event) => event.stopPropagation(), { signal });
    host.addEventListener('dblclick', (event) => event.stopPropagation(), { signal });
  }

  const typing = (event: Event): boolean => {
    const target = event.composedPath()[0];
    return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
  };
  const STEPS: Partial<Record<string, -1 | 0 | 1>> = { KeyA: -1, KeyS: 0, KeyD: 1 };
  window.addEventListener('keydown', (event) => {
    if (!event.isTrusted || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const step = STEPS[event.code];
    if (step === undefined || state !== 'on' || event.repeat || typing(event) || ad()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    go(step);
  }, { capture: true, signal });
  // YouTube locks CC on a video with no captions, and neither its button nor the C key does anything: Meng tells why, once (`notice`).
  window.addEventListener('keydown', (event) => {
    if (event.isTrusted && event.code === 'KeyC' && !event.ctrlKey && !event.metaKey && !event.altKey && !typing(event) && offer?.kind === 'empty') notice();
  }, { capture: true, signal });
  player.addEventListener('pointerdown', (event) => {
    const box = ccButton()?.getBoundingClientRect();
    if (event.isTrusted && offer?.kind === 'empty' && box !== undefined && event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom) notice();
  }, { capture: true, signal });
  window.addEventListener('mousedown', (event) => { if (panelOpen && event.target !== menu.host && event.target !== mButton && !mButton.contains(event.target as Node)) closePanel(); }, { capture: true, signal });

  video.addEventListener('play', () => {
    if (expecting === 'play') expecting = null;
    else {
      // The reader started the video: it is theirs again, from where it stands.
      held = false;
      lookedUp = null;
      if (inside) released = true;
    }
    open = false;
    follow();
    reflect();
  }, { signal });
  video.addEventListener('pause', () => {
    if (expecting === 'pause') expecting = null;
    else held = false;
    sync();
    reflect();
  }, { signal });
  video.addEventListener('seeked', sync, { signal });
  video.addEventListener('timeupdate', () => { if (video.paused) sync(); }, { signal });

  const say = (what: string | HTMLElement | null, ms: number | null): void => {
    if (pillTimer !== null) clearTimeout(pillTimer);
    pillTimer = null;
    if (what === null) {
      pill.host.remove();
      return;
    }
    stage.saying('pill');
    pill.root.replaceChildren(typeof what === 'string' ? make('div', '', what) : what);
    layer.append(pill.host);
    if (ms !== null) pillTimer = setTimeout(() => pill.host.remove(), ms);
  };
  const setState = (next: State): void => {
    state = next;
    mButton.classList.toggle('meng-yt-m-on', next === 'on');
    mButton.classList.toggle('meng-yt-m-busy', next === 'preparing');
    mark();
    player.classList.toggle('meng-yt-on', next === 'on');
    layer.dataset.mengVideo = next;
    if (next !== 'on') show(-1);
    if (next === 'failed') say(t('video.failed'), 7000);
    else if (next === 'preparing') pillTimer = setTimeout(() => { if (state === 'preparing') say(t('video.preparing'), null); }, 700);
    else say(null, null);
    drawPanel();
  };

  /** The M button's sign of a video Meng has nothing to join for (a grey dot with a dash, always there, still) or whose captions it failed to get (amber), and
   *  the words of its tooltip. */
  const why = (): 'none' | 'empty' | 'live' | 'failed' | null => (state === 'failed' ? 'failed' : offer === null || offer.kind === 'english' ? null : offer.kind);
  const mark = (): void => {
    const now = why();
    mButton.classList.toggle('meng-yt-m-dash', now !== null && now !== 'failed');
    mButton.classList.toggle('meng-yt-m-warn', now === 'failed');
    mButton.setAttribute('aria-label', t(now === null ? 'video.button' : now === 'failed' ? 'video.tip.failed' : `video.notice.${now}`));
    if (tip.host.isConnected) showTip();
  };
  const showTip = (): void => {
    if (panelOpen) return;
    tip.root.replaceChildren(make('div', '', mButton.getAttribute('aria-label') ?? ''));
    layer.append(tip.host);
    const button = mButton.getBoundingClientRect();
    const frame = player.getBoundingClientRect();
    const half = tip.host.getBoundingClientRect().width / 2;
    const middle = button.left + button.width / 2 - frame.left;
    tip.host.style.left = `${Math.max(half + 4, Math.min(frame.width - half - 4, middle))}px`;
  };
  mButton.addEventListener('mouseenter', showTip, { signal });
  for (const gone of ['mouseleave', 'click', 'blur']) mButton.addEventListener(gone, () => tip.host.remove(), { signal });
  mButton.addEventListener('focus', () => { if (mButton.matches(':focus-visible')) showTip(); }, { signal });
  /** The notice of a video Meng has nothing to join for, once a video, when the reader asks for captions: CC turned on, or pressed while YouTube locks it. */
  const notice = (): void => {
    if (offer === null || offer.kind === 'english' || !prefs.meng || noticed.has(id)) return;
    noticed.add(id);
    const { kind } = offer;
    void panelModule().then((module) => { if (!signal.aborted) say(module.noteOf(pill.root, glyph, locale, kind), 5000); }, () => say(t(`video.notice.${kind}`), 5000));
  };
  /** The player's track list for this video, asked again while the player still answers for the video before. Read once, when the video opens. */
  let listing: Promise<TrackList | null> | null = null;
  const listOf = (): Promise<TrackList | null> => (listing ??= (async () => {
    for (let tries = 0; tries < 15 && !signal.aborted; tries++) {
      const answer = await askTracks();
      if (answer?.videoId === id) {
        offer = offerOf(answer);
        mark();
        drawPanel();
        return answer;
      }
      await sleep(400);
    }
    listing = null;
    return null;
  })());

  // ---- The settings panel: `video-panel.js`, loaded on the first press of M ----
  const ccButton = (): HTMLElement | null => player.querySelector<HTMLElement>('.ytp-subtitles-button');
  /** Whether the video's own captions are on, by its CC button: Meng's subtitles show only then. */
  const ccOn = (): boolean => ccButton()?.getAttribute('aria-pressed') === 'true';
  let cc = ccOn();
  /** Meng is pressing CC off and on itself: the watcher does not read those presses as the reader's. */
  let pressing = false;
  /** The videos whose CC Meng pressed once already: it presses at most once a video, so a player that never asks again cannot make CC blink. */
  const pressedFor = new Set<string>();
  let panel: Panel | null = null;
  let panelOpen = false;
  let loadingPanel: Promise<Panel> | null = null;
  const sentenceNow = (): number => {
    if (track === null) return -1;
    if (shown !== -1) return track.units[shown]!.sentence;
    const time = video.currentTime * 1000;
    return track.sentences.findLastIndex((sentence) => sentence.from <= time);
  };
  const sentenceAt = (index: number): PanelSentence | null => {
    const sentence = track?.sentences[index];
    if (track === null || sentence === undefined) return null;
    const units = track.units.filter((unit) => unit.sentence === index);
    return {
      index, from: sentence.from, to: sentence.to,
      english: units.flatMap((unit) => unit.lines).join(' ').replace(/\s+/g, ' ').trim(),
      vietnamese: [...new Set(units.map((unit) => unit.vietnamese ?? ''))].join(' ').trim(),
    };
  };
  /** The places looked up in this video, in the order they are said, each with the unit it lies in. */
  const placesInVideo = (): Array<{ lookupId: string; text: string; meaning: string | null; from: number; unit: number }> => {
    if (track === null) return [];
    const found: Array<{ lookupId: string; text: string; meaning: string | null; from: number; unit: number }> = [];
    for (const place of surface.places()) {
      if (!english.contains(place.range.startContainer)) continue;
      const holder = (place.range.startContainer instanceof Element ? place.range.startContainer : place.range.startContainer.parentElement)?.closest('.meng-yt-u');
      const unit = track.units.findIndex((one) => one.element === holder);
      if (unit !== -1) found.push({ lookupId: place.lookupId, text: place.text, meaning: place.meaning, from: track.units[unit]!.from, unit });
    }
    return found.sort((a, b) => a.from - b.from);
  };
  const stopForReader = (): void => {
    if (!video.paused) {
      expecting = 'pause';
      video.pause();
    }
    held = false;
  };
  const panelHost: PanelHost = {
    videoId: id,
    locale: () => locale,
    prefs: () => prefs,
    save: (patch) => save(patch),
    state: () => state,
    offer: () => offer,
    cc: () => cc,
    track: () => (track === null ? null : { heard: track.heard, translated: track.translation !== null, written: track.written }),
    places: placesInVideo,
    jump: (lookupId) => {
      const place = placesInVideo().find((one) => one.lookupId === lookupId);
      if (track === null || place === undefined) return;
      closePanel();
      stopForReader();
      video.currentTime = place.from / 1000;
      show(place.unit);
      reflect();
      requestAnimationFrame(() => { surface.openPlace(lookupId); });
    },
    sentence: (index) => sentenceAt(index ?? sentenceNow()),
    pause: stopForReader,
    retry: () => { void enable(); },
    ask: (request) => ask(request),
    openOptions: () => send({ type: 'open_options', section: 'video' }),
    say: (text, ms) => say(text, ms),
    close: () => closePanel(),
  };
  const drawPanel = (): void => {
    mButton.setAttribute('aria-expanded', String(panelOpen));
    // Meng's panel sits in the seat of YouTube's menu, and YouTube hides the row of its fullscreen buttons (like, share) under an open menu of its own.
    // Unless the player is tall, the panel reaches the top right corner too, where YouTube keeps its round info button (and the teaser that slides out of it) above Meng's layer.
    player.classList.toggle('meng-yt-panel-shown', panelOpen);
    if (!panelOpen) return;
    panel?.draw();
    aside();
  };
  const closePanel = (): void => {
    panelOpen = false;
    menu.host.remove();
    panel?.reset();
    drawPanel();
    aside();
  };
  const loadPanel = (): Promise<Panel> => (loadingPanel ??= panelModule().then((module) => (panel = module.createPanel(menu.root, panelHost))));
  // The click goes on to the page, so YouTube closes its ⚙ menu as it does on any click outside it: Meng's panel sits where that menu sits, and only one of
  // them is open at a time (Đông, 19/12/2026). Should YouTube keep it open, the stage closes it once the click is done.
  mButton.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    if (panelOpen) {
      closePanel();
      return;
    }
    stage.opening('videoPanel');
    panelOpen = true;
    tip.host.remove();
    layer.append(menu.host);
    drawPanel();
    aside();
    void loadPanel().then(drawPanel, () => {
      // The extension was reloaded under the page, which cannot load its files any more.
      loadingPanel = null;
      closePanel();
      say(t('video.failed'), 5000);
    });
  }, { signal });

  const applyVietnamese = (timed: readonly Timed[]): void => {
    if (track === null) return;
    const joined = withVietnamese(track.sentences, timed).flatMap((sentence) => sentence.units);
    track.units.forEach((unit, at) => { unit.vietnamese = joined[at]?.vietnamese ?? null; });
    track.translated = true;
    reflect();
  };
  const wantVietnamese = (): void => {
    const mine = track;
    if (mine === null || mine.translation === null || mine.translated || prefs.vietnamese === 'off') return;
    void mine.translation().then((timed) => { if (track === mine) applyVietnamese(timed); }, () => {});
  };
  /** The player asks YouTube for captions as its CC comes on, and Meng reads the address it used. When the player asked before Meng was watching, and the
   *  address is gone from the buffer of past requests, Meng presses CC off and on again: the reader's CC ends on, as it was. Meng never turns captions on. */
  const playerRequest = async (live: () => boolean): Promise<string | null> => {
    await until(() => !live() || !ad(), 15 * 60_000, 500);
    const heard = await until(() => (live() ? requests.get(id) : ''), 3000, 100);
    if (!live()) return null;
    if (heard !== null && heard !== '') return heard;
    const switcher = ccButton();
    if (switcher === null || !ccOn() || pressedFor.has(id)) return null;
    pressedFor.add(id);
    pressing = true;
    player.classList.add('meng-yt-quiet');
    try {
      switcher.click();
      await sleep(150);
      if (!ccOn()) switcher.click();
      await until(() => ccOn() || null, 1000, 50);
    } finally {
      pressing = false;
      player.classList.remove('meng-yt-quiet');
    }
    // The reader may have pressed CC in the meantime: their last press counts.
    if (ccOn() !== cc) {
      cc = ccOn();
      apply();
    }
    const found = await until(() => (live() ? requests.get(id) : ''), 6000, 100);
    return found === null || found === '' ? null : found;
  };
  const read = async (address: string): Promise<CaptionEvent[]> => {
    const response = await fetch(address, { signal });
    if (!response.ok) throw new Error(String(response.status));
    const { events } = await response.json() as { events?: CaptionEvent[] };
    if (!Array.isArray(events) || events.length === 0) throw new Error('no captions');
    return events;
  };
  const enable = async (): Promise<void> => {
    const mine = ++turn;
    const live = (): boolean => mine === turn && !signal.aborted;
    // Captions turned off and on again: the sentences made the first time are still there.
    if (track !== null) {
      setState('on');
      measure();
      follow();
      wantVietnamese();
      return;
    }
    const nothing = (): void => {
      setState('none');
      notice();
    };
    if (offer !== null && offer.kind !== 'english') {
      nothing();
      return;
    }
    setState('preparing');
    try {
      const list = await listOf();
      if (!live()) return;
      if (list === null) throw new Error('no track list');
      const picked = offer?.kind === 'english' ? pickTracks(list.tracks) : null;
      if (picked === null) {
        nothing();
        return;
      }
      const request = await playerRequest(live);
      if (!live()) return;
      if (request === null) throw new Error('no caption request');
      const words = wordsOf(await read(captionsUrl(picked.english, request, null)));
      if (words.length === 0) throw new Error('no words');
      let loading: Promise<Timed[]> | null = null;
      let fellBack = false;
      const { translated: source, vietnamese: own } = picked;
      const machine = source === null ? null : (): Promise<Timed[]> => read(captionsUrl(source, request, 'vi')).then((events) => timedSentences(wordsOf(events)));
      // A written Vietnamese track with no punctuation cannot be joined into sentences: then YouTube's translation is the better one.
      const written = own === null ? null : async (): Promise<Timed[]> => {
        const theirs = wordsOf(await read(captionsUrl(own, request, null)));
        if (!punctuated(theirs)) throw new Error('no sentences');
        return timedSentences(theirs);
      };
      const translation = written === null ? machine === null ? null : (): Promise<Timed[]> => (loading ??= machine())
        : (): Promise<Timed[]> => (loading ??= written().catch((error: unknown) => {
          if (machine === null) throw error;
          fellBack = true;
          if (track !== null && track.translation === translation) track.written = false;
          return machine();
        }));
      // A track with no punctuation takes its sentence starts from the translation, which has them.
      const guide = translation !== null && !punctuated(words) ? await translation().catch(() => null) : null;
      if (!live()) return;
      const sentences = sentencesOf(words, guide?.map((one) => one.from) ?? null);
      const fragment = document.createDocumentFragment();
      const units: Track['units'] = [];
      sentences.forEach((sentence, at) => {
        const block = make('div', 'meng-yt-s');
        const pages = pagesOf(sentence.units);
        sentence.units.forEach((unit, order) => {
          const element = make('span', 'meng-yt-u');
          // The space after each line keeps its last word apart from the next line's first in the page's text.
          for (const line of unit.lines) element.append(make('span', 'meng-yt-l', `${line} `));
          if (order + 1 < pages.length && pages[order + 1] !== pages[order]) element.classList.add(MORE);
          block.append(element);
          units.push({ ...unit, sentence: at, page: pages[order]!, element });
        });
        fragment.append(block);
      });
      if (pinned !== -1) letGo();
      english.replaceChildren(fragment);
      shown = -1;
      track = { sentences, units, heard: picked.english.kind === 'asr', translation, translated: false, written: written !== null && !fellBack };
      setState('on');
      measure();
      follow();
      if (guide !== null) applyVietnamese(guide);
      else wantVietnamese();
      // After the surface has seen the new text: the words looked up in this video before get their underline back.
      setTimeout(() => {
        if (!live()) return;
        surface.redraw();
        // The card that was open on a word of these subtitles when an update came. Once it closes, the video goes on as after any lookup.
        const { card } = given;
        if (card !== undefined && surface.openPlace(card)) {
          delete given.card;
          const unit = placesInVideo().find((one) => one.lookupId === card)?.unit;
          if (unit !== undefined) {
            pinned = unit;
            if (again) lookedUp = track!.units[unit]!.sentence;
            sync();
          }
        }
        settle();
      }, 0);
    } catch {
      if (live()) setState('failed');
    }
  };
  /** Hides Meng's subtitles and gives the video back. The sentences stay, for the captions turned on again. */
  const disable = (): void => {
    turn++;
    if (held) play();
    lookedUp = null;
    setState('off');
  };
  /** Meng's subtitles show while the video's own captions are on and the reader has not chosen YouTube's original captions in the panel. */
  const apply = (): void => {
    const wanted = prefs.meng && cc;
    if (wanted && (state === 'off' || state === 'none')) void enable();
    else if (!wanted && state !== 'off') disable();
    measure();
    wantVietnamese();
    reflect();
    drawPanel();
  };
  const save = (patch: Partial<VideoPrefs>): void => {
    prefs = videoPrefsOf({ ...prefs, ...patch });
    send({ type: 'video_prefs', patch });
    apply();
  };
  // The CC button says whether the captions are on: YouTube sets its `aria-pressed` for the button, the C key and its own menu alike. It is drawn again at times,
  // so the whole row of controls is watched.
  const ccWatch = new MutationObserver(() => {
    if (pressing) return;
    const now = ccOn();
    if (now === cc) return;
    cc = now;
    apply();
  });
  ccWatch.observe(player.querySelector('.ytp-right-controls') ?? player, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed'] });
  // YouTube's menus open and close by their style. A menu of YouTube's that opens closes Meng's panel, and the subtitle steps aside from it. YouTube makes some
  // menus only when first asked, so the children of the player and of the body are watched for new ones.
  let hostWas = hostMenu() !== null;
  const watchMenus = (): void => {
    for (const one of document.querySelectorAll('.ytp-popup')) hostWatch.observe(one, { attributes: true, attributeFilter: ['style', 'class', 'aria-hidden'] });
  };
  const hostWatch = new MutationObserver((records) => {
    if (records.some((record) => record.type === 'childList')) watchMenus();
    const open = hostMenu() !== null;
    if (open === hostWas) return;
    hostWas = open;
    if (open) stage.hostOpened();
    aside();
  });
  hostWatch.observe(player, { childList: true });
  // The right-click menu is a child of the page's body, made on the first right click.
  hostWatch.observe(document.body, { childList: true });
  watchMenus();

  // Meng's panel is the board of this player, in the seat of YouTube's ⚙ menu: the page's one stage decides what gives way (`stage.ts`).
  const leave = [stage.join('videoPanel', { open: () => panelOpen, close: closePanel })];
  // The stage closes YouTube's menu once the click that opened Meng's panel is done, should YouTube not have closed it on that click.
  leave.push(stage.host('youtube', {
    seat: 'player-menu',
    open: () => hostMenu() !== null,
    close: () => { setTimeout(closeHostMenu, 0); },
    // YouTube fades a menu out after it closes, and a picture taken meanwhile reads its words (real YouTube, 19/12/2026).
    shown: () => [...player.querySelectorAll<HTMLElement>('.ytp-popup')].some((one) => one.checkVisibility({ opacityProperty: true, visibilityProperty: true })),
  }));
  // Meng's subtitle, its line, its tools and its M button stay out of a picture Meng takes to read the video, and so does YouTube's tooltip, which shows on ⚙
  // once Meng closes its menu and was read as a word of the video ("Settings", real YouTube, 19/12/2026).
  leave.push(stage.veil((hidden) => player.classList.toggle('meng-yt-veiled', hidden)));
  leave.push(stage.voice('pill', {
    open: () => pill.host.isConnected,
    close: () => say(null, null),
    // "Preparing" is a state, not news: silenced by another notice, it comes back while the subtitles are still on their way.
    resume: () => { if (state === 'preparing') say(t('video.preparing'), null); },
  }));

  setState('off');
  apply();
  // Before any CC: the M button tells at once a video Meng has nothing to join for.
  void listOf();
  return {
    id, player,
    guest: {
      onLookup: (anchor) => {
        pinned = -1;
        if (track === null || !english.contains(anchor.commonAncestorContainer)) return;
        // A word looked up in Meng's subtitle is what "Có gì mới" counts as having tried them.
        send({ type: 'news_used', feature: 'youtube' });
        const at = unitOf(anchor.commonAncestorContainer);
        // In an opened sentence the piece stays the one said, whichever part the word is in: another one would lay the lines out again under the card.
        pinned = at === -1 || open ? shown : at;
        lookedUp = pinned === -1 ? null : track.units[pinned]!.sentence;
        if (entering !== null) clearTimeout(entering);
        if (!ad()) pause();
      },
      onCardClosed: () => {
        pinned = -1;
        if (leaving !== null) clearTimeout(leaving);
        leaving = setTimeout(settle, 250);
      },
      onFocus: (range) => {
        if (track === null || !english.contains(range.startContainer)) return;
        const index = unitOf(range.startContainer);
        if (index === -1) return;
        video.currentTime = track.units[index]!.from / 1000;
        show(index);
      },
    },
    prefs: (next) => {
      prefs = videoPrefsOf(next.video);
      if (next.locale !== locale) {
        locale = next.locale;
        t = translator(locale);
        drawTools();
        setState(state);
      }
      apply();
    },
    close: () => {
      closePanel();
      turn++;
      // A video paused for a card that opens again in the newer version stays paused, until that card closes.
      const { handing } = life();
      if (held && handing.card === undefined) play();
      else if (held) handing.again = lookedUp !== null;
      stop.abort();
      sized.disconnect();
      fitted.disconnect();
      ccWatch.disconnect();
      hostWatch.disconnect();
      for (const one of leave) one();
      delete player.dataset.mengHome;
      for (const timer of [entering, leaving, pillTimer]) if (timer !== null) clearTimeout(timer);
      CSS.highlights.delete('meng-yt-word');
      player.classList.remove('meng-yt-on', 'meng-yt-veiled', 'meng-yt-panel-shown');
      layer.remove();
      mButton.remove();
    },
  };
}

let current: Open | null = null;
let arrivals = 0;
let listening = false;
/** Runs on every navigation inside YouTube. Outside a watch page it closes what was open and returns. */
async function arrive(): Promise<void> {
  const id = watchId(location.href);
  if (id === (current?.id ?? null) && (current === null || current.player.isConnected)) return;
  const mine = ++arrivals;
  const host = surfaceHost();
  current?.close();
  current = null;
  host.guest = null;
  if (id === null) return;
  // From the first watch page on, so the player's own request for captions, made as its CC comes on, is seen.
  watchRequests();
  const ready = await until(() => {
    const player = document.getElementById('movie_player');
    const video = player?.querySelector('video');
    return host.surface !== null && player !== null && video != null && player.querySelector('.ytp-right-controls') !== null ? { surface: host.surface, player, video } : null;
  }, 30_000, 300);
  if (ready === null || mine !== arrivals || watchId(location.href) !== id) return;
  if (!listening) {
    listening = true;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(PAGE_CSS);
    adopt(sheet);
    chrome.runtime.onMessage.addListener((message: BackgroundNotice | { type?: unknown }) => {
      if (message.type === 'prefs_changed') current?.prefs((message as Extract<BackgroundNotice, { type: 'prefs_changed' }>).prefs);
      return false;
    });
  }
  const opened = openVideo(id, ready.surface, ready.player, ready.video, ready.surface.prefs());
  current = opened;
  host.guest = opened.guest;
}

if (window.top === window && life().video !== true) {
  life().video = true;
  // With the signal: the takeover may run this file before `content.js` sees to every listener (`endListeners`).
  document.addEventListener('yt-navigate-finish', () => { void arrive(); }, { signal: life().over.signal });
  onEnd(() => {
    arrivals++;
    life().handing.captions = [...requests];
    current?.close();
  });
  void arrive();
}
