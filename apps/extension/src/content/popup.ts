import type { ClientLookupEvent, MarkView } from '@meng/client';
import type { Answer, DictionaryEntry, ErrorCode, MengError } from '@meng/domain';
import { nextDay } from '@meng/domain';
import type { Locale, MessageKey, Translate } from '@meng/ui/i18n';
import { DEFAULT_LOCALE, altShortcut, providerText, timeText, translator } from '@meng/ui/i18n';
import { AI_SOLID, AI_WAIT_CSS, PAGE_ICONS, aiWait, iconSvg } from '@meng/ui/icons';
import { emphasisOf } from '@meng/ui/lib/emphasis';
import { quoteOf } from '@meng/ui/lib/quote';
import type { PageStyle } from '@meng/ui/themes';
import { NIGHT_STYLE, PAGE_STYLE, VIDEO_STYLE } from '@meng/ui/themes';
import type { DotPrefs, NewsLine, PayerNote, PopupTab } from '../protocol.ts';
import { DEFAULT_DOT_PREFS, EXTENSION_RELOADED } from '../protocol.ts';
import { mount, overlayOf } from './float.ts';
import { ROOT, ours } from './images.ts';
import { ended, onEnd } from './life.ts';
import { coveredAt } from './press.ts';
import type { PicturesAt, ToneBox, ToneReading } from './tone.ts';
import { toneBehind, watchTone } from './tone.ts';

export type PopupAction = 'details' | 'discard' | 'again' | 'sign_in' | 'open_keys' | 'use_quota' | 'update' | 'reload' | 'report';
export interface PopupModel {
  text: string;
  mode: 'word' | 'passage';
  /** The word was looked up alone, so no translation of a sentence is on its way. */
  lone?: boolean;
  dictionary: Omit<DictionaryEntry, 'rev'> | null | 'loading';
  /** The AI's parts as they arrive, `meaning` and `lemma` included. */
  sections: Array<{ key: string; text: string }>;
  state: 'loading' | 'settled' | 'error' | 'mark';
  error: MengError | null;
  /** The keys that failed, in order: their provider, the provider that took over (null: every key failed), the key's id, and whether its account ran out. */
  fallbacks?: Array<{ from: string; to: string | null; key?: string; spent?: boolean }>;
  recalled?: 'replay' | 'reuse' | null;
  /** A word Meng read in a picture (the scans of Meng PDF): `read` as it was read, `fixed` when the text looked up is another one. `ask`: Meng was not sure it read
   *  the word right, so the card asks first, with `guess`, the word of the file it most likely is, and looks nothing up yet. */
  scan?: { read: string; guess: string | null; ask: boolean; fixed: boolean };
  /** What the background says about who paid, or would pay next. */
  payer?: PayerNote;
}
/** What a card hears about its lookup: its events, then who paid for it. */
export type CardEvent = ClientLookupEvent | PayerNote;
/** What the person does on the card, apart from the model: the tab they moved to, the pin when the card opened, and the two-step discard. */
export interface PopupUi { selected: PopupTab | null; openPin: PopupTab | null; confirming: boolean }

export interface Notice { kind: 'limit' | 'error'; text: MessageKey; vars?: Record<string, string>; buttons: Array<[PopupAction, MessageKey]> }
/** Everything the card shows, worked out from the model alone, so the rules can be tested without a page. */
export interface PopupView {
  passage: boolean;
  phonetic: string | null;
  /** The dictionary form, when the AI gave one that is not the text looked up. */
  lemma: string | null;
  /** 'waiting' draws a placeholder bar while the dictionary has not answered. */
  meaning: { text: string; from: 'ai' | 'dictionary'; lead: string | null } | 'waiting' | null;
  wait: 'dictionary' | 'ai' | 'translating' | null;
  /** In the order drawn: the tab pinned when the card opened first. Empty: no tab row. `busy`: the AI is still writing it. */
  tabs: Array<{ tab: PopupTab; busy: boolean }>;
  open: PopupTab | null;
  /** The translation of a passage, which has no tabs. */
  body: string | null;
  /** Only the dictionary answered: it is open, with no tab row. */
  dictionaryOnly: boolean;
  notice: Notice | null;
  footer: 'reused' | 'noAnswer' | 'nothing' | null;
  /** The key that failed and the key that took over, for the key icon on the first line. */
  backup: { from: string; to: string } | null;
  /** No icons while the card first waits, nor when the network is gone, where only the notice helps. */
  icons: boolean;
  /** A word read from a picture: the card asks first about a word Meng was not sure of (`ask`), or says where the word came from (`read`, `fixed`). */
  scan: 'ask' | 'read' | 'fixed' | null;
  /** The one line after Meng changed the payer by itself. */
  payer: string | null;
}

const TAB_ORDER: readonly PopupTab[] = ['explanation', 'translation', 'dictionary'];
/** The AI writes its parts in this order, so a part is done once a later one has started. */
const WORD_PARTS = ['meaning', 'lemma', 'explanation', 'translation'] as const;
const LIMIT = true;
const NOTICES: Partial<Record<ErrorCode, { limit?: boolean; text: MessageKey; buttons: Array<[PopupAction, MessageKey]> }>> = {
  anonymous_limit_reached: { limit: LIMIT, text: 'popup.notice.anonymous_limit_reached', buttons: [['sign_in', 'action.signIn'], ['open_keys', 'popup.useOwnKey']] },
  quota_exhausted: { limit: LIMIT, text: 'popup.notice.quota_exhausted', buttons: [['open_keys', 'popup.useOwnKey']] },
  project_quota_off: { limit: LIMIT, text: 'popup.notice.project_quota_off', buttons: [['open_keys', 'popup.useOwnKey']] },
  session_expired: { limit: LIMIT, text: 'popup.notice.session_expired', buttons: [['sign_in', 'action.signIn']] },
  unauthenticated: { limit: LIMIT, text: 'popup.notice.session_expired', buttons: [['sign_in', 'action.signIn']] },
  key_rejected: { text: 'popup.notice.key_rejected', buttons: [['open_keys', 'popup.fixKey']] },
  offline: { text: 'popup.notice.offline', buttons: [['again', 'action.retry']] },
  interrupted: { text: 'popup.notice.interrupted', buttons: [['again', 'action.retry']] },
  budget_paused: { text: 'popup.notice.busy', buttons: [['again', 'action.retry'], ['open_keys', 'popup.useOwnKey']] },
  capacity_exhausted: { text: 'popup.notice.busy', buttons: [['again', 'action.retry']] },
  client_too_old: { text: 'popup.notice.client_too_old', buttons: [['update', 'popup.update']] },
  rate_limited: { text: 'popup.notice.rate_limited', buttons: [['again', 'action.retry']] },
  guest_grant_limited: { limit: LIMIT, text: 'popup.notice.guest_grant_limited', buttons: [['sign_in', 'action.signIn'], ['open_keys', 'popup.useOwnKey']] },
  server_too_old: { text: 'popup.notice.server_too_old', buttons: [['again', 'action.retry']] },
  provider_refused: { text: 'popup.notice.provider_refused', buttons: [] },
  provider_unavailable: { text: 'popup.notice.trouble', buttons: [['again', 'action.retry'], ['report', 'popup.report']] },
  internal: { text: 'popup.notice.trouble', buttons: [['again', 'action.retry'], ['report', 'popup.report']] },
  shutting_down: { text: 'popup.notice.trouble', buttons: [['again', 'action.retry']] },
};

/** One sentence and at most one red button. A code Meng does not know gets the general sentence; no code is ever shown. */
/** `waiting`: the Google window is open. `done`: signed in, the word is being looked up again. `failed`: the code, `refused` when the device
 *  holds another account, or `in_options` when Options asks first because the account keeps fewer lookups than the device holds. */
export type PopupSignIn = null | 'waiting' | 'done' | { failed: string };
/** The notice of a sign-in that failed, in the place of the notice that offered it. */
export function signInNotice(signing: Exclude<PopupSignIn, null | 'done' | 'waiting'>, offered: Notice): Notice {
  const code = signing.failed;
  if (code === 'refused') return { kind: 'limit', text: 'signIn.refusedTitle', buttons: [] };
  if (code === 'in_options') return { kind: 'limit', text: 'popup.signInOptions', buttons: [] };
  if (code === 'extension_not_allowed') return { kind: 'error', text: 'error.extension_not_allowed', buttons: offered.buttons.filter(([action]) => action !== 'sign_in') };
  if (code === 'sign_in_cancelled') return { kind: 'limit', text: 'error.sign_in_cancelled', buttons: [['sign_in', 'signIn.again'], ...offered.buttons.filter(([action]) => action !== 'sign_in')] };
  return { kind: 'error', text: code === 'offline' ? 'signIn.offlineTitle' : 'signIn.failedTitle', buttons: [['sign_in', 'action.retry']] };
}
export function noticeOf(error: MengError, fallbacks: PopupModel['fallbacks'], t: Translate): Notice {
  const failed = [...new Set((fallbacks ?? []).map((one) => one.from))];
  // Counted by key, not provider: three Gemini keys that all failed still offer the Meng quota.
  const keys = new Set((fallbacks ?? []).map((one) => one.key ?? one.from));
  if ((fallbacks ?? []).some((one) => one.to === null) && keys.size >= 2) {
    const buttons: Array<[PopupAction, MessageKey]> = [['use_quota', 'popup.useQuota'], ['open_keys', 'popup.fixKey']];
    return failed.length === 1
      ? { kind: 'error', text: 'popup.keysFailedOne', vars: { n: String(keys.size), name: providerText(t, failed[0]!) }, buttons }
      : { kind: 'error', text: 'popup.keysFailed', vars: { keys: failed.map((id) => providerText(t, id)).join(t('popup.keysJoin')) }, buttons };
  }
  if (error.code === EXTENSION_RELOADED) return { kind: 'error', text: 'popup.notice.reloaded', buttons: [['reload', 'popup.reloadPage']] };
  const known = Object.hasOwn(NOTICES, error.code) ? NOTICES[error.code as ErrorCode] : undefined;
  const last = (fallbacks ?? []).find((one) => one.to === null);
  const keyFailed = last !== undefined;
  if (last?.spent === true) return { kind: 'error', text: 'popup.keySpent', vars: { name: providerText(t, last.from) }, buttons: [['use_quota', 'popup.useQuota'], ['open_keys', 'popup.fixKey']] };
  const found = known ?? (keyFailed ? NOTICES.key_rejected! : { text: 'popup.notice.unknown' as const, buttons: [['again', 'action.retry'], ['report', 'popup.report']] as Array<[PopupAction, MessageKey]> });
  // One key that failed for a reason other than the network: the card asks too before it goes on without the key.
  const asks = keyFailed && (found === NOTICES.key_rejected || error.code === 'provider_unavailable' || error.code === 'provider_refused');
  return { kind: found.limit === true ? 'limit' : 'error', text: found.text, ...(found.text === 'popup.notice.quota_exhausted' ? { vars: { time: timeText(t, nextDay(Date.now())) } } : {}), buttons: asks ? [['use_quota', 'popup.useQuota'], ...found.buttons] : found.buttons };
}

/** The button that goes on without the device's keys names who would pay, when that is not Meng's lookups. */
export const buttonText = (action: PopupAction, label: MessageKey, model: PopupModel, t: Translate): string => (action === 'use_quota' ? model.payer?.next : null) ?? t(label);

const partOf = (model: PopupModel, key: string): string => model.sections.find((section) => section.key === key)?.text.trim() ?? '';
const glossOf = (entry: Omit<DictionaryEntry, 'rev'> | null): string | null => {
  const text = entry?.translation ?? entry?.senses[0]?.terms.slice(0, 3).join(', ') ?? '';
  return text.trim() === '' ? null : text;
};
const hasEntries = (entry: Omit<DictionaryEntry, 'rev'> | null): boolean => entry !== null && (entry.senses.length > 0 || entry.definitions.length > 0);

/** A meaning line set all in bold is hard to read once it runs long (Đông, 15/12/2026), so only its first sense is bold: the text before the first comma, semicolon or bracket.
 *  A meaning with no such break is bold only while it is short. An answer saved before the prompt asked for a gloss may open with a lead-in that quotes the word
 *  ("X" ở đây có nghĩa là …); that lead-in is not a sense, so such a line has no bold part. */
