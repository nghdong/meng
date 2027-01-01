import type { Capture, MengError } from '@meng/domain';
import { LIMITS, SAY_URL, deriveKeys, newLookupId } from '@meng/domain';
import type { Translate } from '@meng/ui/i18n';
import type { CardEvent, PopupModel, PopupUi, PopupView } from '../content/popup.ts';
import { partsOf, viewOf } from '../content/popup.ts';
import { contextOf } from '../content/sentence.ts';
import { looksLikeCode } from '../content/words.ts';
import type { Guess } from './quick-guess.ts';
import { isVietnamese, squash } from './quick-guess.ts';

/** The page every quick lookup is saved under. It is not an address, so the webapp shows its title as plain text, and no content script ever draws its lookups. */
export const QUICK_URL = 'meng:quick';

/** The paste key as each system writes it. */
export const pasteShortcut = (platform: string = typeof navigator === 'undefined' ? '' : navigator.platform): string => (platform.startsWith('Mac') ? '⌘V' : 'Ctrl+V');

const clip = (text: string, limit: number): string => (text.length <= limit ? text : text.slice(0, limit));

const LATIN = /\p{Script=Latin}/u;
const WORD_MAX = 40;
const SECRET_MIN = 20;
/** A word that English would not write, as a password of letters only is: a capital after a small letter inside it ("CorrectHorseBattery", "xKqvTzRw"),
 *  no vowel in five letters or more, or seven consonants in a row (English stops at six, as in "catchphrase"). Brand names such as "iPhone" are held too: the
 *  person can still paste them by hand. */
const unspeakable = (token: string): boolean =>
  /\p{Ll}\p{Lu}/u.test(token) || (token.length >= 5 && !/[aeiouy]/iu.test(token)) || /[b-df-hj-np-tv-xz]{7}/iu.test(token);
