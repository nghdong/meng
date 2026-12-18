import type { Locale } from '@meng/ui/i18n';
import { translator } from '@meng/ui/i18n';
import { VIDEO_ICONS, iconSvg } from '@meng/ui/icons';
import { PAGE_STYLE } from '@meng/ui/themes';
import type { BackgroundNotice, ContentRequest, ExtensionPrefs, VideoPrefs, VideoView, VietnameseMode } from '../protocol.ts';
import { videoPrefsOf } from '../protocol.ts';
import type { CaptionEvent, Sentence, Timed, TrackList, Unit } from './captions.ts';
import { captionsUrl, pagesOf, pickTracks, punctuated, sentencesOf, timedSentences, trackListOf, unitAt, watchId, withVietnamese, wordsOf } from './captions.ts';
import type { Guest } from './host.ts';
import { surfaceHost } from './host.ts';
import type { Surfaced } from './page.ts';
import { TRACKS_ANSWER, TRACKS_WANTED } from './tracks.ts';

/** Meng's subtitles on a YouTube watch page: the video's own captions joined back into sentences (`captions.ts`), drawn as real text inside the player, so the
 *  page's surface looks a word up, underlines it and lists it in the side panel like any other text of the page. This script is loaded on YouTube only, and does
 *  nothing outside a watch page but wait for one. It sends nothing to Meng: the captions and their translation are read from YouTube, by the page itself. */