const LEAD_BREAK = /[,;(，；（]/u;
const LEAD_MAX = 40;
const LEAD_IN = /["“”'‘’]|nghĩa là|ở đây/iu;
export function leadOf(meaning: string): string | null {
  const at = meaning.search(LEAD_BREAK);
  let lead = (at === -1 ? meaning : meaning.slice(0, at)).trimEnd();
  /* One bare word before a bracket keeps the bracket: "số (báo, tạp chí)" or "ô (trong bảng tính)", where "số" or "ô" alone says little (real answers, 15/12/2026). The prompt now asks for no brackets; this still reads answers stored before, and a model that adds one anyway. */
  const close = at === -1 ? -1 : meaning.slice(at).search(/[)）]/u);
  if (close !== -1 && /[(（]/u.test(meaning[at] ?? '') && !/\s/u.test(lead)) lead = meaning.slice(0, at + close + 1).trimEnd();
  return lead === '' || lead.length > LEAD_MAX || LEAD_IN.test(lead) ? null : lead;
}

export function viewOf(model: PopupModel, ui: PopupUi, t: Translate): PopupView {
  const scan: PopupView['scan'] = model.scan === undefined ? null : model.scan.ask ? 'ask' : model.scan.fixed ? 'fixed' : 'read';
  if (scan === 'ask') {
    return { passage: false, phonetic: null, lemma: null, meaning: null, wait: null, tabs: [], open: null, body: null, dictionaryOnly: false, notice: null, footer: null, backup: null, icons: false, scan, payer: null };
  }
  const loading = model.state === 'loading';
  const entry = model.dictionary === 'loading' ? null : model.dictionary;
  const dictionaryLoading = model.dictionary === 'loading';
  const notice = model.state === 'error' && model.error !== null ? noticeOf(model.error, model.fallbacks, t) : null;
  const lastFallback = model.fallbacks?.at(-1);
  const backup = lastFallback !== undefined && lastFallback.to !== null && notice?.text !== 'popup.keysFailed' ? { from: lastFallback.from, to: lastFallback.to } : null;
  // Offline, or with the extension reloaded under the page, the details, again and discard icons can do nothing: only the word and the notice show.
  const offline = model.error?.code === 'offline' || model.error?.code === EXTENSION_RELOADED;
  const base = { phonetic: entry?.phonetic ?? null, notice, backup, scan, payer: model.state === 'settled' ? model.payer?.notice ?? null : null };
  if (model.mode === 'passage') {
    const body = partOf(model, 'translation');
    return {
      ...base, passage: true, phonetic: null, lemma: null, meaning: null, wait: loading && body === '' ? 'translating' : null, tabs: [], open: null,
      body: body === '' ? null : body, dictionaryOnly: false, footer: model.state === 'settled' && model.recalled === 'reuse' ? 'reused' : null,
      icons: (!loading || body !== '') && !offline,
    };
  }
  const meaning = partOf(model, 'meaning');
  const lemma = partOf(model, 'lemma');
  const started = meaning !== '' || partOf(model, 'explanation') !== '' || partOf(model, 'translation') !== '';
  const busy = (key: 'explanation' | 'translation'): boolean => loading && !WORD_PARTS.slice(WORD_PARTS.indexOf(key) + 1).some((later) => partOf(model, later) !== '');
  const available = TAB_ORDER.filter((tab) => (tab === 'dictionary' ? hasEntries(entry) || (dictionaryLoading && loading) : partOf(model, tab) !== '' || (loading && !(tab === 'translation' && model.lone === true))));
  const tabs = started ? available : [];
  const ordered = ui.openPin !== null && tabs.includes(ui.openPin) ? [ui.openPin, ...tabs.filter((tab) => tab !== ui.openPin)] : tabs;
  const chosen = ui.selected ?? ui.openPin;
  const gloss = glossOf(entry);
  const dictionaryOnly = !started && !loading && hasEntries(entry);
  let footer: PopupView['footer'] = null;
  if (model.state === 'settled' && model.recalled === 'reuse') footer = 'reused';
  else if (model.state === 'mark' && !started) footer = gloss !== null || hasEntries(entry) ? 'noAnswer' : 'nothing';
  else if (model.state === 'settled' && !started && gloss === null && !hasEntries(entry)) footer = 'nothing';
  return {
    ...base, passage: false,
    lemma: lemma !== '' && lemma.toLowerCase() !== model.text.trim().toLowerCase() ? lemma : null,
    meaning: meaning !== '' ? { text: meaning, from: 'ai', lead: leadOf(meaning) } : gloss !== null ? { text: gloss, from: 'dictionary', lead: null } : dictionaryLoading ? 'waiting' : null,
    wait: dictionaryLoading && meaning === '' ? 'dictionary' : loading && !started ? 'ai' : null,
    tabs: ordered.map((tab) => ({ tab, busy: tab !== 'dictionary' && busy(tab) })),
    open: chosen !== null && ordered.includes(chosen) ? chosen : null,
    body: null, dictionaryOnly, footer, icons: (!loading || started) && !offline,
  };
}

/** The rows of the dictionary part. Next to the AI's meaning, the dictionary's own gloss leads; alone, the gloss is already the meaning line, so at most three rows follow. */
export function dictionaryRows(entry: Omit<DictionaryEntry, 'rev'>, alone: boolean): { gloss: string | null; rows: Array<{ pos: string; text: string }> } {
  const senses = entry.senses.map((sense) => ({ pos: sense.pos, text: sense.terms.slice(0, 5).join(', ') }));
  const definitions = entry.definitions.map((definition) => ({ pos: definition.pos, text: definition.gloss }));
  if (alone) return { gloss: null, rows: [...senses, ...definitions].slice(0, 3) };
  return { gloss: entry.translation, rows: [...senses.slice(0, 3), ...definitions.slice(0, 2)] };
}

/** The parts of a settled answer, in the shape the stream brings them. */
export function partsOf(answer: Answer | null): PopupModel['sections'] | null {
  if (answer === null || answer.kind === 'unparsed') return null;
  if (answer.kind === 'passage') return [{ key: 'translation', text: answer.translation }, ...answer.sections];
  return [{ key: 'meaning', text: answer.meaning }, ...(answer.lemma === null ? [] : [{ key: 'lemma', text: answer.lemma }]), ...answer.sections.map(({ key, text }) => ({ key, text }))];
}

/** How long the meaning line takes to fade in when the AI's meaning takes the place of the dictionary's. */
const SWAP_MS = 260;
/** The page's stylesheet cannot reach in here, so the curve of `--ease-out` in `@meng/ui` is written out: quick at the start, so a move answers the hand at once. */
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';

/** Page rules still reach `<meng-root>`, and its inherited properties flow in, so `:host { all: initial !important }` resets it, with `direction` and `unicode-bidi`, which `all` skips. */
export const popupCss = (tokens: PageStyle): string => `
:host { all: initial !important; direction: ltr !important; unicode-bidi: isolate !important; }
.card { position: fixed; z-index: 2147483647; color-scheme: ${tokens.scheme}; box-sizing: border-box; width: 320px; max-height: 420px; display: flex; flex-direction: column; padding: 10px 14px 12px;
  font: 14px/20px ${tokens.font}; color: ${tokens.foreground}; background: ${tokens.background}; border: 1px solid ${tokens.border};
  border-radius: ${tokens.radius}; box-shadow: ${tokens.shadow}; backdrop-filter: ${tokens.backdrop}; text-align: left; cursor: default; }
.card * { box-sizing: border-box; }
.card.enter { animation: meng-in 160ms ${EASE_OUT}; }
/* The card rises away from its word: up when it opens above the word, down when below (--rise, set where the card is placed). */
@keyframes meng-in { from { opacity: 0; translate: 0 var(--rise, 4px); } }
@media (prefers-reduced-motion: reduce) { .card.enter { animation: none; } }
button { all: unset; box-sizing: border-box; cursor: pointer; }
button:focus-visible, .tab:focus-visible { outline: 2px solid ${tokens.focusRing}; outline-offset: 2px; }
svg { display: block; flex: none; }
.head { display: flex; align-items: center; flex: none; min-height: 28px; margin: -4px 0 -2px; }
.htxt { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 6px; flex: 1 1 auto; min-width: 0; }
.word { font: 600 19px/24px ${tokens.headwordFont}; letter-spacing: -.005em; overflow-wrap: anywhere; }
.word.label { font: 650 11px/14px ${tokens.font}; letter-spacing: .06em; text-transform: uppercase; }
.phon { font-size: 13px; color: ${tokens.mutedForeground}; }
/* "dạng khác của run" on a line of its own under the head, so it never squeezes in after the phonetics (Đông, 15/12/2026). */
.lm-sub { flex: none; margin: -1px 0 1px; font: 13px/18px ${tokens.font}; color: ${tokens.faintForeground}; }
.lm-sub b { font-weight: 650; color: ${tokens.foreground}; }
/* When the phonetics wrap to a second line, the buttons stay on the first line, beside the word. */
.acts { display: inline-flex; align-items: center; align-self: flex-start; flex: none; margin-left: 8px; margin-right: -6px; }
.ib { position: relative; display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: ${tokens.controlRadius}; color: ${tokens.foreground}; }
.ib:hover { background: ${tokens.muted}; }
/* A press answers at once: the control shrinks a little under the pointer. */
.ib, .btn { transition: background-color 160ms ease-out, color 160ms ease-out, scale 160ms ${EASE_OUT}; }
.ib:active { scale: .92; }
.btn:active { scale: .97; }
/* The bin is quiet: grey at rest, soft red under the pointer and while its question is open (Meng's button system). */
.ib.qd { color: ${tokens.mutedForeground}; }
.ib.qd:hover, .ib.qd[aria-expanded="true"] { background: ${tokens.errorBackground}; color: ${tokens.error}; }
/* "Bỏ" asks in place, under the bin, never under the pointer; nothing closes it by a timer. */
.askw { position: relative; display: inline-grid; }
.ask { position: absolute; z-index: 4; top: calc(100% + 6px); right: -6px; width: 248px; display: flex; flex-direction: column; gap: 10px; padding: 10px 11px;
  border: 1px solid ${tokens.border}; border-radius: ${tokens.controlRadius}; background: ${tokens.background}; box-shadow: ${tokens.shadow};
  font: 13px/18px ${tokens.font}; color: ${tokens.mutedForeground}; white-space: normal; cursor: default; }
.ask b { font-weight: 650; color: ${tokens.foreground}; }
.ask .row { display: flex; justify-content: flex-end; gap: 6px; }
.ask .btn { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px; border-radius: ${tokens.controlRadius}; font: 550 13px/1 ${tokens.font}; }
.ask .quiet { color: ${tokens.foreground}; }
.ask .quiet:hover { background: ${tokens.muted}; }
.ask .danger { background: ${tokens.errorBackground}; color: ${tokens.error}; box-shadow: inset 0 0 0 1px color-mix(in srgb, ${tokens.error} 30%, transparent); }
.ask .danger:hover { background: color-mix(in srgb, ${tokens.error} 12%, ${tokens.errorBackground}); }
.tip { position: absolute; z-index: 3; top: calc(100% + 4px); right: 0; padding: 4px 8px; border-radius: 6px; background: ${tokens.tooltipBackground}; color: #fff;
  font: 550 12px/16px ${tokens.font}; white-space: nowrap; pointer-events: none; visibility: hidden; }
/* Under the pointer a tooltip waits for the card's warm class (warmTips); from the keyboard it shows at once. */
.warm .ib:hover > .tip, .ib:focus-visible > .tip, .warm .pinb:hover > .tip, .pinb:focus-visible > .tip { visibility: visible; }
.dot { position: absolute; top: 1px; right: 1px; width: 8px; height: 8px; border-radius: 50%; background: ${tokens.warning}; box-shadow: 0 0 0 1.5px ${tokens.background}; }
.keyw { position: relative; display: inline-grid; }
.kpop { position: absolute; z-index: 3; top: calc(100% + 6px); right: -6px; width: 236px; padding: 9px 11px; border: 1px solid ${tokens.border}; border-radius: ${tokens.controlRadius};
  background: ${tokens.background}; box-shadow: ${tokens.shadow}; font: 13px/18px ${tokens.font}; display: none; }
.kpop::before { content: ''; position: absolute; left: 0; right: 0; top: -8px; height: 8px; }
.keyw:hover .kpop, .keyw:focus-within .kpop { display: block; }
.mean { flex: none; margin-top: 2px; font: 400 15px/22px ${tokens.font}; text-wrap: pretty; overflow-wrap: anywhere; }
.mean .lead { font-weight: 650; }
.mean.dict { color: ${tokens.mutedForeground}; }
/* A small sign says where the meaning line comes from: the book for the dictionary, which knows nothing of the sentence, the sparkle for the AI's meaning in it. */
.src { position: relative; display: inline-grid; margin-right: 6px; vertical-align: -1px; color: ${tokens.faintForeground}; }
.src-ai { color: ${tokens.foreground}; }
.src-ai ${AI_SOLID}
.src .tip { right: auto; left: -4px; }
.src .wh { display: block; max-width: 268px; overflow: hidden; text-overflow: ellipsis; font-weight: 400; opacity: .85; }
.src:hover > .tip { visibility: visible; }
.mean:hover { position: relative; z-index: 3; }
.mean.swap { animation: meng-swap ${SWAP_MS}ms ease-out both; }
@keyframes meng-swap { from { opacity: 0; translate: 0 3px; } }
@media (prefers-reduced-motion: reduce) { .mean.swap { animation: none; } }
.skel { display: block; flex: none; width: 58%; height: 12px; margin: 7px 0 3px; border-radius: 6px; background: ${tokens.muted}; }
.wait { display: flex; align-items: center; gap: 8px; flex: none; margin-top: 10px; min-height: 26px; color: ${tokens.mutedForeground}; font-size: 13px; }
.dots { display: inline-flex; gap: 3px; }
.dots i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
@keyframes meng-pulse { 50% { opacity: .45; } }
@keyframes meng-dot { 0%, 80%, 100% { opacity: .25; } 40% { opacity: 1; } }
@media (prefers-reduced-motion: no-preference) {
  .skel { animation: meng-pulse 1.2s ease-in-out infinite; }
  .dots i { animation: meng-dot 1.2s ease-in-out infinite; }
  .dots i:nth-child(2) { animation-delay: .15s; }
  .dots i:nth-child(3) { animation-delay: .3s; }
}
.tabs { display: flex; gap: 6px; flex: none; margin-top: 10px; border-bottom: 1px solid ${tokens.divider}; }
.tab { position: relative; flex: 1 1 auto; display: flex; align-items: center; justify-content: center; height: 30px;
  color: ${tokens.mutedForeground}; font: 550 13px/1 ${tokens.font}; white-space: nowrap; cursor: pointer; outline: none; }
.tab:hover { color: ${tokens.foreground}; }
.tab[aria-selected="true"] { color: ${tokens.foreground}; box-shadow: inset 0 -2px 0 ${tokens.accent}; }
.pinb { display: inline-flex; align-items: center; justify-content: flex-end; width: 23px; height: 28px; color: inherit; }
.pinb .tip { top: auto; right: auto; bottom: calc(100% + 6px); left: 0; }
.tab:last-child:not(:first-child) .pinb .tip { left: auto; right: 0; }
.tab:not(:first-child):not(:last-child) .pinb .tip { left: 50%; translate: -50% 0; }
.lb { padding: 0 8px 0 5px; }
.ic-pin { display: none; }
.tab:hover .ic-main { display: none; }
.tab:hover .ic-pin { display: block; }
.pinned .ic-pin path { fill: ${tokens.accent}; }
.panel { flex: 0 1 auto; min-height: 0; margin-top: 10px; overflow: auto; white-space: pre-line; text-wrap: pretty; overflow-wrap: anywhere; }
.panel.hold { min-height: 60px; }
.panel b { font-weight: 650; }
/* A long answer scrolls inside the card. Its last lines fade while more waits below, so a cut line reads as "there is more" and not as the end. */
.panel { mask-image: linear-gradient(#000 calc(100% - var(--more, 0px)), transparent); }
@supports (animation-timeline: scroll()) {
  .panel { animation: meng-more linear both; animation-timeline: scroll(self); }
}
@keyframes meng-more { from, 96% { --more: 28px; } to { --more: 0px; } }
.caret { display: inline-block; width: 6px; height: 14px; margin-left: 2px; border-radius: 1px; background: ${tokens.foreground}; vertical-align: -2px; }
@keyframes meng-blink { 50% { opacity: 0; } }
@media (prefers-reduced-motion: no-preference) { .caret { animation: meng-blink 1s steps(1) infinite; } }
.panel.dictp { margin-top: 6px; white-space: normal; }
.panel.body { margin-top: 4px; }
.dictl { display: grid; gap: 3px; }
.gloss { font-weight: 650; }
.sense { display: grid; grid-template-columns: 60px minmax(0, 1fr); column-gap: 8px; }
.pos { color: ${tokens.faintForeground}; font-size: 12px; }
.note { display: grid; gap: 8px; flex: none; margin-top: 10px; padding: 9px 10px 10px; border-radius: ${tokens.controlRadius}; background: ${tokens.errorBackground};
  font-size: 13px; line-height: 18px; }
.note.limit { background: ${tokens.limitBackground}; }
.note.ok { background: ${tokens.successBackground}; color: ${tokens.success}; font-weight: 550; }
.note.ok .note-text svg { color: ${tokens.success}; }
.note .dots { margin-top: 7px; color: ${tokens.primary}; }
.note-text { display: flex; gap: 8px; align-items: flex-start; }
.note-text svg { margin-top: 1px; color: ${tokens.error}; }
.note.limit .note-text svg { color: ${tokens.foreground}; }
.note-acts { display: flex; flex-wrap: wrap; gap: 8px; }
.btn { display: inline-flex; align-items: center; height: 28px; padding: 0 10px; border: 1px solid ${tokens.border}; border-radius: ${tokens.controlRadius}; background: ${tokens.background};
  color: ${tokens.foreground}; font: 550 13px/1 ${tokens.font}; }
.btn:hover { background: ${tokens.muted}; }
.btn.primary { background: ${tokens.primary}; color: ${tokens.primaryForeground}; border-color: transparent; }
.btn.primary:hover { background: ${tokens.primaryHover}; }
.btn.ghost { border-color: transparent; background: transparent; }
.btn.ghost:hover { background: ${tokens.veilHover}; }
.cap { flex: none; margin-top: 8px; color: ${tokens.faintForeground}; font: 12px/16px ${tokens.font}; }
/* A word read from a picture: a quiet line says so, and a word Meng was not sure of is asked about before anything is looked up. */
.scan { display: flex; align-items: center; gap: 6px; }
.scanq { display: grid; gap: 10px; flex: none; margin-top: 6px; font-size: 14px; line-height: 20px; color: ${tokens.mutedForeground}; }
.scanq b { font-weight: 650; color: ${tokens.foreground}; }
.scanq form { display: flex; gap: 8px; }
.scanq input { all: unset; box-sizing: border-box; flex: 1 1 auto; min-width: 0; height: 28px; padding: 0 8px; border: 1px solid ${tokens.border}; border-radius: ${tokens.controlRadius};
  background: ${tokens.background}; color: ${tokens.foreground}; font: 14px/20px ${tokens.font}; cursor: text; }
.scanq input:focus-visible { outline: 2px solid ${tokens.focusRing}; outline-offset: 1px; }
.foot { flex: none; margin-top: 8px; font-size: 13px; line-height: 18px; color: ${tokens.mutedForeground}; }
.link { color: ${tokens.link}; font: 550 13px/18px ${tokens.font}; text-decoration: underline; text-underline-offset: 2px; }
/* The dot and the bloomed M stand at the top left of the box, which hangs under the selection, so the M grows right and down and never covers the selected text. */
.m { position: absolute; left: 0; top: 0; width: 28px; height: 28px; display: grid; align-items: start; justify-items: start; }
.mv { width: var(--dot); height: var(--dot); margin-top: 1px; display: grid; place-items: center; overflow: hidden; border-radius: 50%; background: ${tokens.primary}; color: ${tokens.primaryForeground};
  font: 800 0px/1 ${tokens.font}; box-shadow: 0 0 0 1px #fff, 0 1px 2px rgba(0,0,0,.2); animation: mdot var(--fade) ease-out;
  transition: width 140ms ease-out 150ms, height 140ms ease-out 150ms, margin-top 140ms ease-out 150ms, box-shadow 140ms ease-out 150ms, border-radius 140ms ease-out 150ms, font-size 140ms ease-out 150ms, background-color 120ms ease-out; }
.m:hover:not(.rest) .mv, .m:focus-visible .mv { width: 20px; height: 20px; margin-top: 0; border-radius: 6px; font-size: 11px; box-shadow: 0 0 0 1.5px #fff, ${tokens.bubbleShadow}; transition-delay: 0s; }
@keyframes mdot { from { opacity: 0; } }
/* It fills round the M while the pointer rests there, so the reader sees the lookup coming. */
.ring { position: absolute; left: -4px; top: -4px; width: 28px; height: 28px; overflow: visible; pointer-events: none; fill: none; stroke: ${tokens.primary}; stroke-width: 2.5; stroke-dasharray: 0 1; }
.m:active .mv { scale: .94; }
.m:focus-visible { outline: none; }
.m:focus-visible .mv { outline: 2px solid ${tokens.focusRing}; outline-offset: 2px; }
/* The tooltip hangs right under the M, its left edge on the M's, so it covers the line below the selection, not the selection. */
.mtip { position: absolute; top: 24px; left: 0; display: flex; align-items: center; gap: 6px; padding: 1px 7px; border: 1px solid ${tokens.border}; border-radius: 6px;
  background: ${tokens.hint}; color: ${tokens.faintForeground}; font: 550 12px/16px ${tokens.font}; white-space: nowrap; pointer-events: none;
  box-shadow: 0 1px 2px rgba(16,16,20,.08); visibility: hidden; opacity: 0; translate: 0 -3px;
  transition: opacity 120ms ease-out, translate 120ms ease-out, visibility 0s linear 120ms; }
.m.flip .mtip { left: auto; right: 8px; }
.m.up .mtip { top: auto; bottom: calc(100% + 4px); translate: 0 3px; }
.m:hover:not(.rest) .mtip, .m:focus-visible .mtip { visibility: visible; opacity: 1; translate: 0 0; transition: opacity 180ms ease-out ${TIP_DELAY_MS}ms, translate 180ms ease-out ${TIP_DELAY_MS}ms, visibility 0s linear ${TIP_DELAY_MS}ms; }
.mtip .kbd { padding: 0 4px; border: 1px solid ${tokens.border}; border-radius: 4px; font: 550 11px/14px ${tokens.font}; }
/* Reduced motion drops the movement but keeps the delays: the dot still waits 150ms before it shrinks back, and the tooltip waits before it shows. */
@media (prefers-reduced-motion: reduce) { .mv, .mtip { transition-duration: 0s !important; translate: none !important; } .mv { animation: none; } }
.kbd { padding: 0 5px; border: 1px solid currentColor; border-radius: 5px; font: 550 11px/14px ${tokens.font}; }
/* What's new: one quiet line under a settled answer, the width of the card. The bird mark says it is Meng speaking, not the page. */
.news { display: flex; align-items: center; gap: 2px; flex: none; margin: 10px -14px -12px; padding: 5px 5px 5px 6px; border-top: 1px solid ${tokens.divider};
  border-radius: 0 0 calc(${tokens.radius} - 1px) calc(${tokens.radius} - 1px); background: ${tokens.hover}; font: 13px/18px ${tokens.font}; color: ${tokens.mutedForeground}; }
.news.enter { animation: meng-news 220ms ${EASE_OUT}; }
@keyframes meng-news { from { opacity: 0; translate: 0 4px; } }
@media (prefers-reduced-motion: reduce) { .news.enter { animation: none; } }
.news .main { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 6px; border-radius: ${tokens.controlRadius}; }
.news .main:hover { background: ${tokens.muted}; }
.news .mk { flex: none; width: 20px; height: 20px; }
.news .mk svg { width: 20px; height: 20px; }
.news .tx { flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.news .tx b { font-weight: 600; color: ${tokens.foreground}; }
.news .go { display: inline-flex; align-items: center; gap: 1px; flex: none; font-weight: 600; color: ${tokens.foreground}; }
.news .no { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: ${tokens.controlRadius}; color: ${tokens.faintForeground}; }
.news .no:hover { background: ${tokens.muted}; color: ${tokens.foreground}; }
.news .main, .news .no { transition: background-color 160ms ease-out, scale 160ms ${EASE_OUT}; }
.news .main:active, .news .no:active { scale: .97; }
${AI_WAIT_CSS}`;

/** What the popup and the M button stay next to: a `Range`, measured again on every scroll so both move with the text. */
export type Anchor = Pick<Range, 'getBoundingClientRect' | 'getClientRects' | 'commonAncestorContainer'>;
type Box = Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>;
/** `clips` are the boxes of the anchor's ancestors that hide their overflow, such as a box that scrolls inside the page. */
export interface Viewport { width: number; height: number; clips?: Box[] }
const outside = (rect: Box, box: Box): boolean => rect.bottom < box.top || rect.top > box.bottom || rect.right < box.left || rect.left > box.right;
/** A rect that is empty (its text left the page), wholly outside the viewport, or scrolled out of a box that clips it has no spot. */
const offScreen = (rect: DOMRect, view: Viewport): boolean =>
  (rect.width === 0 && rect.height === 0) || outside(rect, { top: 0, left: 0, bottom: view.height, right: view.width })
  || (view.clips ?? []).some((clip) => outside(rect, clip));
/** One ancestor of the anchor, as `clipping` reads it: its tag, its computed `overflow-x` and `overflow-y`, and whether it is the fullscreen element. */
export interface Ancestor { tag: string; overflow: readonly [string, string]; fullscreen: boolean }
const hides = (overflow: readonly [string, string]): boolean => overflow[0] !== 'visible' || overflow[1] !== 'visible';
/** Which ancestors, nearest first and `<html>` left out, clip the anchor. `<body>` hands its overflow to the viewport while `<html>` keeps the default,
 *  so then it clips nothing the viewport does not: YouTube's body hides its overflow and is 0px high, and counting it hid every card. Nothing above
 *  the fullscreen element clips it, since the fullscreen element is drawn on top of the page. */
export const clipping = (chain: readonly Ancestor[], root: readonly [string, string]): boolean[] => {
  let above = false;
  return chain.map((at) => {
    if (above) return false;
    if (at.fullscreen) above = true;
    if (at.tag === 'BODY' && !hides(root)) return false;
    return hides(at.overflow);
  });
};
/** Read once per anchor: which ancestors clip rarely changes, where they are changes on every scroll. */
const clippersOf = (anchor: Anchor): Element[] => {
  const chain: Element[] = [];
  const start = anchor.commonAncestorContainer;
  for (let at = start instanceof Element ? start : start.parentElement; at !== null && at !== document.documentElement; at = at.parentElement) chain.push(at);
  const overflow = (element: Element): [string, string] => {
    const { overflowX, overflowY } = getComputedStyle(element);
    return [overflowX, overflowY];
  };
  const full = document.fullscreenElement;
  const clips = clipping(chain.map((at) => ({ tag: at.tagName, overflow: overflow(at), fullscreen: at === full })), overflow(document.documentElement));
  return chain.filter((_, index) => clips[index]);
};
/** The box the card stays out of, marked by whoever drew the text (`data-meng-clear`). */
const clearOf = (anchor: Anchor): Element | null => {
  const start = anchor.commonAncestorContainer;
  return (start instanceof Element ? start : start.parentElement)?.closest('[data-meng-clear]') ?? null;
};
/** That box with what hangs out of it, such as the translation under a subtitle: the card covers none of it. */
const clearBox = (element: Element): Box => [...element.children].map((child) => child.getBoundingClientRect()).filter((rect) => rect.width > 0 && rect.height > 0)
  .reduce<Box>((all, rect) => ({ top: Math.min(all.top, rect.top), right: Math.max(all.right, rect.right), bottom: Math.max(all.bottom, rect.bottom), left: Math.min(all.left, rect.left) }), element.getBoundingClientRect());
const viewport = (clippers: Element[]): Viewport =>
  ({ width: window.innerWidth, height: window.innerHeight, clips: clippers.map((clipper) => clipper.getBoundingClientRect()) });


const CARD_WIDTH = 320;
/** The tallest a card grows; a longer answer scrolls inside it. */
const CARD_TALLEST = 420;
/** The card of a passage is wider and lower: its lines read like a paragraph's, and it covers less of the page under the passage, where the reader goes on. */
const PASSAGE_WIDTH = 400;
/** A passage longer than this takes that card: about three lines of the card of a word. */
const WIDE_FROM = 120;
const PASSAGE_TALLEST = 320;
/** How large a card may grow in a window `room` px wide. The text looked up decides it, not the answer, so a card keeps its width while the answer arrives. */
export function cardSize(model: Pick<PopupModel, 'mode' | 'text'>, room: number): { width: number; tallest: number } {
  if (model.mode !== 'passage' || model.text.length <= WIDE_FROM) return { width: CARD_WIDTH, tallest: CARD_TALLEST };
  return { width: Math.max(CARD_WIDTH, Math.min(PASSAGE_WIDTH, room - 16)), tallest: PASSAGE_TALLEST };
}
/** Most cards are about this high: enough of the box to read the page behind it before the card is drawn. */
const CARD_HEIGHT = 260;
/** The card's text column starts this far in from its edge (the line and the padding), so the card sits this far left of the word. */
const CARD_INSET = 16;
/** The M button rests as a dot (`DotPrefs.size`) and blooms to 20px under the pointer; either way it takes clicks in a 28px box, so a click a little off still lands. */
const BUBBLE_BOX = 28;
const M_SIZE = 20;
/** The M's box starts this far under the selection's last line: beside that line, on the way of the hand that drags, a slip landed on it (Đông, 29/12/2026). */
const DOT_DROP = 2;
/** With no room under the line, the box starts at least this far right of the last selected character, so the M covers none of the selection. */
const DOT_GAP = 3;
/** Room kept between the M, with the ring round it, and the edge of the window. */
const M_EDGE = 4;
/** Room the tooltip needs below the M's box; with less, it opens above the M. */
const TIP_ROOM = 26;
/** About how wide the tooltip is. */
const TIP_WIDTH = 200;
/** The tooltip beside the bloomed M waits this long under the pointer, so a pointer that only passes over the dot does not flash it. */
const TIP_DELAY_MS = 600;
/** How often the M looks whether its text is still there, while it shows. */
const GONE_LOOK_MS = 250;
/** For this long after it shows, the M looks before every frame: a page that the click opened a moment later comes up without it. */
const GONE_SOON_MS = 1_000;

/** Where the selection ends: the last of its line boxes that has a width, since a selection that runs to the start of the next line ends in an empty one. */
export function endRect(anchor: Pick<Range, 'getBoundingClientRect' | 'getClientRects'>): DOMRect {
  const rects = Array.from(anchor.getClientRects()).filter((rect) => rect.width > 0);
  return rects.at(-1) ?? anchor.getBoundingClientRect();
}

/** The top left corner of the M button's hit box, from the rect of the selection's last line (`endRect`). */
export function bubbleSpot(rect: DOMRect, view: Viewport, dot: Pick<DotPrefs, 'aside' | 'size'> = DEFAULT_DOT_PREFS): { left: number; top: number } | null {
  if (offScreen(rect, view)) return null;
  const left = rect.right + dot.aside - dot.size / 2;
  const under = rect.bottom + DOT_DROP;
  const lowest = view.height - M_SIZE - M_EDGE;
  return { left: Math.min(under <= lowest ? left : Math.max(left, rect.right + DOT_GAP), view.width - BUBBLE_BOX - M_EDGE), top: Math.max(0, Math.min(under, lowest)) };
}

/** True when the pointer stands inside the hit box: the dot then stays a dot until the pointer leaves it once, so it does not bloom by itself at the end of a drag. */
export const pointerIn = (spot: { left: number; top: number }, pointer: { x: number; y: number }): boolean =>
  pointer.x >= spot.left && pointer.x <= spot.left + BUBBLE_BOX && pointer.y >= spot.top && pointer.y <= spot.top + BUBBLE_BOX;

/** A click that lands on the M's place this soon after the hover looked up was meant for the M: it must not reach the page, where it would close the card. */
export const LATE_CLICK_MS = 600;
/** Keeps such a click to itself: `spent` says where the M stood when the hover looked up, and every mouse event of the page is shown to `hold`. */
export function lateClicks() {
  let spot: { left: number; top: number; until: number } | null = null;
  /** The press under way is a late click on the M: its release and its click stay from the page too, and from the card, which opens over the M's place. */
  let late = false;
  return {
    spent(at: { left: number; top: number }, ms = LATE_CLICK_MS): void { spot = { ...at, until: performance.now() + ms }; },
    hold(type: string, event: Event): void {
      if (!(event instanceof MouseEvent) || !event.isTrusted) return;
      if (type === 'pointerdown') late = spot !== null && performance.now() < spot.until && pointerIn(spot, { x: event.clientX, y: event.clientY });
      // A click with no count comes from the keyboard.
      const held = late && !(type === 'click' && event.detail === 0);
      if (type === 'click') late = false;
      if (!held) return;
      event.stopImmediatePropagation();
      event.preventDefault();
    },
  };
}

/** The hand still slips a little after a drag: the pointer must first go this far from where the mouse was released. */
export const HOVER_TRAVEL = 5;
/** A hand at rest still trembles: a pointer that has moved no further than this stands still. */
export const HOVER_STILL = 3;

/** Only the M itself listens for a hover, not the whole box that takes its clicks. */
export const onM = (spot: { left: number; top: number }, pointer: { x: number; y: number }): boolean =>
  pointer.x >= spot.left && pointer.x <= spot.left + M_SIZE && pointer.y >= spot.top && pointer.y <= spot.top + M_SIZE;

export interface HoverPress {
  /** Where the mouse let the selection go; null for one made with the keyboard. */
  released: { x: number; y: number } | null;
  /** The mouse let go on the very place of the M. */
  inside: boolean;
  /** How long the pointer stands still on the M (`DotPrefs.rest`). */
  rest: number;
  /** The wait starts, from the beginning each time, or stops. */
  counting?(on: boolean): void;
}
/** Calls `run` once the pointer has come onto the M by itself and stood still there for `rest`: crossing it, however slowly, is not asking. A scroll or a new
 *  selection can also bring the M under a pointer that does not move; Chrome then sends a mousemove that covers no distance. That, a pointer with a button
 *  down, and a hand that turns to something else look nothing up until the pointer has left the M and come back. */
export function hoverPress(run: () => void, { released, inside: starts, rest, counting = () => {} }: HoverPress) {
  let from = released;
  let inside = starts;
  let quiet = false;
  let still: { x: number; y: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    if (still === null) return;
    still = null;
    clearTimeout(timer);
    counting(false);
  };
  return {
    /** A move anywhere in the window; the answer is whether the pointer has gone `HOVER_TRAVEL` from where the mouse was released. */
    travelled(at: { x: number; y: number }): boolean {
      if (from !== null && Math.hypot(at.x - from.x, at.y - from.y) >= HOVER_TRAVEL) from = null;
      return from === null;
    },
    /** A move on the M. */
    moved({ clientX: x, clientY: y, movementX, movementY, buttons }: Pick<MouseEvent, 'clientX' | 'clientY' | 'movementX' | 'movementY' | 'buttons'>): void {
      inside = true;
      if (quiet || from !== null) return;
      if (buttons !== 0 || (still === null && movementX === 0 && movementY === 0)) {
        quiet = true;
        stop();
        return;
      }
      if (still !== null && Math.hypot(x - still.x, y - still.y) <= HOVER_STILL) return;
      still = { x, y };
      clearTimeout(timer);
      timer = setTimeout(() => {
        quiet = true;
        run();
      }, rest);
      counting(true);
    },
    /** A key, a press or a scroll: the hand is doing something else. */
    busy(): void {
      if (!inside) return;
      quiet = true;
      stop();
    },
    left(): void {
      inside = false;
      quiet = false;
      stop();
    },
  };
}

/** Room a card keeps from a box it stays out of. */
const KEEP_GAP = 8;
/** The least room, in px, for a card on the other side of its text, the side it opens on only to keep out of a box. */
const KEEP_ROOM = 180;
/** The card opens under its text, or over it when there is no room under. `clear` is a box around the text that the card stays out of: a subtitle on a video, whose other
 *  line and translation the reader is still reading. There the card opens over the box, on the picture, while there is room for it.
 *  `keep` are boxes the card keeps out of while it can (`Stage.kept`): an image Meng holds the words of, in its reading frame, while the reader looks up a
 *  word beside it (Đông's hand test of 0.4.0, 20/12/2026, Wikipedia: the card and the frame overlapped and blended). The card slides sideways, still under its
 *  text, then tries the other side of the text, counting its full height; where every place would cover a box, it opens where it would have and covers it
 *  whole, the frame staying under it.
 *  A passage may leave no readable room on either side, or fill the window. The card then stands beside its column, level with the end of the passage in view,
 *  where the reader's pointer is; with no room there either it opens over that end, always whole inside the window. */
export function cardSpot(rect: DOMRect, width: number, view: Viewport, clear: Box | null = null, keep: readonly Box[] = [], tallest = CARD_TALLEST): { left: number; top: number | null; bottom: number | null; maxHeight: number } | null {
  if (offScreen(rect, view)) return null;
  const left = Math.min(Math.max(8, rect.left - CARD_INSET), view.width - width - 8);
  const edge = clear ?? rect;
  const below = view.height - edge.bottom - 16;
  const above = edge.top - 16;
  const under = { left, top: edge.bottom + 8, bottom: null, maxHeight: Math.min(tallest, below) };
  const over = { left, top: null, bottom: view.height - edge.top + 8, maxHeight: Math.min(tallest, above) };
  const first = (clear === null ? below >= 240 || below >= above : above < 200 && below >= above) ? under : over;
  type Spot = typeof under | typeof over;
  const covers = (spot: Spot): boolean => {
    const top = spot.top ?? view.height - spot.bottom! - spot.maxHeight;
    const bottom = top + spot.maxHeight;
    return keep.some((box) => box.left < spot.left + width && box.right > spot.left && box.top < bottom && box.bottom > top);
  };
  if (clear === null && rect.height > KEEP_ROOM && Math.max(below, above) < KEEP_ROOM) {
    const maxHeight = Math.min(tallest, view.height - 16);
    const top = Math.max(8, Math.min(rect.bottom, view.height - 8) - maxHeight);
    const stand = (at: number): Spot => ({ left: at, top, bottom: null, maxHeight });
    const beside = [rect.right + KEEP_GAP, rect.left - KEEP_GAP - width].filter((at) => at >= 8 && at + width <= view.width - 8).map(stand);
    const over = stand(Math.max(8, Math.min(rect.right, view.width - 8) - width));
    return beside.find((spot) => !covers(spot)) ?? beside[0] ?? over;
  }
  if (keep.length === 0) return first;
  const slid = (spot: Spot): Spot[] => [spot, ...keep.flatMap((box) => [box.left - KEEP_GAP - width, box.right + KEEP_GAP])
    .filter((at) => at >= 8 && at + width <= view.width - 8 && at <= rect.right && at + width >= rect.left)
    .sort((a, b) => Math.abs(a - left) - Math.abs(b - left))
    .map((at) => ({ ...spot, left: at }))];
  const sides = [first, first === under ? over : under].filter((spot) => spot === first || spot.maxHeight >= KEEP_ROOM);
  return sides.flatMap(slid).find((spot) => !covers(spot)) ?? first;
}

function host(kind: 'popup' | 'bubble'): { element: HTMLElement; root: ShadowRoot; sheet: CSSStyleSheet; place: CSSStyleSheet } {
  const element = document.createElement('meng-root');
  element.dataset.mengRoot = kind;
  // Inside a page's dialog or popover the root is a popover itself (`mount`), and the browser's own rules for one (a border, a margin that centres it) must
  // not reach it, nor the page's rules for `[popover]`. Nothing here changes the root on the page, where it has no box of its own.
  element.style.cssText = 'all: initial; margin: 0; padding: 0; border: 0; inset: auto; overflow: visible; background: none; width: 0; height: 0;';
  const root = element.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  const place = new CSSStyleSheet();
  root.adoptedStyleSheets = [sheet, place];
  return { element, root, sheet, place };
}
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string | null, text?: string): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag);
  if (className !== null) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};
