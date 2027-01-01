import type { Open, PayerSource } from '@meng/domain';
import { LIMITS } from '@meng/domain';
import type { Locale, MessageKey, Translate } from '@meng/ui/i18n';
import { translator } from '@meng/ui/i18n';
import { AI_SOLID, AI_WAIT_CSS, AI_WAIT_NODE, aiWait, iconSvg } from '@meng/ui/icons';
import { PAGE_FONT } from '@meng/ui/themes';
import type { ContentRequest, VideoTranslation, VideoTranslations } from '../protocol.ts';
import type { PanelSentence } from './video-panel.ts';

/** The AI button at the end of the Vietnamese line under Meng's subtitles: on a press it asks the AI for a better translation of the whole sentence, and its words
 *  take the line's place. It asks nothing by itself. It shows only where the line holds a whole sentence and the reader has stopped at it.
 *  Built as its own file (`video-ai.js`), which `youtube.js` loads the first time the Vietnamese line of a video shows. */
export interface AiHost {
  videoId: string;
  locale(): Locale;
  /** `written`: the Vietnamese is the video's own track, not YouTube's translation. */
  track(): { written: boolean } | null;
  /** The sentence on screen, or that sentence by its index. */
  sentence(index?: number): PanelSentence | null;
  ask<T>(request: Extract<ContentRequest, { type: 'video_translate' | 'video_translations' | 'sign_in' | 'open_options' }>): Promise<T>;
}
/** Where the button goes: the line's shadow root, its frame, and the line's own text in it. `opened`: when the whole sentence was opened from its piece.
 *  `redraw`: draws the line again, which asks `line` for its words. */
export interface AiPlace { root: ShadowRoot; frame: HTMLElement; text: HTMLElement; signal: AbortSignal; opened(): number; redraw(): void }
export interface VideoAi {
  /** The words to draw where the line would say `said`. `still`: the reader stopped at it, so the button shows. */
  line(said: string, still: boolean): string;
}

/** The button that opens the sentence and this one can lie under the same pointer, and a press costs lookups. */
const SETTLE_MS = 400;
/** The sentences sent with the one translated, before and after it. */
const AROUND = { before: 3, after: 2 } as const;
const MENG_PAYS: ReadonlyArray<Open<PayerSource>> = ['personal_quota', 'anonymous_pool'];
const PROBLEMS: Partial<Record<string, MessageKey>> = {
  quota_exhausted: 'videoAi.limit',
  anonymous_limit_reached: 'videoAi.trial',
  provider_refused: 'videoAi.refused',
  project_quota_off: 'popup.notice.project_quota_off',
  session_expired: 'popup.notice.session_expired',
  unauthenticated: 'popup.notice.session_expired',
  key_rejected: 'popup.notice.key_rejected',
  budget_paused: 'popup.notice.busy',
  capacity_exhausted: 'popup.notice.busy',
  rate_limited: 'popup.notice.rate_limited',
  guest_grant_limited: 'popup.notice.guest_grant_limited',
  client_too_old: 'popup.notice.client_too_old',
  server_too_old: 'popup.notice.server_too_old',
  offline: 'videoAi.offline',
};
type Way = 'sign_in' | 'open_keys';
/** What the reader can do about it, where that is not to press again. */
const WAYS: Partial<Record<MessageKey, ReadonlyArray<[Way, MessageKey]>>> = {
  'videoAi.limit': [['open_keys', 'popup.useOwnKey']],
  'videoAi.trial': [['sign_in', 'action.signIn'], ['open_keys', 'popup.useOwnKey']],
  'popup.notice.guest_grant_limited': [['sign_in', 'action.signIn'], ['open_keys', 'popup.useOwnKey']],
  'popup.notice.project_quota_off': [['open_keys', 'popup.useOwnKey']],
  'popup.notice.session_expired': [['sign_in', 'action.signIn']],
  'popup.notice.key_rejected': [['open_keys', 'popup.fixKey']],
};
/** When the lookups of the next day open: the server's day is the UTC day. */
export const nextDay = (now: number): Date => new Date((Math.floor(now / 86_400_000) + 1) * 86_400_000);
/** An extension reloaded under the page has no id, and answers nothing any more. */
export const problemOf = (code: string, alive: boolean): MessageKey => (alive ? PROBLEMS[code] ?? 'popup.notice.trouble' : 'popup.notice.reloaded');

/** The sentences of a video around the sentence `index`, as one text on each side. */
export function aroundOf(sentence: (index: number) => PanelSentence | null, index: number): { before: string; after: string } {
  const texts = (from: number, count: number): string =>
    Array.from({ length: count }, (_, at) => sentence(from + at)?.english ?? '').filter((one) => one !== '').join(' ');
  return { before: texts(index - AROUND.before, AROUND.before), after: texts(index + 1, AROUND.after) };
}