/** One token that people copy to use, not to learn: a link, code, anything with a digit or a sign of a password in it, or letters no English word has. */
const SECRET_SIGN = /[\d@#$%^&*+~]/;
const tokenIsSecret = (token: string): boolean => looksLikeCode(token) || SECRET_SIGN.test(token) || [...token].length > WORD_MAX || unspeakable(token);
/** Inside a sentence, only a long run that mixes letters and digits is held back, such as a key after `KEY=`. */
const holdsSecret = (text: string): boolean => text.split(' ').some((token) => token.length >= SECRET_MIN && /\d/.test(token) && /\p{L}/u.test(token));

/** What Meng does with the clipboard it read by itself. `held`: it is neither put in the box nor sent anywhere. `unlikely`: it does not read as something to
 *  look up (a password, a code, a link, numbers). `vietnamese`: Meng asks first, since people copy Vietnamese to send to others far more often than to put in
 *  English. `long`: it is longer than a lookup may be. The person can still paste it by hand. */
export type Clip = { kind: 'empty' } | { kind: 'ok'; text: string } | { kind: 'held'; why: 'unlikely' | 'vietnamese' | 'long' };
export function clipOf(raw: string): Clip {
  const text = squash(raw.normalize('NFC'));
  if (text === '') return { kind: 'empty' };
  if (text.length > LIMITS.text) return { kind: 'held', why: 'long' };
  if (!LATIN.test(text) || (text.includes(' ') ? holdsSecret(text) : SECRET_SIGN.test(text))) return { kind: 'held', why: 'unlikely' };
  if (isVietnamese(text)) return { kind: 'held', why: 'vietnamese' };
  return !text.includes(' ') && tokenIsSecret(text) ? { kind: 'held', why: 'unlikely' } : { kind: 'ok', text };
}

/** The lookup of what the person meant. Vietnamese to put in English has a page of its own, which says what it asks, and no context. */
export function captureOf(guess: Exclude<Guess, { kind: 'soon' | 'long' }>, title: string, at: number): Capture {
  const capture = wholeCapture(guess.topic, title, at);
  if (guess.kind !== 'say') return capture;
  return { ...capture, context: { sentence: '', paragraph: '', before: '', after: '' }, page: { kind: 'web', url: SAY_URL[guess.shape], title: capture.page.kind === 'web' ? capture.page.title : '' } };
}

/** The lookup of everything in the box. A bare word is its own sentence, so the same word asked again finds the same place and is replayed without a new AI call
 *  (with no sentence, `deriveKeys` makes every lookup a place of its own). */
export function wholeCapture(text: string, title: string, at: number): Capture {
  return {
    id: newLookupId(at as never), text,
    context: { sentence: clip(text, LIMITS.sentence), paragraph: clip(text, LIMITS.paragraph), before: '', after: '' },
    page: { kind: 'web', url: QUICK_URL, title: clip(title, LIMITS.title) }, anchor: null, capturedAt: at as never,
  };
}

/** A piece of the text in the box: a word the person can pick, or what stands between two words. */
export interface Token { text: string; start: number; end: number; word: boolean }
const WORD = /[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;
export function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  for (const match of text.matchAll(WORD)) {
    if (match.index > at) tokens.push({ text: text.slice(at, match.index), start: at, end: match.index, word: false });
    at = match.index + match[0].length;
    tokens.push({ text: match[0], start: match.index, end: at, word: LATIN.test(match[0]) });
  }
  if (at < text.length) tokens.push({ text: text.slice(at), start: at, end: text.length, word: false });
  return tokens;
}

/** The lookup of one word picked in the text of the box: the text is its page, so the AI explains the word in that sentence. `text` is already squashed. */
export function wordCapture(text: string, token: Pick<Token, 'start' | 'end'>, title: string, at: number): Capture {
  return {
    id: newLookupId(at as never), text: text.slice(token.start, token.end),
    context: contextOf(text, token.start, token.end),
    page: { kind: 'web', url: QUICK_URL, title: clip(title, LIMITS.title) }, anchor: null, capturedAt: at as never,
  };
}

export const startModel = (capture: Capture): PopupModel =>
  ({ text: capture.text, mode: deriveKeys(capture).mode, dictionary: 'loading', sections: [], state: 'loading', error: null });
/** The popup's `apply`, as a pure step: React draws from the model it returns. */
export function applyEvent(model: PopupModel, event: CardEvent): PopupModel {
  if (event.type === 'payer') return { ...model, payer: event };
  if (event.type === 'dictionary') return { ...model, dictionary: event.entry };
  if (event.type === 'fallback') return { ...model, fallbacks: [...(model.fallbacks ?? []), { from: event.from, to: event.to, key: event.key, ...(event.spent === true ? { spent: true } : {}) }] };
  if (event.type === 'section') {
    const held = model.sections.some((section) => section.key === event.key);
    return {
      ...model,
      sections: held ? model.sections.map((section) => (section.key === event.key ? { ...section, text: section.text + event.append } : section))
        : [...model.sections, { key: event.key, text: event.append }],
    };
  }
  return {
    ...model, sections: partsOf(event.item.answer) ?? model.sections, state: event.error === null ? 'settled' : 'error', error: event.error,
    recalled: event.recalled, dictionary: model.dictionary === 'loading' ? null : model.dictionary,
  };
}
export const failModel = (model: PopupModel, error: MengError): PopupModel =>
  ({ ...model, state: 'error', error, dictionary: model.dictionary === 'loading' ? null : model.dictionary });

/** Whether a lookup already answers, or is about to answer, what it was asked. Asking the same again (a second Enter, a held key, a second click on a word)
 *  is then not a second question: each one would be saved as a lookup of its own, and "look up again" is a button of its own. A lookup that failed is asked again. */
export const answers = (model: PopupModel | null): boolean => model !== null && model.state !== 'error';

/** `dictionaryBelow`: the dictionary's part shows under the open part, not behind a tab of its own. */
export interface QuickView extends PopupView { dictionaryBelow: boolean }
/** The card of the quick window: the popup's rules, with three differences. The window has room, so a part is always open.
 *  A bare word has no sentence, so its "translation of the sentence" part, which would only repeat the meaning, is left out. And a bare word is what a dictionary
 *  is for: its dictionary part stands open under the AI's explanation, where a tab hid it (Đông, hand test of 0.4.0). */
export function quickView(model: PopupModel, ui: PopupUi, bare: boolean, t: Translate): QuickView {
  const view = viewOf(model, ui, t);
  const entry = model.dictionary;
  const below = bare && !view.passage && !view.dictionaryOnly && view.tabs.length > 0
    && (entry === 'loading' || (entry !== null && (entry.translation !== null || entry.senses.length > 0 || entry.definitions.length > 0)));
  const tabs = view.tabs.filter((one) => !(bare && one.tab === 'translation') && !(below && one.tab === 'dictionary'));
  const open = view.open !== null && tabs.some((one) => one.tab === view.open) ? view.open : tabs[0]?.tab ?? null;
  return { ...view, tabs, open, dictionaryBelow: below };
}