/** The line that fills round the M while a hover counts (`HoverPress.counting`): its length is 1, so a dash is a share of it. */
const ringOf = (): SVGSVGElement => {
  const draw = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string>): SVGElementTagNameMap[K] => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
  };
  const ring = draw('svg', { viewBox: '0 0 28 28', class: 'ring', 'aria-hidden': 'true' });
  ring.append(draw('rect', { x: '1.5', y: '1.5', width: '25', height: '25', rx: '8.5', pathLength: '1' }));
  return ring;
};
/** Writes an AI answer into `element`, bold where the model marked it with `**`. */
const say = <E extends HTMLElement>(element: E, text: string): E => {
  for (const run of emphasisOf(text)) element.append(run.bold ? make('b', null, run.text) : document.createTextNode(run.text));
  return element;
};
const icon = (name: keyof typeof PAGE_ICONS, size = 16, className?: string): SVGSVGElement => iconSvg(PAGE_ICONS[name], { size, ...(className === undefined ? {} : { className }) });
const dots = (): HTMLElement => {
  const holder = make('span', 'dots');
  holder.append(make('i', null), make('i', null), make('i', null));
  return holder;
};
/** The first tooltip of the card's buttons waits this long under the pointer (Meng's one tooltip, `TOOLTIP_DELAY` in `@meng/ui`), so sweeping across the card does not flash them; once one shows,
 *  the buttons beside it show theirs at once, until the pointer has been off the buttons for `TIP_COOL_MS`. */