/** YouTube puts the number of unread notifications before the title of the tab, and its own name after. */
export const videoTitle = (tab: string): string => tab.replace(/^\(\d+\+?\)\s+/, '').replace(/\s+-\s+YouTube$/, '').trim();

const AI_CSS = `
${AI_WAIT_CSS}
.frame.ai { position: relative; display: flex; align-items: center; justify-content: center; gap: .5em; box-sizing: border-box; }
.frame.ai .text { flex: 1; min-width: 0; }
.frame.ai.whole .text { overflow: visible; }
.text { transition: opacity .12s linear; }
.text.dim { opacity: .55; }
.spot { flex: none; margin: -.3em -.4em -.3em -.15em; }
.spot button { font-size: inherit; display: grid; place-items: center; width: clamp(28px, 1.85em, 40px); height: clamp(28px, 1.85em, 40px); padding: 0; border-radius: .4em; background: none; color: #fff; }
.spot button:is(:hover, :focus-visible) { background: linear-gradient(rgba(255, 255, 255, .22) 0 0) rgba(8, 8, 8, .5); }
.spot button.on { color: #ffe9a8; }
.spot button[aria-disabled="true"] { cursor: default; background: none; }
.spot svg { display: block; width: clamp(16px, 1.15em, 24px); height: clamp(16px, 1.15em, 24px); overflow: visible; filter: drop-shadow(0 0 1px #000) drop-shadow(0 0 2px #000); }
.on ${AI_SOLID}
.tip { position: absolute; right: 0; bottom: calc(100% + 4px); visibility: hidden; width: max-content; max-width: min(280px, calc(var(--meng-yt-wide, 600px) - 24px)); box-sizing: border-box; padding: 5px 9px;
  border-radius: 4px; background: rgba(28, 28, 28, .95); color: #fff; font: 500 13px/18px ${PAGE_FONT}; text-align: left; text-shadow: none; pointer-events: none; }
.spot.beside { position: relative; }
.spot.beside .tip { right: auto; left: calc(100% + 10px); bottom: auto; top: 50%; translate: 0 -50%; }
.spot button:hover + .tip, .spot button:focus-visible + .tip { visibility: visible; }
.spot.told:not(.beside) .tip { visibility: hidden; }
.say { width: fit-content; margin: 0 auto .25em; padding: .2em .7em .25em; border-radius: .35em; background: rgba(8, 8, 8, .78); color: #fff; font: 500 max(12px, .68em)/1.35 ${PAGE_FONT}; text-align: center; text-wrap: pretty; cursor: default; }
.say[hidden] { display: none; }
.say button { display: inline-block; margin-left: .5em; padding: .05em .7em .1em; background: rgba(255, 255, 255, .2); font: inherit; }
.say button:hover { background: rgba(255, 255, 255, .34); }
@media (prefers-reduced-motion: reduce) { .text { transition: none; } }
`;

/** What the button knows of one sentence. `shown`: the AI's words stand on the line, not the video's. */
interface Known { ai: string | null; shown: boolean; waiting: boolean; problem: MessageKey | null }