const HOVER_PAUSE_MS = 140;
const HOVER_RESUME_MS = 280;
const NOW = 'meng-yt-now';
/** In the view of whole sentences: the box shows a whole sentence; a part already said; a part on another page of a long sentence; the last part of a page that is not the last. */
const WHOLE = 'meng-yt-whole';
const SAID = 'meng-yt-said';
const AWAY = 'meng-yt-away';
const MORE = 'meng-yt-more';
const DARK = 'rgba(8, 8, 8, .78)';
/** The page's part of the look: what must be in the page's own tree, where the subtitle's text is. Sizes are in `em` of the subtitle's font, which follows the player's size. */
const PAGE_CSS = `
#movie_player.meng-yt-on .ytp-caption-window-container, #movie_player.meng-yt-quiet .ytp-caption-window-container { display: none !important; }
#movie_player.ad-showing .meng-yt { display: none !important; }
.meng-yt { position: absolute; inset: 0; z-index: 45; pointer-events: none; font-size: var(--meng-yt-size, 20px); }
.meng-yt-box { position: absolute; left: 50%; bottom: calc(var(--meng-yt-bar, 60px) + .5em + var(--meng-yt-slot, 0em)); transform: translateX(-50%); width: max-content; max-width: 94%;
  box-sizing: border-box; padding: .2em .6em .28em; border-radius: .35em; background: ${DARK}; color: #fff; font: 500 1em/1.32 ${PAGE_STYLE.font}; letter-spacing: 0;
  text-align: center; text-shadow: none; pointer-events: auto; cursor: pointer; user-select: text; -webkit-user-select: text; }
.meng-yt-box[hidden] { display: none; }
.meng-yt-s, .meng-yt-u { display: none; margin: 0; padding: 0; }
.meng-yt-s.${NOW}, .meng-yt-u.${NOW}, .meng-yt-l { display: block; }
.meng-yt-l { overflow-wrap: anywhere; text-wrap: balance; }
.meng-yt-box.${WHOLE} { font-size: .9em; max-width: min(94%, 32em); }
.${WHOLE} .meng-yt-s.${NOW} { overflow-wrap: anywhere; text-wrap: pretty; }
.${WHOLE} .meng-yt-u.${NOW}, .${WHOLE} .meng-yt-u, .${WHOLE} .meng-yt-l { display: inline; }
.${WHOLE} .meng-yt-u { color: rgba(255, 255, 255, .56); transition: color .12s linear; }
.${WHOLE} .meng-yt-u.${SAID} { color: rgba(255, 255, 255, .76); }
.${WHOLE} .meng-yt-u.${NOW} { color: #fff; }
.${WHOLE} .meng-yt-u.${AWAY} { display: none; }
.${WHOLE}.meng-yt-held .meng-yt-u.${AWAY} { display: inline; }
.${WHOLE}:not(.meng-yt-held) .meng-yt-u.${MORE}::after { content: '…'; }
@media (prefers-reduced-motion: reduce) { .${WHOLE} .meng-yt-u { transition: none; } }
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
.meng-yt-menu { position: absolute; right: 12px; bottom: calc(var(--meng-yt-bar, 60px) + 8px); pointer-events: auto; }
.meng-yt-pill { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); max-width: 90%; }
.meng-yt-m { display: inline-flex !important; align-items: center; justify-content: center; vertical-align: top; }
.meng-yt-m svg { display: block; width: 24px !important; height: 24px !important; padding: 0 !important; flex: none; }
.ytp-big-mode .meng-yt-m svg { width: 32px !important; height: 32px !important; }
.meng-yt-m .meng-yt-f { fill: none; stroke: #fff; stroke-width: 1.8; }
.meng-yt-m .meng-yt-g { fill: none; stroke: #fff; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.meng-yt-m-on .meng-yt-f { fill: ${PAGE_STYLE.primary}; stroke: ${PAGE_STYLE.primary}; }
.meng-yt-m-busy svg { animation: meng-yt-pulse .8s ease-in-out infinite alternate; }
.meng-yt-m-none { opacity: .4; }
@keyframes meng-yt-pulse { from { opacity: .3; } to { opacity: 1; } }
`;
const TOOLS_CSS = `
div { display: flex; gap: 2px; padding: 3px; border-radius: 999px; background: ${DARK}; }
button { all: unset; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; color: #fff; cursor: pointer; }
button:hover { background: rgba(255, 255, 255, .22); }
button:focus-visible { outline: 2px solid #fff; }
`;
const VIETNAMESE_CSS = `
.frame { padding: .15em .6em .2em; border-radius: .35em; background: ${DARK}; color: #ffe9a8; font: 500 .8em/1.3 ${PAGE_STYLE.font}; text-align: center; cursor: default; user-select: none; }
.text { text-wrap: balance; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.whole .text { display: block; }
`;
const PILL_CSS = `div { padding: 6px 12px; border-radius: 14px; background: rgba(8, 8, 8, .85); color: #fff; font: 500 13px/1.4 ${PAGE_STYLE.font}; text-align: center; text-wrap: balance; }`;
const MENU_CSS = `
.menu { width: 268px; box-sizing: border-box; padding: 12px 14px; border-radius: ${PAGE_STYLE.radius}; background: ${PAGE_STYLE.background}; color: ${PAGE_STYLE.foreground};
  font: 400 13px/1.45 ${PAGE_STYLE.font}; text-align: left; box-shadow: ${PAGE_STYLE.shadow}; cursor: default; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.title { font-size: 14px; font-weight: 600; }
.switch { all: unset; position: relative; flex: none; width: 34px; height: 20px; border-radius: 999px; background: ${PAGE_STYLE.faintForeground}; cursor: pointer; }
.switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: transform .15s; }
.switch[aria-checked="true"] { background: ${PAGE_STYLE.primary}; }
.switch[aria-checked="true"]::after { transform: translateX(14px); }
.label { margin-top: 12px; font-size: 12px; color: ${PAGE_STYLE.mutedForeground}; }
.seg { display: flex; margin-top: 5px; padding: 2px; border-radius: ${PAGE_STYLE.controlRadius}; background: ${PAGE_STYLE.muted}; }
.seg button { all: unset; flex: 1; padding: 4px 6px; border-radius: 6px; font-size: 12.5px; text-align: center; color: ${PAGE_STYLE.mutedForeground}; cursor: pointer; }
.seg button[aria-pressed="true"] { background: ${PAGE_STYLE.background}; color: ${PAGE_STYLE.foreground}; font-weight: 600; box-shadow: 0 1px 2px rgba(16, 16, 20, .14); }
.note { margin-top: 8px; font-size: 11.5px; line-height: 1.4; color: ${PAGE_STYLE.faintForeground}; }
button:focus-visible { outline: 2px solid ${PAGE_STYLE.focusRing}; outline-offset: 1px; }
`;
const WORD = /[\p{L}\p{M}\p{N}'’-]/u;
/** Past this length a lookup is a passage, at a passage's price (`deriveKeys`): of a longer chain of words joined by hyphens, a click takes the one link under the pointer. */
const WORD_MAX = 40;
const MODES: readonly VietnameseMode[] = ['paused', 'always', 'off'];
const VIEWS: readonly VideoView[] = ['sentence', 'short'];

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

/** The player's own requests for captions, by video: the newest address of each. Watched from the first time Meng's subtitles are wanted in this tab. */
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
  // The buffer of past requests is often full on YouTube, so the observer's `buffered` entries are only a head start.
  new PerformanceObserver((list) => { for (const entry of list.getEntries()) note(entry.name); }).observe({ type: 'resource', buffered: true });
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
  const stop = new AbortController();
  const { signal } = stop;
  let locale: Locale = first.locale;
  let t = translator(locale);
  // Read again here: a background of an older build, still running after an update, sends prefs without the fields this script knows.
  let prefs = videoPrefsOf(first.video);
  let state: State = 'off';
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
  vietnamese.root.append(vietnameseFrame);
  const pill = shadowed('meng-yt-pill', PILL_CSS);
  const menu = shadowed('meng-yt-menu', MENU_CSS);
  // The lookup card opens over this box, on the picture, not over the line under the word.
  box.dataset.mengClear = '';
  box.hidden = true;
  box.append(tools.host, english, vietnamese.host);
  layer.append(box);
  player.append(layer);

  const button = make('button', 'ytp-button meng-yt-m');
  button.type = 'button';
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
  button.append(glyph);
  const beside = player.querySelector('.ytp-subtitles-button') ?? player.querySelector('.ytp-settings-button');
  if (beside?.parentElement) beside.parentElement.insertBefore(button, beside);
  else player.querySelector('.ytp-right-controls')?.prepend(button);

  const measure = (): void => {
    const { clientWidth: width, clientHeight: height } = player;
    layer.style.setProperty('--meng-yt-size', `${Math.max(13, Math.min(height * 0.05, (width * 0.9) / 21, 44)).toFixed(1)}px`);
    layer.style.setProperty('--meng-yt-bar', `${player.querySelector('.ytp-chrome-bottom')?.clientHeight ?? 48}px`);
    layer.style.setProperty('--meng-yt-wide', `${Math.round(width * 0.94)}px`);
  };

  const ad = (): boolean => player.classList.contains('ad-showing');
  /** The pointer is on the subtitle; Meng paused the video for it; the reader took the video back while still on it, so the hover does not pause again until the pointer has left. */
  let inside = false;
  let held = false;
  let released = false;
  /** The play or pause Meng itself just asked for, so the video's event is not read as the reader's. */
  let expecting: 'play' | 'pause' | null = null;
  /** The sentence of the last lookup: when Meng resumes the video after it, the sentence plays again from its start. */
  let lookedUp: number | null = null;
  let entering: ReturnType<typeof setTimeout> | null = null;
  let leaving: ReturnType<typeof setTimeout> | null = null;
  let menuOpen = false;
  let pillTimer: ReturnType<typeof setTimeout> | null = null;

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
  /** The translation under unit `index`: its own part in the short view; in the view of whole sentences, the whole sentence's, or its page's while a long one plays.
   *  A sentence's units hold either the same whole translation or each its own part of it (`withVietnamese`), so the distinct ones, in order, make up the text. */
  const vietnameseOf = (index: number): string => {
    const unit = track?.units[index];
    if (unit === undefined || unit.vietnamese === null) return '';
    if (prefs.view !== 'sentence') return unit.vietnamese;
    const whole = inside || video.paused;
    return [...new Set(around(index).filter((one) => whole || one.page === unit.page).map((one) => one.vietnamese ?? ''))].join(' ').trim();
  };
  const reflect = (): void => {
    const unit = shown === -1 ? null : track?.units[shown] ?? null;
    const slot = track !== null && track.translation !== null && prefs.vietnamese !== 'off';
    const visible = slot && unit !== null && unit.vietnamese !== null && (prefs.vietnamese === 'always' || video.paused);
    box.classList.toggle('meng-yt-held', inside || video.paused);
    box.classList.toggle(WHOLE, prefs.view === 'sentence');
    box.classList.toggle('meng-yt-vi-shown', visible);
    const said = shown === -1 ? '' : vietnameseOf(shown);
    if (vietnameseLine.textContent !== said) vietnameseLine.textContent = said;
    // A Vietnamese line longer than two lines is cut while the video plays, so the subtitle keeps its height. Paused, it shows whole, and the subtitle moves up
    // by what it needs over the two lines kept for it, so it never runs under the player's controls.
    const whole = visible && video.paused;
    vietnameseFrame.classList.toggle('whole', whole);
    layer.style.setProperty('--meng-yt-slot', !slot ? '0em' : whole ? `max(2.5em, ${vietnamese.host.offsetHeight}px - .1em)` : '2.5em');
  };
  const sized = new ResizeObserver(() => {
    measure();
    reflect();
  });
  sized.observe(player);
  const show = (index: number): void => {
    if (index === shown || track === null) return;
    const before = shown === -1 ? null : track.units[shown]!;
    const next = index === -1 ? null : track.units[index]!;
    before?.element.classList.remove(NOW);
    if (before !== null && before.sentence !== next?.sentence) before.element.parentElement?.classList.remove(NOW);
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
    if (track === null) return;
    const time = video.currentTime * 1000;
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
    if (signal.aborted || track === null) return;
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
  /** Gives the video back once nothing holds it: the pointer has left the subtitle, no card is open and no text of it is selected. After a lookup the sentence plays again from its start. */
  const settle = (): void => {
    if (signal.aborted || inside || !held) return;
    if (surface.cardOpen() || selecting()) {
      leaving = setTimeout(settle, 500);
      return;
    }
    if (lookedUp !== null && track?.sentences[lookedUp] !== undefined) video.currentTime = track.sentences[lookedUp]!.from / 1000;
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
    if (!pointing) {
      pointing = true;
      const { clientX, clientY } = event;
      requestAnimationFrame(() => {
        pointing = false;
        const word = inside ? wordAt(clientX, clientY) : null;
        if (word === null) CSS.highlights.delete('meng-yt-word');
        else CSS.highlights.set('meng-yt-word', new Highlight(word));
      });
    }
    if (inside) return;
    inside = true;
    if (leaving !== null) clearTimeout(leaving);
    if (!released && !video.paused && !ad()) entering = setTimeout(() => { if (inside) pause(); }, HOVER_PAUSE_MS);
    reflect();
  }, { signal });
  box.addEventListener('mouseleave', () => {
    CSS.highlights.delete('meng-yt-word');
    if (!inside) return;
    inside = false;
    released = false;
    if (entering !== null) clearTimeout(entering);
    leaving = setTimeout(settle, HOVER_RESUME_MS);
    reflect();
  }, { signal });
  // The player takes a click as play or pause and a double click as fullscreen. On the subtitle a click is a lookup, and a drag selects a phrase for the M dot.
  box.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!event.isTrusted || event.button !== 0 || event.detail > 1 || !english.contains(event.target as Node) || selecting()) return;
    const word = wordAt(event.clientX, event.clientY);
    if (word !== null) surface.lookUpAt(word);
  }, { signal });
  box.addEventListener('dblclick', (event) => event.stopPropagation(), { signal });

  const drawTools = (): void => {
    const row = make('div', '');
    for (const [name, step] of [['previous', -1], ['replay', 0], ['next', 1]] as const) {
      const one = make('button', '');
      one.type = 'button';
      one.title = t(`video.${name}`);
      one.setAttribute('aria-label', one.title);
      one.append(iconSvg(VIDEO_ICONS[name], { size: 16 }));
      one.addEventListener('click', (event) => { if (event.isTrusted) go(step); });
      row.append(one);
    }
    tools.root.replaceChildren(row);
  };
  drawTools();
  // A key pressed on one of Meng's buttons is for that button: the player would take Space as play and pause as well.
  for (const host of [tools.host, menu.host]) {
    host.addEventListener('keydown', (event) => { if (event.key !== 'Escape') event.stopPropagation(); }, { signal });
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
    if (event.key === 'Escape' && menuOpen) closeMenu();
    const step = STEPS[event.code];
    if (step === undefined || state !== 'on' || event.repeat || typing(event) || ad()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    go(step);
  }, { capture: true, signal });
  window.addEventListener('mousedown', (event) => { if (menuOpen && event.target !== menu.host && event.target !== button && !button.contains(event.target as Node)) closeMenu(); }, { capture: true, signal });

  video.addEventListener('play', () => {
    if (expecting === 'play') expecting = null;
    else {
      // The reader started the video: it is theirs again, from where it stands.
      held = false;
      lookedUp = null;
      if (inside) released = true;
    }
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

  const say = (text: string | null, ms: number | null): void => {
    if (pillTimer !== null) clearTimeout(pillTimer);
    pillTimer = null;
    if (text === null) {
      pill.host.remove();
      return;
    }
    pill.root.replaceChildren(make('div', '', text));
    layer.append(pill.host);
    if (ms !== null) pillTimer = setTimeout(() => pill.host.remove(), ms);
  };
  const setState = (next: State): void => {
    state = next;
    button.classList.toggle('meng-yt-m-on', next === 'on');
    button.classList.toggle('meng-yt-m-busy', next === 'preparing');
    button.classList.toggle('meng-yt-m-none', next === 'none');
    button.title = t(next === 'none' ? 'video.button.none' : 'video.button');
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(next === 'on'));
    player.classList.toggle('meng-yt-on', next === 'on');
    layer.dataset.mengVideo = next;
    if (next !== 'on') show(-1);
    if (next === 'failed') say(t('video.failed'), 7000);
    else if (next === 'preparing') pillTimer = setTimeout(() => { if (state === 'preparing') say(t('video.preparing'), null); }, 700);
    else say(null, null);
    if (menuOpen) drawMenu();
  };

  const drawMenu = (): void => {
    const card = make('div', 'menu');
    const head = make('div', 'row');
    const toggle = make('button', 'switch');
    toggle.type = 'button';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-checked', String(prefs.on));
    toggle.setAttribute('aria-label', t('video.button'));
    toggle.addEventListener('click', (event) => { if (event.isTrusted) save({ on: !prefs.on }); });
    head.append(make('span', 'title', t('video.button')), toggle);
    card.append(head);
    if (state === 'none') card.append(make('div', 'note', t('video.button.none')));
    if (track !== null) {
      card.append(make('div', 'label', t('video.menu.view')));
      const views = make('div', 'seg');
      for (const view of VIEWS) {
        const one = make('button', '', t(`video.view.${view}`));
        one.type = 'button';
        one.setAttribute('aria-pressed', String(prefs.view === view));
        one.addEventListener('click', (event) => { if (event.isTrusted) save({ view }); });
        views.append(one);
      }
      card.append(views);
    }
    if (track !== null && track.translation !== null) {
      card.append(make('div', 'label', t('video.menu.vietnamese')));
      const modes = make('div', 'seg');
      for (const mode of MODES) {
        const one = make('button', '', t(`video.vietnamese.${mode}`));
        one.type = 'button';
        one.setAttribute('aria-pressed', String(prefs.vietnamese === mode));
        one.addEventListener('click', (event) => { if (event.isTrusted) save({ vietnamese: mode }); });
        modes.append(one);
      }
      card.append(modes, make('div', 'note', t(track.written ? 'video.menu.source.written' : 'video.menu.source')));
    }
    if (track?.heard === true) card.append(make('div', 'note', t('video.menu.heard')));
    if (track !== null) card.append(make('div', 'note', t('video.menu.keys')));
    menu.root.replaceChildren(card);
  };
  const closeMenu = (): void => {
    menuOpen = false;
    menu.host.remove();
  };
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!event.isTrusted) return;
    if (state === 'off') save({ on: true });
    else if (state === 'failed') void enable();
    else if (menuOpen) closeMenu();
    else {
      menuOpen = true;
      drawMenu();
      layer.append(menu.host);
    }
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
  /** The player asks YouTube for captions only while its own CC is on, so with none seen for this video Meng presses CC for it: on and off again when it was off (its
   *  captions kept out of sight meanwhile), or off and on when the player asked before Meng was watching. The reader's CC ends as it was. */
  const playerRequest = async (live: () => boolean): Promise<string | null> => {
    if (requests.has(id)) return requests.get(id)!;
    await until(() => !live() || !ad(), 15 * 60_000, 500);
    const cc = await until(() => player.querySelector<HTMLElement>('.ytp-subtitles-button'), 5000);
    if (cc === null || !live()) return null;
    if (requests.has(id)) return requests.get(id)!;
    const wasOn = cc.getAttribute('aria-pressed') === 'true';
    if (wasOn) {
      cc.click();
      await sleep(150);
    } else player.classList.add('meng-yt-quiet');
    cc.click();
    const found = await until(() => requests.get(id), 6000, 100);
    if (!wasOn) {
      if (cc.getAttribute('aria-pressed') === 'true') cc.click();
      await sleep(150);
      player.classList.remove('meng-yt-quiet');
    }
    return found;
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
    setState('preparing');
    try {
      watchRequests();
      let list: TrackList | null = null;
      for (let tries = 0; tries < 15 && live() && list === null; tries++) {
        const answer = await askTracks();
        if (answer?.videoId === id) list = answer;
        else await sleep(400);
      }
      if (!live()) return;
      if (list === null) throw new Error('no track list');
      const picked = list.live ? null : pickTracks(list.tracks);
      if (picked === null) {
        setState('none');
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
      english.replaceChildren(fragment);
      shown = -1;
      track = { sentences, units, heard: picked.english.kind === 'asr', translation, translated: false, written: written !== null && !fellBack };
      setState('on');
      measure();
      follow();
      if (guide !== null) applyVietnamese(guide);
      else wantVietnamese();
      // After the surface has seen the new text: the words looked up in this video before get their underline back.
      setTimeout(() => { if (live()) surface.redraw(); }, 0);
    } catch {
      if (live()) setState('failed');
    }
  };
  const disable = (): void => {
    turn++;
    if (held) play();
    lookedUp = null;
    setState('off');
    track = null;
    english.replaceChildren();
    closeMenu();
  };
  const apply = (): void => {
    if (prefs.on && state === 'off') void enable();
    else if (!prefs.on && state !== 'off') disable();
    wantVietnamese();
    reflect();
    if (menuOpen) drawMenu();
  };
  const save = (patch: Partial<VideoPrefs>): void => {
    prefs = { ...prefs, ...patch };
    send({ type: 'video_prefs', patch });
    apply();
  };

  setState('off');
  measure();
  apply();
  return {
    id, player,
    guest: {
      onLookup: (anchor) => {
        if (track === null || !english.contains(anchor.commonAncestorContainer)) return;
        lookedUp = shown === -1 ? null : track.units[shown]!.sentence;
        if (entering !== null) clearTimeout(entering);
        if (!ad()) pause();
      },
      onCardClosed: () => {
        if (leaving !== null) clearTimeout(leaving);
        leaving = setTimeout(settle, 250);
      },
      onFocus: (range) => {
        if (track === null || !english.contains(range.startContainer)) return;
        const element = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest('.meng-yt-u');
        const index = track.units.findIndex((unit) => unit.element === element);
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
      turn++;
      if (held) play();
      stop.abort();
      sized.disconnect();
      for (const timer of [entering, leaving, pillTimer]) if (timer !== null) clearTimeout(timer);
      CSS.highlights.delete('meng-yt-word');
      player.classList.remove('meng-yt-on', 'meng-yt-quiet');
      layer.remove();
      button.remove();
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
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    chrome.runtime.onMessage.addListener((message: BackgroundNotice | { type?: unknown }) => {
      if (message.type === 'prefs_changed') current?.prefs((message as Extract<BackgroundNotice, { type: 'prefs_changed' }>).prefs);
      return false;
    });
  }
  const opened = openVideo(id, ready.surface, ready.player, ready.video, ready.surface.prefs());
  current = opened;
  host.guest = opened.guest;
}

if (window.top === window) {
  document.addEventListener('yt-navigate-finish', () => { void arrive(); });
  void arrive();
}