const TIP_WAIT_MS = 400;
const TIP_COOL_MS = 300;
const tipped = (target: EventTarget | null): boolean => target instanceof Element && target.closest('.ib, .pinb') !== null;
const warmTips = (card: HTMLElement): void => {
  let warm: ReturnType<typeof setTimeout> | null = null;
  let cool: ReturnType<typeof setTimeout> | null = null;
  card.addEventListener('pointerover', (event) => {
    if (!tipped(event.target)) return;
    if (cool !== null) clearTimeout(cool);
    cool = null;
    if (warm !== null || card.classList.contains('warm')) return;
    warm = setTimeout(() => {
      warm = null;
      card.classList.add('warm');
    }, TIP_WAIT_MS);
  });
  card.addEventListener('pointerout', (event) => {
    if (!tipped(event.target) || tipped(event.relatedTarget)) return;
    if (warm !== null) clearTimeout(warm);
    warm = null;
    cool ??= setTimeout(() => {
      cool = null;
      card.classList.remove('warm');
    }, TIP_COOL_MS);
  });
};
/** Lets a card held at its height (`render`) shrink to its content once the pointer leaves it. */
const holdSize = (card: HTMLElement): void => {
  card.addEventListener('pointerleave', () => { card.style.minHeight = ''; });
};
const tip = (text: string): HTMLElement => {
  const element = make('span', 'tip', text);
  element.setAttribute('aria-hidden', 'true');
  return element;
};
const TAB_LABEL: Record<PopupTab, MessageKey> = { explanation: 'popup.ai.explanation', translation: 'popup.ai.translation', dictionary: 'popup.tab.dictionary' };
/** A tab moves to the one under the pointer after this long, so sweeping across the row does not flicker. */
const TAB_HOVER_MS = 100;