export function createVideoAi(host: AiHost, place: AiPlace): VideoAi {
  const { root, frame, text, signal } = place;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(AI_CSS);
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  const spot = document.createElement('div');
  spot.className = 'spot';
  const button = document.createElement('button');
  button.type = 'button';
  const tip = document.createElement('div');
  tip.className = 'tip';
  // The button's own name says the same.
  tip.setAttribute('aria-hidden', 'true');
  spot.append(button, tip);
  spot.hidden = true;
  const say = document.createElement('div');
  say.className = 'say';
  say.hidden = true;
  const words = document.createElement('span');
  words.setAttribute('role', 'status');
  const ways = document.createElement('span');
  say.append(words, ways);
  frame.append(spot);
  // Over the line, which stands on the bottom of the player: under it, the words would push the button away from the pointer.
  frame.before(say);

  /** By the sentence's English. */
  const known = new Map<string, Known>();
  const knownOf = (english: string): Known => {
    const one = known.get(english) ?? { ai: null, shown: false, waiting: false, problem: null };
    known.set(english, one);
    return one;
  };
  /** The sentence the line holds whole, or null while it holds only a part, or nothing. */
  let now: PanelSentence | null = null;
  /** The reader's own AI pays, so the button names no price. */
  let own = false;
  let sized = false;
  let t: Translate = translator(host.locale());
  let locale = host.locale();
  let drawn = '';

  const draw = (one: Known | null): void => {
    const mode = one === null ? 'none' : one.waiting ? 'waiting' : one.shown ? 'shown' : 'ask';
    const name = one === null ? '' : t(one.waiting ? 'videoAi.waiting' : one.shown ? (host.track()?.written === true ? 'videoAi.back.video' : 'videoAi.back.youtube')
      : one.ai !== null ? 'videoAi.again' : own ? 'videoAi.ask' : 'videoAi.ask.price');
    const problem = one === null || one.problem === null ? '' : t(one.problem, { time: nextDay(Date.now()).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) });
    const look = [mode, name, problem].join('\n');
    if (look === drawn) return;
    const was = drawn.split('\n')[0];
    drawn = look;
    spot.hidden = one === null;
    frame.classList.toggle('ai', one !== null);
    spot.classList.toggle('told', problem !== '');
    say.hidden = problem === '';
    // `youtube.js` keeps at least 2.5em under the English (`--meng-yt-slot`), and a short line leaves some of it free below. The words fill that room, so what was free is added back.
    frame.style.marginBottom = problem === '' ? '' : `${Math.max(0, 2.38 * parseFloat(getComputedStyle(root.host).fontSize) - frame.offsetHeight)}px`;
    words.textContent = problem;
    ways.replaceChildren(...(one === null || one.problem === null ? [] : WAYS[one.problem] ?? []).map(([way, label]) => {
      const act = document.createElement('button');
      act.type = 'button';
      act.textContent = t(label);
      act.addEventListener('click', (event) => { if (event.isTrusted && one !== null) go(one, way).catch(() => {}); });
      return act;
    }));
    if (one === null) return;
    if (mode !== was) button.replaceChildren(mode === 'waiting' ? aiWait(17) : iconSvg(AI_WAIT_NODE, { size: 17 }));
    button.classList.toggle('on', one.shown);
    button.setAttribute('aria-pressed', String(one.shown));
    button.setAttribute('aria-disabled', String(one.waiting));
    button.setAttribute('aria-label', name);
    tip.textContent = name;
    lean();
  };

  const go = async (one: Known, way: Way): Promise<void> => {
    if (way === 'open_keys') {
      await host.ask<null>({ type: 'open_options', section: 'keys' });
      return;
    }
    const { status } = await host.ask<{ status: string }>({ type: 'sign_in' });
    if (status !== 'signed_in') return;
    one.problem = null;
    if (!signal.aborted) place.redraw();
  };

  const press = async (at: PanelSentence): Promise<void> => {
    const one = knownOf(at.english);
    if (one.waiting) return;
    one.problem = null;
    // The AI's words are often shorter: a box that shrank away from the pointer would play the video on.
    const { offsetWidth, offsetHeight } = frame;
    frame.style.minWidth = `min(${offsetWidth}px, var(--meng-yt-wide, 600px))`;
    frame.style.minHeight = `${offsetHeight}px`;
    sized = true;
    if (one.ai !== null) {
      one.shown = !one.shown;
      place.redraw();
      return;
    }
    one.waiting = true;
    place.redraw();
    try {
      const given = await host.ask<VideoTranslation>({ type: 'video_translate', video: host.videoId, text: at.english, ...aroundOf((index) => host.sentence(index), at.index), title: videoTitle(document.title) });
      one.ai = given.translation;
      one.shown = true;
      if (given.payer !== null) own = !MENG_PAYS.includes(given.payer);
    } catch (error) {
      one.problem = problemOf(error instanceof Error ? error.message : '', (chrome.runtime as typeof chrome.runtime | undefined)?.id !== undefined);
    }
    one.waiting = false;
    if (!signal.aborted) place.redraw();
  };
  // The tooltip stands beside the button where the player has room, else over it, on the English: under the line are the player's own controls.
  const lean = (): void => {
    const edge = root.host.closest('#movie_player')?.getBoundingClientRect().right ?? innerWidth;
    spot.classList.toggle('beside', button.getBoundingClientRect().right + 10 + tip.offsetWidth <= edge - 4);
  };
  for (const type of ['pointerenter', 'focus']) button.addEventListener(type, lean);
  // A press with the mouse leaves the focus where it was: the keys of the player would not reach it from here, and Space would press again.
  for (const one of [button, say]) one.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (event.isTrusted && now !== null && Date.now() - place.opened() >= SETTLE_MS) void press(now);
  });

  void host.ask<VideoTranslations>({ type: 'video_translations', video: host.videoId }).then((kept) => {
    own ||= kept.own;
    for (const [english, ai] of Object.entries(kept.lines)) {
      const one = knownOf(english);
      if (one.ai === null && !one.waiting) Object.assign(one, { ai, shown: true });
    }
    if (!signal.aborted) place.redraw();
  }, () => {});

  return {
    line: (said, still) => {
      const at = said === '' ? null : host.sentence();
      const whole = at !== null && at.vietnamese === said && Array.from(at.english).length <= LIMITS.sentence ? at : null;
      if (whole?.english !== now?.english) {
        if (now !== null) knownOf(now.english).problem = null;
        if (sized) {
          sized = false;
          frame.style.minWidth = frame.style.minHeight = '';
        }
      }
      now = whole;
      if (locale !== host.locale()) {
        locale = host.locale();
        t = translator(locale);
      }
      const one = whole === null ? null : knownOf(whole.english);
      draw(still ? one : null);
      text.classList.toggle('dim', one?.waiting === true);
      return one?.shown === true && one.ai !== null ? one.ai : said;
    },
  };
}