/** The presses on Meng's card and M that the page never hears. Many pages close a menu or a popover on a press outside it (a mousedown, a pointerdown or a
 *  click on the document), and a press on the M for a word of that menu is no press outside it. */
export const STOPPED = ['click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'contextmenu'];

export interface PopupHandlers {
  action(action: PopupAction): void; bubble(): void; pin(tab: PopupTab | null): void; mTipShown(): void;
  /** How many lookups the card's "Bỏ" erases, the word's lookups on the page (`wordLookupCount`); left out, the confirmation names no count. */
  discards?(): number;
  /** The boxes the card keeps out of, around its text (`Stage.kept`). */
  keep?(around: Box): Box[];
  /** "Xem" or "Thử" on the what's-new line opens the side panel on "Có gì mới"; × quiets the card's hints. */
  news?(choice: 'open' | 'quiet'): void;
  /** Meng's mark beside the what's-new line (`markOf`), passed in so this module carries no picture. */
  mark?(): SVGElement;
  /** The pictures whose text Meng read, at a point (`toneBehind`). */
  pictures?: PicturesAt;
  /** Looks `text` up in the place of a word Meng was not sure it read right in a picture (`PopupModel.scan`): Meng's guess, the word as read, or the word typed. */
  scan?(text: string): void;
}

/** The words of the what's-new line, spelled out here rather than read from `FEATURES`, so the content script carries only these messages (`CONTENT_MESSAGES`). */
const NEWS_HINT: Partial<Record<NewsLine['feature'], MessageKey>> = { image: 'news.image.hint', youtube: 'news.youtube.hint', quick: 'news.quick.hint' };
const NEWS_TIP: Partial<Record<NewsLine['feature'], MessageKey>> = { image: 'news.image.tip', youtube: 'news.youtube.tip', quick: 'news.quick.tip', pdf: 'news.pdf.tip' };

export function createPopup(handlers: PopupHandlers) {
  const popup = host('popup');
  const bubble = host('bubble');
  // The M stops them at the window as they go down, before every listener of the page but one the page put on the window ahead of this script; so its
  // click is run here. It takes no focus either: the editor or the menu the word is in keeps it, and so does the selection.
  // In a closed shadow root of the page the window sees only the page's host: the M's own listener catches those presses on their way up.
  const ownsPath = (event: Event): boolean => {
    const path = event.composedPath();
    return path.includes(popup.element) || path.includes(bubble.element);
  };
  const handled = new WeakSet<Event>();
  const press = (type: string, event: Event): void => {
    if (handled.has(event)) return;
    handled.add(event);
    event.stopImmediatePropagation();
    if (type === 'mousedown') event.preventDefault();
    if (type === 'pointerdown') hovering?.busy();
    if (type === 'click' && event.isTrusted) handlers.bubble();
  };
  /** The hover on the M on the page, with `hoverLookup` on. A press on the M ends it: the click then looks up. */
  let hovering: ReturnType<typeof hoverPress> | null = null;
  const late = lateClicks();
  for (const type of STOPPED) {
    addEventListener(type, (event) => {
      if (event.composedPath().includes(bubble.element)) press(type, event);
      else late.hold(type, event);
    }, true);
    bubble.element.addEventListener(type, (event) => press(type, event));
  }
  // The card's buttons run on their own listeners, so the card stops these on their way up, at its shadow root: a page that listens in the capture phase
  // hears them still. A press on a button keeps the focus where it was, in the editor the word came from or in the page's menu, which may close when it
  // loses it. Only a listener inside the closed root sees which button was pressed.
  for (const type of STOPPED) {
    popup.root.addEventListener(type, (event) => {
      event.stopPropagation();
      if (type === 'mousedown' && event.composedPath().some((one) => one instanceof HTMLButtonElement || (one instanceof HTMLElement && one.role === 'tab'))) event.preventDefault();
    });
  }
  let model: PopupModel | null = null;
  /** A sign-in started from the card's notice: the card says it waits for the Google window, then that it looks the word up again. */
  let signing: PopupSignIn = null;
  let ui: PopupUi = { selected: null, openPin: null, confirming: false };
  let pinned: PopupTab | null = 'explanation';
  /** Until the prefs arrive the M blooms without its tooltip. */
  let mTipsLeft = 0;
  let hoverLookup = false;
  let dot = DEFAULT_DOT_PREFS;
  let card: HTMLDivElement | null = null;
  let still = false;
  /** Where the meaning line of the last render came from. */
  let shownFrom: 'ai' | 'dictionary' | null = null;
  let swappedAt: number | null = null;
  let at: { anchor: Anchor; clippers: Element[]; clear: Element | null } | null = null;
  let bubbleAt: { anchor: Anchor; clippers: Element[] } | null = null;
  let t = translator(DEFAULT_LOCALE);
  let tabTimer: ReturnType<typeof setTimeout> | null = null;
  /** The what's-new line of the lookup on the card; `entered` once it has drawn, so a later render does not play its entrance again. */
  let news: { line: NewsLine; entered: boolean } | null = null;
  /** The card that asks about a word read unsure shows a field to type the word in. */
  let retyping = false;
  popup.element.dataset.mengPopup = 'closed';
  popup.sheet.replaceSync(popupCss(PAGE_STYLE));
  bubble.sheet.replaceSync(popupCss(PAGE_STYLE));
  const nearOf = (anchor: Anchor): Element | null => {
    const start = anchor.commonAncestorContainer;
    return start instanceof Element ? start : start.parentElement;
  };
  /** Whether the anchor is a word read from a picture: it lies in Meng's own layer over it. */
  const inPicture = (anchor: Anchor): boolean => {
    const root = anchor.commonAncestorContainer.getRootNode();
    return root instanceof ShadowRoot && root.host.localName === ROOT;
  };
  /** A word read from a picture dresses for that picture, light or dark around the word, wherever the box falls: a white picture gets a light card, also when
   *  most of the card hangs over the dark page around it. A word of the page dresses for what lies behind the box. */
  const toneOf = (box: ToneBox, anchor: Anchor): ToneReading =>
    inPicture(anchor) ? toneBehind(anchor.getBoundingClientRect(), besideOf(anchor), handlers.pictures) : toneBehind(box, besideOf(anchor));
  /** Whether the card wears the dark look of a video player (`VIDEO_STYLE`): its word is in text a player holds (`data-meng-home`), or is a word read from the
   *  picture of a video, whose layer (`ROOT`) sits at the end of the page, over that player or that `<video>`, as the reading frame and the chim Lạc on it do
   *  (`inPlayer`). A word of the page's header that a scroll laid over the player is the page's own, and keeps the page's look. */
  const inPlayer = (anchor: Anchor): boolean => {
    if (nearOf(anchor)?.closest('[data-meng-home]') != null) return true;
    const homes = document.querySelectorAll('[data-meng-home], video');
    if (homes.length === 0 || !inPicture(anchor)) return false;
    const word = anchor.getBoundingClientRect();
    const x = word.left + word.width / 2;
    const y = word.top + word.height / 2;
    return [...homes].some((home) => {
      const box = home.getBoundingClientRect();
      return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    });
  };
  /** The element whose text colour speaks for the page around the anchor. A word read from a picture lies in Meng's own layer over it, which has no colour
   *  of the page: there the picture under the word stands in, with the colour the page gives the text around it. */
  const besideOf = (anchor: Anchor): Element | null => {
    const near = nearOf(anchor);
    const root = near?.getRootNode();
    if (near === null || !ours(root instanceof ShadowRoot ? root.host : near)) return near;
    const word = anchor.getBoundingClientRect();
    return document.elementsFromPoint(word.left + word.width / 2, word.top + word.height / 2).find((element) => !ours(element)) ?? null;
  };
  const sizeNow = (): ReturnType<typeof cardSize> => cardSize(model ?? { mode: 'word', text: '' }, window.innerWidth);
  /** The box the card is about to take, where `toneBehind` reads the page. Null while the card has no spot. */
  const cardBox = (): ToneBox | null => {
    if (at === null) return null;
    const { width, tallest } = sizeNow();
    const spot = cardSpot(at.anchor.getBoundingClientRect(), width, viewport(at.clippers), at.clear === null ? null : clearBox(at.clear), [], tallest);
    if (spot === null) return null;
    const height = Math.min(CARD_HEIGHT, spot.maxHeight);
    const top = spot.top ?? window.innerHeight - (spot.bottom ?? 0) - height;
    return { left: spot.left, right: spot.left + width, top, bottom: top + height };
  };
  /** The card is a guest on the page it opens on, so it dresses for that place each time it opens: as the player inside a video player, and anywhere else
   *  light on a light page and dark on a dark one (`NIGHT_STYLE`), whatever scheme Chrome itself is in. */
  let worn: PageStyle = PAGE_STYLE;
  /** While the card is open it follows the page: a page switched from dark to light (its own switch, or Chrome's scheme) gets a light card (Đông, hand test of 0.4.0). */
  let stopTone: (() => void) | null = null;
  const dress = (anchor: Anchor): void => {
    let next: PageStyle = VIDEO_STYLE;
    if (inPlayer(anchor)) popup.element.dataset.mengTone = 'video';
    else {
      // A card with no spot yet reads the page around its word, so it never keeps the look of the card before, the player's included.
      const read = toneOf(cardBox() ?? anchor.getBoundingClientRect(), anchor);
      next = read.tone === 'dark' ? NIGHT_STYLE : PAGE_STYLE;
      popup.element.dataset.mengTone = `${read.tone} ${read.by}`;
    }
    if (next === worn) return;
    worn = next;
    popup.sheet.replaceSync(popupCss(worn));
  };
  /** The M is the same red dot on every page. Its hint and its focus ring are not, so they dress for the page when the pointer or the keyboard reaches the
   *  M, not on every selection. */
  let bubbleWorn: PageStyle = PAGE_STYLE;
  const dressBubble = (button: HTMLElement): void => {
    if (bubbleAt === null) return;
    const box = button.getBoundingClientRect();
    const read = toneOf({ left: box.left, right: box.left + TIP_WIDTH, top: box.top, bottom: box.bottom + TIP_ROOM }, bubbleAt.anchor);
    const next = read.tone === 'dark' ? NIGHT_STYLE : PAGE_STYLE;
    if (next === bubbleWorn) return;
    bubbleWorn = next;
    bubble.sheet.replaceSync(popupCss(bubbleWorn));
  };

  /** A page in fullscreen shows only what lies inside its fullscreen element, so the card and the M go in there with it. A video or a frame in fullscreen draws no
   *  children, and there they stay on the page. A host that draws text of its own marks the element that holds it with `data-meng-home` (the player under Meng's
   *  subtitles): in fullscreen the card goes in there, beside that text, whatever element the site put in fullscreen around it. */
  const home = (): Element => {
    const full = document.fullscreenElement;
    if (full === null || /^(VIDEO|IFRAME|IMG|CANVAS|EMBED|OBJECT)$/.test(full.tagName)) return document.documentElement;
    return full.matches('[data-meng-home]') ? full : full.querySelector('[data-meng-home]') ?? full;
  };
  /** A word in a page's modal dialog or popover lies in the top layer, above every layer of the page: the card and the M for it go into that dialog or
   *  popover and the top layer too (`mount`), or the dialog would cover them and take their clicks. A modal dialog makes everything outside it inert. */
  /** A dialog or popover the page closes by itself (on a timer, from its own code) takes the card and the M inside it out of sight: they close with it, so
   *  the next Esc is not spent on a card nobody sees and reaches the page. */
  const watched = new WeakSet<Element>();
  const watch = (overlay: Element): void => {
    if (watched.has(overlay)) return;
    watched.add(overlay);
    const gone = (): void => {
      if (overlay.matches('dialog:modal, :popover-open')) return;
      if (model !== null && popup.element.parentNode === overlay) shut();
      if (bubbleAt !== null && bubble.element.parentNode === overlay) unbubble();
    };
    overlay.addEventListener('toggle', gone);
    overlay.addEventListener('close', gone);
  };
  const shut = (): void => {
    stopTone?.();
    stopTone = null;
    model = null;
    news = null;
    signing = null;
    card = null;
    popup.element.dataset.mengPopup = 'closed';
    popup.root.replaceChildren();
    if (popup.element.hasAttribute('popover')) attach(popup.element, null);
  };
  /** Ends `watchHover` of the M on the page. */
  let unwatchHover = (): void => {};
  /** With `hoverLookup` on, the pointer standing still on the M is a click on it (`hoverPress`). A dot under the released mouse then blooms as soon as the pointer
   *  has moved off that point, since staying looks up. */
  const watchHover = (button: HTMLElement, released: { x: number; y: number } | null, inside: boolean, clippers: readonly Element[]): void => {
    const ring = ringOf();
    button.append(ring);
    let filling: Animation | null = null;
    const over = new AbortController();
    const hover = hoverPress(() => {
      if (!button.isConnected || !button.matches('.m:hover')) return;
      const { left, top } = button.getBoundingClientRect();
      late.spent({ left, top });
      handlers.bubble();
    }, {
      released, inside, rest: dot.rest,
      counting: (on) => {
        filling?.cancel();
        filling = on ? ring.firstElementChild!.animate({ strokeDasharray: ['0 1', '1 1'] }, { duration: dot.rest, fill: 'forwards' }) : null;
      },
    });
    hovering = hover;
    const travel = (event: MouseEvent): void => {
      if (!event.isTrusted || !hover.travelled({ x: event.clientX, y: event.clientY })) return;
      button.classList.remove('rest');
      window.removeEventListener('mousemove', travel, true);
    };
    const { signal } = over;
    window.addEventListener('mousemove', travel, { capture: true, passive: true, signal });
    window.addEventListener('keydown', (event) => { if (event.isTrusted) hover.busy(); }, { capture: true, signal });
    // Only a scroll that carries the selection: a box elsewhere on the page may scroll by itself all the time.
    window.addEventListener('scroll', ({ target }) => { if (target === document || clippers.includes(target as Element)) hover.busy(); }, { capture: true, passive: true, signal });
    button.addEventListener('mousemove', (event) => {
      if (!event.isTrusted) return;
      if (onM(button.getBoundingClientRect(), { x: event.clientX, y: event.clientY })) hover.moved(event);
      else hover.left();
    });
    button.addEventListener('mouseleave', hover.left);
    unwatchHover = () => {
      over.abort();
      hover.left();
    };
  };
  /** Looks whether the text the M stands by is still there to read: a double click that opens a folder or a dialog leaves the M over what came up. */
  let looks = 0;
  const unbubble = (): void => {
    looks++;
    unwatchHover();
    hovering = null;
    bubbleAt = null;
    bubble.root.replaceChildren();
    bubble.element.remove();
  };
  const attach = (element: HTMLElement, anchor: Anchor | null): void => {
    if (ended()) return;
    const near = anchor === null ? null : nearOf(anchor);
    const overlay = near === null || !near.isConnected ? null : overlayOf(near);
    if (overlay !== null) {
      if (element.parentNode !== overlay || !element.matches(':popover-open')) mount(element, near);
      watch(overlay);
      return;
    }
    if (element.hasAttribute('popover')) element.removeAttribute('popover');
    if (element.parentNode !== home()) home().append(element);
  };
  onEnd(() => {
    shut();
    unbubble();
    popup.element.remove();
  });
  const placeCard = (): void => {
    if (card === null || at === null) return;
    const rect = at.anchor.getBoundingClientRect();
    const { width, tallest } = sizeNow();
    card.style.width = `${width}px`;
    const spot = cardSpot(rect, width, viewport(at.clippers), (at.clear === null ? null : clearBox(at.clear)), handlers.keep?.(rect) ?? [], tallest);
    if (spot === null) {
      card.style.visibility = 'hidden';
      return;
    }
    card.style.visibility = '';
    card.style.left = `${spot.left}px`;
    card.style.top = spot.top === null ? '' : `${spot.top}px`;
    card.style.bottom = spot.bottom === null ? '' : `${spot.bottom}px`;
    card.style.maxHeight = `${spot.maxHeight}px`;
    card.style.setProperty('--rise', spot.top === null ? '4px' : '-4px');
  };
  const placeBubble = (): void => {
    if (bubbleAt === null) return;
    const spot = bubbleSpot(endRect(bubbleAt.anchor), viewport(bubbleAt.clippers), dot);
    // An `!important` shadow rule beats the page's rules and the element's `style`.
    // `--meng-dot` is how Meng PDF hides the dot while its bar stands there (viewer.css).
    bubble.place.replaceSync(spot === null ? ':host { display: none !important; }' : `:host { display: block !important; visibility: var(--meng-dot, visible) !important; position: fixed !important; left: ${spot.left}px !important; top: ${spot.top}px !important;
        width: ${BUBBLE_BOX}px !important; height: ${BUBBLE_BOX}px !important; z-index: 2147483647 !important; }`);
    bubble.root.firstElementChild?.classList.toggle('flip', spot !== null && spot.left > window.innerWidth - 220);
    bubble.root.firstElementChild?.classList.toggle('up', spot !== null && spot.top + BUBBLE_BOX + TIP_ROOM > window.innerHeight);
  };
  let frame: number | null = null;
  const follow = (): void => {
    if (frame !== null || (model === null && bubbleAt === null)) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      placeCard();
      placeBubble();
    });
  };
  // Capture also hears a scroll inside any scrolling element, which does not bubble.
  window.addEventListener('scroll', follow, { capture: true, passive: true });
  window.addEventListener('resize', follow, { passive: true });
  document.addEventListener('fullscreenchange', () => {
    if (popup.element.isConnected) attach(popup.element, model === null ? null : at?.anchor ?? null);
    if (bubble.element.isConnected) attach(bubble.element, bubbleAt?.anchor ?? null);
    follow();
  });

  const trusted = (run: () => void) => (event: Event): void => {
    if (!event.isTrusted) return;
    event.stopPropagation();
    run();
  };
  const select = (tab: PopupTab): void => {
    if (ui.selected === tab) return;
    ui = { ...ui, selected: tab };
    render();
  };
  const togglePin = (tab: PopupTab): void => {
    pinned = pinned === tab ? null : tab;
    handlers.pin(pinned);
    render();
  };
  /** Closes the question of "Bỏ", if it is open; with `refocus`, the focus goes back to the bin. */
  const dropAsk = (refocus = false): boolean => {
    if (!ui.confirming) return false;
    ui = { ...ui, confirming: false };
    render();
    if (refocus) card?.querySelector<HTMLElement>('[data-focus="discard"]')?.focus();
    return true;
  };
  /** The quiet bin, and while it is open its question beside it: what goes, Huỷ with the focus, and the soft red "Bỏ lượt tra". The bin stays where it
   *  is; it, Huỷ, Esc or a click elsewhere in the card closes the question (tier 2 of Meng's deletes). Tab stays between Huỷ and the confirm, since the
   *  question covers the tabs under it. */
  const discardButton = (): HTMLElement => {
    const bin = iconButton('discard', t('popup.discard'), () => {
      ui = { ...ui, confirming: !ui.confirming };
      render();
      if (ui.confirming) card?.querySelector<HTMLElement>('[data-focus="ask-cancel"]')?.focus();
    });
    bin.classList.add('qd');
    bin.setAttribute('aria-expanded', String(ui.confirming));
    if (!ui.confirming) return bin;
    bin.querySelector('.tip')?.remove();
    const count = handlers.discards?.() ?? 1;
    const word = model === null ? '' : quoteOf(model.text);
    const ask = make('div', 'ask');
    ask.setAttribute('role', 'dialog');
    ask.dataset.mengAsk = 'discard';
    const say = make('p', null);
    say.style.margin = '0';
    say.append(make('b', null, count > 1 ? t('popup.discardAskMany', { count, word }) : t('popup.discardAsk', { word })), document.createTextNode(` ${t('popup.discardBody')}`));
    ask.setAttribute('aria-label', say.firstChild?.textContent ?? '');
    const row = make('div', 'row');
    const cancel = make('button', 'btn quiet', t('action.cancel'));
    cancel.dataset.focus = 'ask-cancel';
    cancel.addEventListener('click', trusted(() => dropAsk(true)));
    const yes = make('button', 'btn danger');
    yes.dataset.action = 'discard';
    yes.dataset.focus = 'ask-yes';
    yes.dataset.mengConfirm = '';
    yes.append(icon('discard', 14), document.createTextNode(count > 1 ? t('popup.discardYesMany', { count }) : t('popup.discardYes')));
    yes.addEventListener('click', trusted(() => {
      ui = { ...ui, confirming: false };
      handlers.action('discard');
    }));
    row.append(cancel, yes);
    ask.append(say, row);
    ask.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      event.preventDefault();
      (event.target === cancel ? yes : cancel).focus();
    });
    const wrap = make('span', 'askw');
    wrap.append(bin, ask);
    return wrap;
  };
  const iconButton = (name: 'details' | 'again' | 'discard', label: string, run: () => void): HTMLButtonElement => {
    const button = make('button', 'ib');
    button.dataset.action = name;
    button.dataset.focus = name;
    button.setAttribute('aria-label', label);
    button.append(icon(name), tip(label));
    button.addEventListener('click', trusted(run));
    return button;
  };

  const lemmaLine = (lemma: string): HTMLElement => {
    const line = make('div', 'lm-sub');
    const [before, after = ''] = t('popup.lemmaOf').split('{word}');
    line.append(document.createTextNode(before ?? ''), make('b', null, lemma), document.createTextNode(after));
    return line;
  };

  /** A sentence of the catalog with its `{name}` parts in bold. */
  const bolded = (key: MessageKey, vars: Record<string, string>): HTMLElement => {
    const line = make('span', null);
    for (const piece of t(key).split(/(\{\w+\})/u)) {
      const name = /^\{(\w+)\}$/u.exec(piece)?.[1];
      line.append(name !== undefined && Object.hasOwn(vars, name) ? make('b', null, vars[name]!) : document.createTextNode(piece));
    }
    return line;
  };
  /** The card for a word Meng was not sure it read right: what it read, its guess, and a way to look either up or to type the word. */
  const askPart = (scan: NonNullable<PopupModel['scan']>): HTMLElement => {
    const part = make('div', 'scanq');
    part.dataset.mengScanAsk = scan.guess ?? '';
    part.append(scan.guess === null ? bolded('popup.scan.unsureRead', { read: scan.read }) : bolded('popup.scan.unsure', { read: scan.read, guess: scan.guess }));
    if (retyping) {
      const form = make('form', null);
      const field = make('input', null);
      field.type = 'text';
      field.value = scan.guess ?? scan.read;
      field.dataset.focus = 'retype';
      field.setAttribute('aria-label', t('popup.scan.retypeLabel'));
      field.spellcheck = false;
      field.autocomplete = 'off';
      // The keys typed here are the field's: the page under the card must not take Ctrl+Z as its own undo. The card is in a closed root, so the page
      // sees only Meng's host as the target and cannot tell it is a field. Esc still reaches the page, which closes the card.
      field.addEventListener('keydown', (event) => { if (event.key !== 'Escape') event.stopPropagation(); });
      const go = make('button', 'btn primary', t('popup.scan.go'));
      go.type = 'submit';
      form.append(field, go);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const text = field.value.trim();
        if (text !== '') handlers.scan?.(text);
      });
      part.append(form);
      return part;
    }
    const acts = make('div', 'note-acts');
    const word = scan.guess ?? scan.read;
    const look = make('button', 'btn primary', t('popup.scan.lookUp', { word }));
    look.dataset.action = 'scan';
    look.addEventListener('click', trusted(() => handlers.scan?.(word)));
    const retype = make('button', 'btn ghost', t('popup.scan.retype'));
    retype.dataset.action = 'retype';
    retype.addEventListener('click', trusted(() => {
      retyping = true;
      render();
      const field = card?.querySelector<HTMLInputElement>('[data-focus="retype"]');
      field?.focus();
      field?.select();
    }));
    acts.append(look, retype);
    part.append(acts);
    return part;
  };

  const head = (view: PopupView): HTMLElement => {
    const line = make('div', 'head');
    const text = make('span', 'htxt');
    text.append(make('span', view.passage ? 'word label' : 'word', view.passage ? t('popup.ai.passage') : model!.text));
    if (view.phonetic !== null) text.append(make('span', 'phon', view.phonetic));
    line.append(text);
    if (!view.icons) return line;
    const acts = make('span', 'acts');
    if (view.backup !== null) {
      const wrap = make('span', 'keyw');
      const key = make('button', 'ib');
      key.dataset.focus = 'key';
      key.dataset.mengBackup = '';
      key.setAttribute('aria-label', t('popup.fallbackIcon'));
      key.append(icon('key'), make('span', 'dot'));
      const pop = make('span', 'kpop', `${t(view.backup.from === view.backup.to ? 'popup.fallbackSame' : 'popup.fallback', { from: providerText(t, view.backup.from), to: providerText(t, view.backup.to) })} `);
      const fix = make('button', 'link', t('popup.fixKey'));
      fix.addEventListener('click', trusted(() => handlers.action('open_keys')));
      pop.append(fix);
      wrap.append(key, pop);
      acts.append(wrap);
    }
    acts.append(iconButton('details', t('popup.details'), () => handlers.action('details')));
    acts.append(iconButton('again', t('popup.again'), () => handlers.action('again')));
    acts.append(discardButton());
    line.append(acts);
    return line;
  };

  const tabRow = (view: PopupView): HTMLElement => {
    const row = make('div', 'tabs');
    row.setAttribute('role', 'tablist');
    row.setAttribute('aria-label', t('popup.tabs'));
    const focusable = view.open ?? view.tabs[0]?.tab;
    for (const { tab, busy } of view.tabs) {
      const item = make('div', `tab${pinned === tab ? ' pinned' : ''}`);
      item.setAttribute('role', 'tab');
      item.setAttribute('aria-selected', String(view.open === tab));
      item.tabIndex = tab === focusable ? 0 : -1;
      item.dataset.tab = tab;
      item.dataset.focus = `tab-${tab}`;
      const pin = make('button', 'pinb');
      const pinLabel = pinned === tab ? t('popup.unpin') : t('popup.pin');
      pin.setAttribute('aria-label', pinLabel);
      pin.tabIndex = -1;
      pin.dataset.pin = tab;
      pin.append(busy ? aiWait() : icon(tab), icon('pin', 16, 'ic-pin'), tip(pinLabel));
      pin.firstElementChild!.classList.add('ic-main');
      pin.addEventListener('click', trusted(() => togglePin(tab)));
      item.append(pin, make('span', 'lb', t(TAB_LABEL[tab])));
      item.addEventListener('click', trusted(() => select(tab)));
      item.addEventListener('mouseenter', () => {
        if (tabTimer !== null) clearTimeout(tabTimer);
        tabTimer = setTimeout(() => {
          tabTimer = null;
          select(tab);
        }, TAB_HOVER_MS);
      });
      item.addEventListener('mouseleave', () => {
        if (tabTimer !== null) clearTimeout(tabTimer);
        tabTimer = null;
      });
      item.addEventListener('keydown', (event) => {
        if (!event.isTrusted) return;
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (step === 0 && event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (step === 0) {
          select(tab);
          return;
        }
        const at = view.tabs.findIndex((one) => one.tab === tab);
        const next = view.tabs[(at + step + view.tabs.length) % view.tabs.length]!.tab;
        ui = { ...ui, selected: next };
        render();
        card?.querySelector<HTMLElement>(`[data-focus="tab-${next}"]`)?.focus();
      });
      row.append(item);
    }
    return row;
  };

  /** The AI's meaning takes the place of the dictionary's gloss: the line fades in once, when it changes source, so the change is seen. */
  const meaningLine = (meaning: Exclude<PopupView['meaning'], 'waiting' | null>): HTMLElement => {
    const ai = meaning.from === 'ai';
    const line = make('div', ai ? 'mean' : 'mean dict');
    if (ai && shownFrom === 'dictionary') swappedAt = performance.now();
    const since = swappedAt === null ? Infinity : performance.now() - swappedAt;
    // Every chunk of the stream draws the line again: a later line picks the fade up where the last one was, so it is not cut short.
    if (ai && since < SWAP_MS) {
      line.classList.add('swap');
      line.style.animationDelay = `-${Math.round(since)}ms`;
    }
    const label = t(ai ? 'popup.fromAi' : 'popup.fromDictionary');
    const sign = make('span', ai ? 'src src-ai' : 'src');
    sign.dataset.mengSource = meaning.from;
    const who = ai ? model!.payer?.who ?? null : null;
    const said = tip(label);
    if (who !== null) said.append(make('span', 'wh', who));
    sign.append(iconSvg(ai ? PAGE_ICONS.ai : PAGE_ICONS.dictionary, { size: 14, label: who === null ? label : `${label}. ${who}` }), said);
    line.append(sign);
    if (meaning.lead === null) line.append(document.createTextNode(meaning.text));
    else line.append(make('span', 'lead', meaning.lead), document.createTextNode(meaning.text.slice(meaning.lead.length)));
    return line;
  };

  const dictionaryPanel = (alone: boolean): HTMLElement => {
    const panel = make('div', 'panel dictp');
    panel.setAttribute('role', alone ? 'region' : 'tabpanel');
    panel.dataset.panel = 'dictionary';
    if (model!.dictionary === 'loading') {
      const wait = make('div', 'wait');
      wait.append(dots(), document.createTextNode(t('popup.dictionary')));
      panel.append(wait);
      return panel;
    }
    if (model!.dictionary === null) return panel;
    const { gloss, rows } = dictionaryRows(model!.dictionary, alone);
    const list = make('div', 'dictl');
    if (gloss !== null) list.append(make('div', 'gloss', gloss));
    for (const row of rows) {
      const line = make('div', 'sense');
      line.append(make('span', 'pos', row.pos), make('span', null, row.text));
      list.append(line);
    }
    panel.append(list);
    return panel;
  };

  const newsLine = (shown: { line: NewsLine; entered: boolean }): HTMLElement => {
    const { line } = shown;
    const hint = Object.hasOwn(NEWS_HINT, line.feature) ? t(NEWS_HINT[line.feature]!) : null;
    const tip = Object.hasOwn(NEWS_TIP, line.feature) ? t(NEWS_TIP[line.feature]!) : null;
    const row = make('div', shown.entered ? 'news' : 'news enter');
    row.dataset.mengNews = `${line.kind}:${line.feature}`;
    shown.entered = true;
    const main = make('button', 'main');
    main.dataset.mengNewsOpen = '';
    const mk = make('span', 'mk');
    const markSvg = handlers.mark?.();
    if (markSvg !== undefined) mk.append(markSvg);
    const text = make('span', 'tx');
    if (line.kind === 'new' && hint !== null) text.append(make('b', null, t('news.newLabel')), document.createTextNode(` ${hint}`));
    else if (tip !== null) say(text, tip);
    const go = make('span', 'go', t(line.kind === 'new' ? 'news.see' : 'news.tryShort'));
    go.append(icon('next', 15));
    main.append(mk, text, go);
    main.addEventListener('click', trusted(() => handlers.news?.('open')));
    const no = make('button', 'no');
    no.dataset.mengNewsQuiet = '';
    no.setAttribute('aria-label', t('news.later'));
    no.append(icon('close', 15));
    no.addEventListener('click', trusted(() => {
      news = null;
      handlers.news?.('quiet');
      render();
    }));
    row.append(main, no);
    return row;
  };

  const render = (): void => {
    if (model === null || at === null) return;
    const view = viewOf(model, ui, t);
    const fresh = card === null;
    const focused = (popup.root.activeElement as HTMLElement | null)?.dataset.focus;
    card ??= make('div', still ? 'card' : 'card enter');
    if (fresh) {
      warmTips(card);
      holdSize(card);
      const mine = card;
      mine.addEventListener('pointerdown', (event) => { if (ui.confirming && !(event.target instanceof Element && event.target.closest('.askw') !== null)) dropAsk(); });
    }
    // While the pointer is inside, the card never shrinks under it (a shorter tab of a card above its word would pull the tab row down): it keeps its height until the pointer leaves.
    if (card.matches('.card:hover')) card.style.minHeight = `${Math.max(card.offsetHeight, Number.parseFloat(card.style.minHeight) || 0)}px`;
    const parts: Node[] = [head(view)];
    if (view.scan === 'ask' && model.scan !== undefined) parts.push(askPart(model.scan));
    if (view.lemma !== null) parts.push(lemmaLine(view.lemma));
    if (view.meaning === 'waiting') parts.push(make('span', 'skel'));
    else if (view.meaning !== null) parts.push(meaningLine(view.meaning));
    shownFrom = view.meaning === null || view.meaning === 'waiting' ? null : view.meaning.from;
    if (view.wait !== null) {
      const wait = make('div', 'wait');
      wait.dataset.mengWait = view.wait;
      wait.append(view.wait === 'dictionary' ? dots() : aiWait(), document.createTextNode(t(view.wait === 'dictionary' ? 'popup.dictionary' : view.wait === 'ai' ? 'popup.explaining' : 'popup.translating')));
      parts.push(wait);
    }
    if (view.body !== null) {
      const body = say(make('div', 'panel body'), view.body ?? '');
      if (model.state === 'loading') body.append(make('span', 'caret'));
      body.dataset.panel = 'translation';
      parts.push(body);
    }
    if (view.tabs.length > 0) {
      parts.push(tabRow(view));
      if (view.open === 'dictionary') parts.push(dictionaryPanel(false));
      else if (view.open !== null) {
        const busy = view.tabs.find((one) => one.tab === view.open)?.busy === true;
        // Three lines held for the AI's parts while they arrive and after, so the card does not shrink when the text ends.
        const panel = say(make('div', 'panel hold'), model.sections.find((section) => section.key === view.open)?.text.trim() ?? '');
        if (busy) panel.append(make('span', 'caret'));
        panel.setAttribute('role', 'tabpanel');
        panel.dataset.panel = view.open;
        parts.push(panel);
      }
    }
    if (view.dictionaryOnly) parts.push(dictionaryPanel(true));
    if (view.scan === 'read' || view.scan === 'fixed') {
      const line = make('div', 'cap scan', t(view.scan === 'fixed' ? 'popup.scan.fixed' : 'popup.scan.tag'));
      line.dataset.mengScanTag = view.scan;
      parts.push(line);
    }
    if (view.footer === 'reused') parts.push(make('div', 'cap', t('popup.reused')));
    else if (view.footer === 'nothing') parts.push(make('div', 'foot', t('popup.nothing')));
    else if (view.footer === 'noAnswer') {
      const foot = make('div', 'foot', `${t('popup.noAnswer')} `);
      const again = make('button', 'link', t('popup.again'));
      again.dataset.action = 'again';
      again.addEventListener('click', trusted(() => handlers.action('again')));
      foot.append(again);
      parts.push(foot);
    }
    const notice = signing === null || typeof signing === 'string' || view.notice === null ? view.notice : signInNotice(signing, view.notice);
    if (signing === 'done' && model.state === 'loading') {
      const note = make('div', 'note ok');
      note.setAttribute('role', 'status');
      note.dataset.mengSignIn = 'done';
      const text = make('div', 'note-text');
      text.append(icon('check'), make('span', null, t('popup.signedIn')));
      note.append(text);
      parts.push(note);
    } else if (signing === 'waiting' && notice !== null) {
      const note = make('div', 'note limit');
      note.setAttribute('role', 'status');
      note.dataset.mengSignIn = 'waiting';
      const text = make('div', 'note-text');
      text.append(dots(), make('span', null, t('popup.signingIn')));
      note.append(text);
      parts.push(note);
    } else if (notice !== null) {
      const note = make('div', notice.kind === 'limit' ? 'note limit' : 'note');
      note.setAttribute('role', 'status');
      const text = make('div', 'note-text');
      text.append(icon(notice.kind === 'limit' ? 'limit' : 'error'), make('span', null, t(notice.text, notice.vars)));
      note.append(text);
      if (notice.buttons.length > 0) {
        const acts = make('div', 'note-acts');
        const reportable = notice.buttons.some(([action]) => action === 'report');
        notice.buttons.forEach(([action, label], index) => {
          const button = make('button', action === 'report' ? 'btn ghost' : index === 0 && !reportable ? 'btn primary' : 'btn', buttonText(action, label, model!, t));
          button.dataset.action = action;
          button.addEventListener('click', trusted(() => handlers.action(action)));
          acts.append(button);
        });
        note.append(acts);
      }
      parts.push(note);
    }
    if (view.payer !== null) {
      const line = make('div', 'cap', view.payer);
      line.dataset.mengPayer = '';
      line.setAttribute('role', 'status');
      parts.push(line);
    }
    if (news !== null && model.state === 'settled' && notice === null && signing === null) parts.push(newsLine(news));
    // Each chunk of the answer draws the card again: the reader who has scrolled into it stays where they were.
    const read = card.querySelector<HTMLElement>('.panel');
    const readTo = read?.scrollTop ?? 0;
    const readIn = read?.dataset.panel;
    card.replaceChildren(...parts);
    if (fresh) popup.root.replaceChildren(card);
    if (focused !== undefined) card.querySelector<HTMLElement>(`[data-focus="${focused}"]`)?.focus();
    placeCard();
    const now = card.querySelector<HTMLElement>('.panel');
    if (readTo > 0 && now !== null && now.dataset.panel === readIn) now.scrollTop = readTo;
    popup.element.dataset.mengState = model.state;
    popup.element.dataset.mengTab = view.open ?? '';
    if (model.error === null) delete popup.element.dataset.mengError;
    else popup.element.dataset.mengError = String(model.error.code);
    attach(popup.element, at.anchor);
  };

  return {
    setPrefs(locale: Locale, pin: PopupTab | null, tipsLeft: number, hover = false, look: DotPrefs = DEFAULT_DOT_PREFS): void {
      const changed = locale !== t.locale || pin !== pinned;
      if (locale !== t.locale) t = translator(locale);
      pinned = pin;
      mTipsLeft = tipsLeft;
      hoverLookup = hover;
      dot = look;
      if (changed) render();
    },
    /** The cards opened while this is on come with no entrance: a card asked for from the keyboard is simply there. */
    setStill(on: boolean): void {
      still = on;
    },
    open(anchor: Anchor, next: PopupModel): void {
      at = { anchor, clippers: clippersOf(anchor), clear: clearOf(anchor) };
      dress(anchor);
      stopTone ??= watchTone(() => { if (at !== null && model !== null) dress(at.anchor); });
      if (model !== null && card !== null) {
        card.classList.remove('enter');
        card.style.minHeight = '';
        card.querySelector('.panel')?.scrollTo(0, 0);
      }
      if (model === null) card = null;
      shownFrom = null;
      swappedAt = null;
      ui = { selected: null, openPin: pinned, confirming: false };
      news = null;
      retyping = false;
      if (signing !== 'done') signing = null;
      model = next;
      popup.element.dataset.mengPopup = 'open';
      render();
    },
    apply(event: CardEvent): void {
      if (model === null) return;
      if (event.type === 'payer') model.payer = event;
      else if (event.type === 'dictionary') model.dictionary = event.entry;
      else if (event.type === 'fallback') model.fallbacks = [...(model.fallbacks ?? []), { from: event.from, to: event.to, key: event.key, ...(event.spent === true ? { spent: true } : {}) }];
      else if (event.type === 'section') {
        const held = model.sections.find((section) => section.key === event.key);
        if (held === undefined) model.sections.push({ key: event.key, text: event.append });
        else held.text += event.append;
      } else {
        model.sections = partsOf(event.item.answer) ?? model.sections;
        model.state = event.error === null ? 'settled' : 'error';
        if (signing === 'done') signing = null;
        model.error = event.error;
        model.recalled = event.recalled;
        if (model.dictionary === 'loading') model.dictionary = null;
      }
      render();
    },
    /** Ends the lookup the card shows with `error`, when it could not even start. Nothing happens while the card is closed. */
    fail(error: MengError): void {
      if (model === null) return;
      model.state = 'error';
      model.error = error;
      if (model.dictionary === 'loading') model.dictionary = null;
      render();
    },
    close: shut,
    mark(count: number, ignored: boolean): void {
      popup.element.dataset.mengMarks = String(count);
      popup.element.dataset.mengUnderlined = String(count);
      popup.element.dataset.mengIgnored = String(ignored);
      if ((count > 0 || ignored) && !popup.element.isConnected) attach(popup.element, null);
    },
    /** Follows a sign-in the card's notice started. `done` lasts until the lookup that follows it ends. */
    signIn(next: PopupSignIn): void {
      signing = next;
      render();
    },
    /** The what's-new line for the lookup the card shows, once that lookup has settled well. A card in a full-screen element stays quiet: it sits on a film. */
    news(line: NewsLine | null): void {
      if (model === null || model.state !== 'settled' || document.fullscreenElement !== null) return;
      news = line === null ? null : { line, entered: false };
      render();
    },
    isOpen: (): boolean => model !== null,
    /** Esc closes the question of "Bỏ" before it closes the card. */
    dropQuestion: (): boolean => dropAsk(true),
    /** Places the card again, when what it stands next to moved without a scroll or a resize of this window. */
    follow,
    /** Whether an event happened on the card or the M, or a target is one of them. Ask with the event: inside a page's web component (a dialog of Material
     *  Web) its target, seen from the window, is the component, and only the path shows the card in it. */
    contains: (target: EventTarget | Event | null): boolean => (target instanceof Event ? ownsPath(target) : target === popup.element || target === bubble.element),
    /** `pointer` is where the mouse was released; a selection made with the keyboard has none. */
    showBubble(anchor: Anchor, pointer?: { x: number; y: number }): void {
      const near = nearOf(anchor);
      const buried = (): boolean => {
        const { left, top, width, height } = endRect(anchor);
        return near !== null && coveredAt(near, left + width / 2, top + height / 2);
      };
      // Text that something covers from the start, such as a clear layer of the page's own, is read through it. Asked before the M is on the page,
      // which would have the browser lay the page out once more.
      const clear = !inPicture(anchor) && !buried();
      unwatchHover();
      hovering = null;
      const button = make('button', 'm');
      button.setAttribute('aria-label', t('popup.bubble'));
      button.append(make('span', 'mv', 'M'));
      button.style.setProperty('--dot', `${dot.size}px`);
      button.style.setProperty('--fade', `${dot.fade}ms`);
      if (mTipsLeft > 0) {
        const label = make('span', 'mtip', t('popup.bubble'));
        label.append(make('span', 'kbd', altShortcut('M')));
        button.append(label);
        // Counts every time the tooltip has fully shown, a second hover on the same M included; the last one hides it at once.
        let timer: ReturnType<typeof setTimeout> | null = null;
        const wait = (): void => {
          timer ??= setTimeout(() => {
            timer = null;
            if (!button.isConnected || !label.isConnected || !button.matches(':hover:not(.rest), :focus-visible')) return;
            mTipsLeft = Math.max(0, mTipsLeft - 1);
            handlers.mTipShown();
            if (mTipsLeft === 0) button.addEventListener('mouseleave', () => label.remove(), { once: true });
          }, TIP_DELAY_MS + 180);
        };
        const stop = (): void => { if (timer !== null) clearTimeout(timer); timer = null; };
        button.addEventListener('mouseenter', wait);
        button.addEventListener('focus', wait);
        button.addEventListener('mouseleave', stop);
        button.addEventListener('blur', stop);
      }
      button.addEventListener('mouseenter', () => dressBubble(button));
      button.addEventListener('focus', () => dressBubble(button));
      bubble.root.replaceChildren(button);
      bubbleAt = { anchor, clippers: clippersOf(anchor) };
      const spot = bubbleSpot(endRect(anchor), viewport(bubbleAt.clippers), dot);
      if (hoverLookup) watchHover(button, pointer ?? null, pointer !== undefined && spot !== null && onM(spot, pointer), bubbleAt.clippers);
      if (pointer !== undefined && spot !== null && pointerIn(spot, pointer)) {
        button.classList.add('rest');
        button.addEventListener('mouseleave', () => button.classList.remove('rest'), { once: true });
      }
      placeBubble();
      bubble.element.dataset.mengBubble = 'shown';
      attach(bubble.element, anchor);
      const turn = ++looks;
      const shownAt = Date.now();
      const look = (): void => {
        if (turn !== looks) return;
        const { width, height } = endRect(anchor);
        if ((width === 0 && height === 0) || (clear && buried())) unbubble();
        else if (Date.now() - shownAt < GONE_SOON_MS) requestAnimationFrame(look);
        else setTimeout(look, GONE_LOOK_MS);
      };
      requestAnimationFrame(look);
    },
    bubbleShown: (): boolean => bubbleAt !== null,
    hideBubble: unbubble,
  };
}
export type Popup = ReturnType<typeof createPopup>;

/** How many lookups the card's "Bỏ" erases: every lookup of the same word (or passage) on the page, as the side panel's row holds them, the card's own included
 *  while the page's marks do not have it yet. Case and spaces around aside, as the background folds the word. */
export function wordLookupCount(marks: readonly Pick<MarkView, 'lookupId' | 'mode' | 'text'>[], id: MarkView['lookupId'], word: { mode: 'word' | 'passage'; text: string } | null): number {
  const own = word ?? marks.find((mark) => mark.lookupId === id) ?? null;
  if (own === null) return 1;
  const folded = own.text.trim().toLowerCase();
  const ids = new Set(marks.filter((mark) => mark.mode === own.mode && mark.text.trim().toLowerCase() === folded).map((mark) => mark.lookupId));
  ids.add(id);
  return ids.size;
}

/** The dictionary the device holds for a looked-up place (`Meng.markDictionary`). */
export type MarkEntry = Pick<DictionaryEntry, 'phonetic' | 'senses'> | null;
/** A hover on a place looked up before shows what the device holds for it; nothing goes to the network. Its dictionary is the mark's own, or `entry` for a
 *  mark read without it (`details: false`). */
export const markModel = (mark: MarkView, entry?: MarkEntry): PopupModel => ({
  text: mark.text,
  mode: mark.mode,
  dictionary: markDictionary(mark, entry),
  sections: mark.meaning === null ? [] : mark.mode === 'passage' ? [{ key: 'translation', text: mark.meaning }] : [
    { key: 'meaning', text: mark.meaning },
    ...((mark.answerLemma ?? mark.lemma) === null ? [] : [{ key: 'lemma', text: (mark.answerLemma ?? mark.lemma)! }]),
    ...mark.sections.filter((section) => section.key !== 'meaning').map(({ key, text }) => ({ key, text })),
  ],
  state: 'mark', error: null,
});
/** The dictionary part of a mark's card: the phonetic and the senses, from the mark or from `entry`. */
export function markDictionary(mark: MarkView, entry?: MarkEntry): Omit<DictionaryEntry, 'rev'> | null {
  const phonetic = entry === undefined ? mark.phonetic : entry?.phonetic ?? null;
  const senses = entry === undefined ? mark.senses : entry?.senses ?? [];
  return phonetic === null && senses.length === 0 ? null : { wordKey: mark.text as never, sources: [], translation: null, phonetic, senses, definitions: [], fetchedAt: 0 as never };
}
