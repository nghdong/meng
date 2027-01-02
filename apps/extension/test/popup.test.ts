import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { NIGHT_STYLE, PAGE_STYLE, VIDEO_STYLE } from '@meng/ui/themes';
import type { MarkView } from '@meng/client';
import { nextDay } from '@meng/domain';
import { timeText, translator } from '@meng/ui/i18n';
import type { PopupModel, PopupUi } from '../src/content/popup.ts';
import { EXTENSION_RELOADED } from '../src/protocol.ts';
import { buttonText, bubbleSpot, cardSize, cardSpot, clipping, endRect, pointerIn, dictionaryRows, leadOf, markModel, noticeOf, popupCss, signInNotice, viewOf, wordLookupCount } from '../src/content/popup.ts';

const GENERIC = new Set(['system-ui', 'sans-serif', 'ui-serif', 'serif']);

const familiesOf = (css: string): string[] => [...css.matchAll(/\bfont(-family)?\s*:\s*([^;}]+)/g)].flatMap(([, longhand, value = '']) => {
  const list = longhand === undefined ? value.replace(/^.*?\d+(?:\.\d+)?(?:px|em|rem|%)(?:\s*\/\s*[\d.]+\w*)?\s+/, '') : value;
  return list.split(',').map((family) => family.trim());
});

test('the popup and the M button drawn on a page use only generic font families', () => {
  const families = familiesOf(popupCss(PAGE_STYLE));
  assert.ok(families.length >= 3, 'the card, the buttons and the M button each set a font');
  assert.deepEqual(families.filter((family) => !GENERIC.has(family)), [], 'a named family, which a page\'s @font-face can redefine');
});

test('on a dark page the card is a neutral dark sheet with the same red M, red button and red line under the open tab', () => {
  const day = popupCss(PAGE_STYLE);
  const night = popupCss(NIGHT_STYLE);
  assert.deepEqual(familiesOf(night).filter((family) => !GENERIC.has(family)), []);
  assert.match(night, /\.card \{[^}]*color: #f1f1f3; background: #232427; border: 1px solid #3d3e45/);
  assert.match(night, /\.btn\.primary \{ background: #c62a1a; color: #ffffff/);
  assert.match(night, /\.mv \{[^}]*background: #c62a1a/, 'the M is the same red dot on every page');
  assert.match(night, /\.link \{ color: #ff9482/, 'red as text turns light, as a red-deep link would sink into the dark sheet');
  assert.match(day, /\.link \{ color: #c62a1a/);
  for (const css of [night, popupCss(VIDEO_STYLE)]) {
    assert.doesNotMatch(css, /rgba\(255, 255, 255, \.(?:96|55)\)/, 'no white sheet left on a dark card: the hint under the M and the hover of a button on a notice');
    assert.doesNotMatch(css, /#141416|#4a4a52|#6b6b73/, 'no day ink on a dark card');
  }
});

test('the popup is the calm Meng 2 frame in neutral greys: a 1px hairline, a soft shadow, the red-deep primary and the AI wait sparkle', () => {
  const css = popupCss(PAGE_STYLE);
  assert.match(css, /border: 1px solid #e1e1e5/);
  assert.doesNotMatch(css, /#e4dacb|#ece4d6|#5c3a2a|#fdf4db/i, 'no warm beige on the page being read');
  assert.match(css, /\.tab\[aria-selected="true"\] \{[^}]*inset 0 -2px 0 #c62a1a/, 'the open tab is underlined in red');
  assert.ok(css.includes(PAGE_STYLE.shadow));
  assert.match(css, /\.btn\.primary \{ background: #c62a1a/);
  assert.match(css, /width: 320px/);
  assert.doesNotMatch(css, /box-shadow: \d+px \d+px 0/, 'no hard shadow');
  assert.doesNotMatch(css, /#f26b1d/i, 'the old orange is gone');
  assert.match(css, /\.meng-ai \.big/);
  assert.match(css, /prefers-reduced-motion: no-preference/, 'the sparkle moves only when motion is welcome');
});

const BILLS: MarkView = {
  lookupId: 'l1' as never, pending: false, waiting: false, mode: 'word', text: 'bills', anchor: null, pageIndex: null,
  sentence: 'Because this is combined with a spending threshold ($1B/year in one of the bills), most startups will be exempt.',
  lemma: 'bill' as never, status: null, forms: [],
  meaning: 'các dự luật', phonetic: '/bɪlz/', senses: [{ pos: 'noun', terms: ['dự luật'] }] as never,
  sections: [
    { key: 'meaning', label: 'Nghĩa', text: 'các dự luật' },
    { key: 'explanation', label: 'Giải thích', text: '"one of the bills" nói về các dự luật.' },
    { key: 'translation', label: 'Dịch câu', text: 'Vì điều này được kết hợp với ngưỡng chi tiêu…' },
  ],
};

test('a hover on the place that was looked up shows the same card: the meaning, "from" the lemma, and the pinned tab open', () => {
  const model = markModel(BILLS);
  assert.equal(model.state, 'mark');
  assert.deepEqual(model.sections.map((section) => section.key), ['meaning', 'lemma', 'explanation', 'translation']);
  const view = viewOf(model, { selected: null, openPin: 'explanation', confirming: false }, t);
  assert.deepEqual(view.meaning, { text: 'các dự luật', from: 'ai', lead: 'các dự luật' });
  assert.equal(view.lemma, 'bill');
  assert.deepEqual(view.tabs.map((one) => one.tab), ['explanation', 'translation', 'dictionary']);
  assert.equal(view.open, 'explanation');
  assert.equal(view.footer, null);
});

test('the hover card of a lookup the AI did not explain opens the dictionary, with no tab row, and offers to look it up again', () => {
  const view = viewOf(markModel({ ...BILLS, meaning: null, sections: [], lemma: null }), { selected: null, openPin: 'explanation', confirming: false }, t);
  assert.deepEqual(view.meaning, { text: 'dự luật', from: 'dictionary', lead: null });
  assert.deepEqual(view.tabs, []);
  assert.equal(view.dictionaryOnly, true);
  assert.equal(view.footer, 'noAnswer');
  const empty = viewOf(markModel({ ...BILLS, meaning: null, sections: [], lemma: null, phonetic: null, senses: [] }), { selected: null, openPin: null, confirming: false }, t);
  assert.equal(empty.footer, 'nothing');
  assert.equal(empty.meaning, null);
});

test('the hover card of a guest draft shows "from" the lemma the answer gave, though a draft has no vault lemma', () => {
  const view = viewOf(markModel({ ...BILLS, pending: true, lemma: null, answerLemma: 'bill' }), { selected: null, openPin: null, confirming: false }, t);
  assert.equal(view.lemma, 'bill');
});

const VIEW = { width: 1200, height: 800 };
const rectAt = (left: number, top: number, width = 60, height = 18): DOMRect =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
/** The page scrolls by `dy`: the selection's rect, measured again, moves up by as much. */
const scrolled = (rect: DOMRect, dy: number): DOMRect => rectAt(rect.left, rect.top - dy, rect.width, rect.height);

test('the M button is a dot under the end of the selection, a little to the right, and moves with it when the page or a box inside it scrolls', () => {
  const selection = rectAt(300, 400);
  assert.deepEqual(bubbleSpot(selection, VIEW), { left: 384, top: 420 }, 'the middle of the 8px dot stands 28px right of the last character, its box 2px under the line');
  assert.deepEqual(bubbleSpot(scrolled(selection, 250), VIEW), { left: 384, top: 170 }, 'it stays next to the text, not at the same place on the screen');
  assert.deepEqual(bubbleSpot(scrolled(selection, 395), VIEW), { left: 384, top: 25 }, 'near the top it stays under its line');
  assert.deepEqual(bubbleSpot(rectAt(1150, 400), VIEW), { left: 1168, top: 420 }, 'at the right edge it steps in, so the window never cuts it');
  assert.deepEqual(bubbleSpot(selection, VIEW, { aside: 0, size: 12 }), { left: 354, top: 420 }, 'the reader sets how far aside it stands and how large it is');
});

test('with no room under the selection the M stands beside its last line, whole inside the window and clear of the last letter', () => {
  const last = rectAt(300, VIEW.height - 22);
  assert.deepEqual(bubbleSpot(last, VIEW), { left: 384, top: VIEW.height - 24 });
  assert.deepEqual(bubbleSpot(last, VIEW, { aside: 0, size: 8 }), { left: 363, top: VIEW.height - 24 }, 'right at the corner it would cover the selection');
  assert.equal(bubbleSpot(rectAt(10, 1), { ...VIEW, height: 20 })?.top, 0, 'in a frame as low as the M, its top is not cut');
});

test('the dot sits at the end of the last selected line, not at the corner of the whole selection', () => {
  const lines = [rectAt(100, 400, 500), rectAt(100, 430, 120), rectAt(220, 460, 0)];
  const range = { getClientRects: () => lines as unknown as DOMRectList, getBoundingClientRect: () => rectAt(100, 400, 500, 78) };
  assert.deepEqual(endRect(range), lines[1], 'the empty box of a selection that runs to the start of the next line does not count');
  const collapsed = { getClientRects: () => [] as unknown as DOMRectList, getBoundingClientRect: () => rectAt(5, 6, 7, 8) };
  assert.deepEqual(endRect(collapsed), rectAt(5, 6, 7, 8));
});

test('a dot that appears under the pointer waits for the pointer to leave before it blooms', () => {
  const spot = { left: 352, top: 383 };
  assert.equal(pointerIn(spot, { x: 360, y: 395 }), true, 'released right where the dot appears');
  assert.equal(pointerIn(spot, { x: 340, y: 409 }), false, 'released at the middle of the last word');
});

test('the M button hides while the selection is off the screen, and comes back with it', () => {
  const selection = rectAt(300, 400);
  assert.equal(bubbleSpot(scrolled(selection, 500), VIEW), null, 'scrolled past the top');
  assert.equal(bubbleSpot(scrolled(selection, -500), VIEW), null, 'scrolled past the bottom');
  assert.equal(bubbleSpot(rectAt(0, 0, 0, 0), VIEW), null, 'its text left the page');
  assert.ok(bubbleSpot(scrolled(selection, 100), VIEW) !== null);
});

test('in a box that scrolls inside the page, the M button and the popup hide once the text leaves the box', () => {
  const box = { top: 130, left: 180, bottom: 330, right: 820 };
  const word = rectAt(300, 300);
  assert.ok(bubbleSpot(word, { ...VIEW, clips: [box] }) !== null);
  assert.equal(bubbleSpot(scrolled(word, -60), { ...VIEW, clips: [box] }), null, 'below the bottom edge of the box, though still on the screen');
  assert.equal(cardSpot(scrolled(word, -60), 320, { ...VIEW, clips: [box] }), null);
  assert.ok(cardSpot(scrolled(word, 100), 320, { ...VIEW, clips: [box] }) !== null);
});

test('the open popup follows its text on scroll and flips above it near the bottom of the screen', () => {
  const word = rectAt(300, 200);
  assert.deepEqual(cardSpot(word, 320, VIEW), { left: 284, top: 226, bottom: null, maxHeight: 420 }, '16px left of the word, so the text inside lines up with it');
  assert.deepEqual(cardSpot(scrolled(word, 100), 320, VIEW), { left: 284, top: 126, bottom: null, maxHeight: 420 });
  const low = cardSpot(scrolled(word, -450), 320, VIEW);
  assert.deepEqual(low, { left: 284, top: null, bottom: 158, maxHeight: 420 }, 'below the text there is no room left');
  assert.equal(cardSpot(rectAt(10, 200), 320, VIEW)?.left, 8, 'never closer than 8px to the window');
  assert.equal(cardSpot(scrolled(word, 300), 320, VIEW), null, 'off the screen, it hides until the text comes back');
});

test('the card of a long passage is wider and lower than the card of a word, and never wider than its window', () => {
  assert.deepEqual(cardSize({ mode: 'word', text: 'resilient' }, 1200), { width: 320, tallest: 420 });
  assert.deepEqual(cardSize({ mode: 'passage', text: 'They only shrugged and went back to work.' }, 1200), { width: 320, tallest: 420 }, 'a sentence fits the card of a word');
  const passage = { mode: 'passage' as const, text: 'word '.repeat(600) };
  assert.deepEqual(cardSize(passage, 1200), { width: 400, tallest: 320 });
  assert.equal(cardSize(passage, 360).width, 344, 'a frame narrower than the card');
  const { width, tallest } = cardSize(passage, VIEW.width);
  assert.equal(cardSpot(rectAt(300, 200), width, VIEW, null, [], tallest)?.maxHeight, 320);
});

test('a passage that leaves no readable room over or under it gets its card beside it, or over its end, whole inside the window', () => {
  const fills = rectAt(300, -30, 440, 900);
  assert.deepEqual(cardSpot(fills, 400, VIEW, null, [], 320), { left: 748, top: 472, bottom: null, maxHeight: 320 }, 'beside its column');
  assert.deepEqual(cardSpot(rectAt(700, -30, 440, 900), 400, VIEW, null, [], 320)?.left, 292, 'on the left when the right is full');
  assert.deepEqual(cardSpot(rectAt(300, 100, 440, 670), 400, VIEW, null, [], 320)?.top, 450, 'level with the end of the passage');
  const wide = cardSpot(rectAt(20, -30, 1160, 900), 400, VIEW, null, [], 320);
  assert.deepEqual(wide, { left: 780, top: 472, bottom: null, maxHeight: 320 }, 'no room beside a wide column: over the end of the passage');
  const shallow = cardSpot(fills, 344, { width: 360, height: 280 }, null, [], 320);
  assert.deepEqual(shallow, { left: 8, top: 8, bottom: null, maxHeight: 264 }, 'a window lower than the card');
  assert.deepEqual(cardSpot(rectAt(300, 300, 440, 300), 400, VIEW, null, [], 320)?.bottom, VIEW.height - 300 + 8, 'room for a readable card over it: over it, as ever');
});

test('the popup of a word in a box to keep clear opens over the box, and under it only when there is no room over', () => {
  const word = rectAt(300, 400);
  const subtitle = { top: 380, left: 200, bottom: 460, right: 800 };
  assert.deepEqual(cardSpot(word, 320, VIEW, subtitle), { left: 284, top: null, bottom: VIEW.height - 380 + 8, maxHeight: 364 }, 'room under the word, yet the second line stays readable');
  const high = cardSpot(scrolled(word, 300), 320, VIEW, { ...subtitle, top: 80, bottom: 160 });
  assert.deepEqual(high, { left: 284, top: 168, bottom: null, maxHeight: 420 }, 'under the whole box, not under the word');
});

test('the card of a word beside a reading frame keeps out of the framed image, and covers it only when no place is free', () => {
  // Wikipedia, 20th century: the word ends a line just left of an image floated right, which Meng read (Đông's hand test of 0.4.0).
  const word = rectAt(575, 180, 105, 20);
  const frame = { left: 684, top: 160, right: 1104, bottom: 280 };
  assert.deepEqual(cardSpot(word, 320, VIEW, null, []), { left: 559, top: 208, bottom: null, maxHeight: 420 }, 'with no frame, under the word as ever');
  assert.deepEqual(cardSpot(word, 320, VIEW, null, [frame]), { left: 356, top: 208, bottom: null, maxHeight: 420 }, 'slid left off the frame, still under the word');
  const wide = { left: 150, top: 545, right: 1050, bottom: 795 };
  const low = rectAt(575, 520, 105, 20);
  assert.deepEqual(cardSpot(low, 320, VIEW, null, [wide]), { left: 559, top: null, bottom: VIEW.height - 520 + 8, maxHeight: 420 },
    'an image as wide as the text column under the word: the card opens over the word');
  const near = rectAt(575, 100, 105, 20);
  assert.deepEqual(cardSpot(near, 320, VIEW, null, [{ ...wide, top: 125 }]), { left: 559, top: 128, bottom: null, maxHeight: 420 },
    'no room over the word either: the card opens where it would have and covers the frame whole');
  assert.deepEqual(cardSpot(word, 320, VIEW, null, [{ left: 0, top: 0, right: 0, bottom: 0 }]), cardSpot(word, 320, VIEW), 'a box it does not meet changes nothing');
});

const t = translator('vi');
const ENTRY = {
  wordKey: 'relentless' as never, sources: [], translation: 'không ngừng', phonetic: '/rɪˈlent.ləs/', fetchedAt: 0 as never,
  senses: [{ pos: 'tính từ', terms: ['tàn nhẫn', 'không ngừng'] }, { pos: 'trạng từ', terms: ['relentlessly: không ngừng'] }],
  definitions: [{ pos: 'adjective', gloss: 'never stopping', example: null }],
};
const fresh = (over: Partial<PopupModel> = {}): PopupModel => ({ text: 'relentless', mode: 'word', dictionary: 'loading', sections: [], state: 'loading', error: null, ...over });
const PINNED: PopupUi = { selected: null, openPin: 'explanation', confirming: false };

test('one lookup, beat by beat: a placeholder while the dictionary works, its gloss while the AI works, then the AI meaning in the same place', () => {
  const opened = viewOf(fresh(), PINNED, t);
  assert.equal(opened.meaning, 'waiting');
  assert.equal(opened.wait, 'dictionary', 'three dots for the dictionary');
  assert.equal(opened.icons, false);
  assert.deepEqual(opened.tabs, []);

  const dictionary = viewOf(fresh({ dictionary: ENTRY }), PINNED, t);
  assert.deepEqual(dictionary.meaning, { text: 'không ngừng', from: 'dictionary', lead: null }, 'regular weight');
  assert.equal(dictionary.wait, 'ai', 'the sparkle for the AI');
  assert.equal(dictionary.phonetic, '/rɪˈlent.ləs/');
  assert.deepEqual(dictionary.tabs, []);

  const streaming = viewOf(fresh({ dictionary: ENTRY, sections: [{ key: 'meaning', text: 'dồn dập' }, { key: 'explanation', text: 'Từ này' }] }), PINNED, t);
  assert.deepEqual(streaming.meaning, { text: 'dồn dập', from: 'ai', lead: 'dồn dập' }, 'in place of the gloss, its first sense bold');
  assert.equal(streaming.wait, null);
  assert.deepEqual(streaming.tabs, [{ tab: 'explanation', busy: true }, { tab: 'translation', busy: true }, { tab: 'dictionary', busy: false }]);
  assert.equal(streaming.open, 'explanation', 'the pinned tab opens by itself');
  assert.equal(streaming.icons, true, 'the three icons are there while the AI writes');

  const writing = viewOf(fresh({ dictionary: ENTRY, sections: [{ key: 'meaning', text: 'dồn dập' }, { key: 'explanation', text: 'Từ này.' }, { key: 'translation', text: 'Ít' }] }), PINNED, t);
  assert.deepEqual(writing.tabs.map((one) => one.busy), [false, true, false], 'a part is done once the next one starts');

  const lone = (sections: PopupModel['sections']): unknown => viewOf(fresh({ lone: true, dictionary: ENTRY, sections }), PINNED, t).tabs.map((one) => one.tab);
  const begun = [{ key: 'meaning', text: 'dồn dập' }];
  assert.deepEqual(lone(begun), ['explanation', 'dictionary'], 'no translation is on its way for a word looked up alone');
  assert.deepEqual(lone([...begun, { key: 'translation', text: 'Dồn dập!' }]), ['explanation', 'translation', 'dictionary'], 'a server that still sends one is shown');
});

test('the pinned tab stands first and opens; the order changes only when the card opens again; no pin shows the word and the meaning only', () => {
  const done = fresh({ dictionary: ENTRY, state: 'settled', sections: [{ key: 'meaning', text: 'dồn dập' }, { key: 'explanation', text: 'Vì…' }, { key: 'translation', text: 'Ít…' }] });
  const dictionaryFirst = viewOf(done, { selected: null, openPin: 'dictionary', confirming: false }, t);
  assert.deepEqual(dictionaryFirst.tabs.map((one) => one.tab), ['dictionary', 'explanation', 'translation']);
  assert.equal(dictionaryFirst.open, 'dictionary');
  const moved = viewOf(done, { selected: 'translation', openPin: 'dictionary', confirming: false }, t);
  assert.deepEqual(moved.tabs.map((one) => one.tab), ['dictionary', 'explanation', 'translation'], 'moving to a tab does not reorder the row');
  assert.equal(moved.open, 'translation');
  const none = viewOf(done, { selected: null, openPin: null, confirming: false }, t);
  assert.equal(none.open, null);
  assert.equal(none.tabs.length, 3, 'the row stays, so any part is one hover away');
});

test('a tab with nothing in it is not drawn: no dictionary entry, no Dictionary tab', () => {
  const view = viewOf(fresh({ dictionary: null, state: 'settled', sections: [{ key: 'meaning', text: 'lối đá vây ráp' }, { key: 'explanation', text: 'Từ mượn.' }] }), PINNED, t);
  assert.deepEqual(view.tabs.map((one) => one.tab), ['explanation']);
  assert.equal(view.phonetic, null);
});

test('only the dictionary answered: it opens with no tab row, and the notice with one red button sits at the bottom', () => {
  const view = viewOf(fresh({ dictionary: ENTRY, state: 'error', error: { code: 'quota_exhausted', message: '' } }), PINNED, t);
  assert.deepEqual(view.tabs, []);
  assert.equal(view.dictionaryOnly, true);
  assert.deepEqual(view.meaning, { text: 'không ngừng', from: 'dictionary', lead: null });
  assert.deepEqual(view.notice, { kind: 'limit', text: 'popup.notice.quota_exhausted', vars: { time: timeText(t, nextDay(Date.now())) }, buttons: [['open_keys', 'popup.useOwnKey']] });
  const rows = dictionaryRows(ENTRY, true);
  assert.equal(rows.gloss, null, 'the gloss is already the meaning line');
  assert.equal(rows.rows.length, 3, 'at most three rows');
  assert.equal(dictionaryRows(ENTRY, false).gloss, 'không ngừng', 'next to the AI meaning the gloss leads the Dictionary tab');
});

test('AI turned off for words: the dictionary opens and nothing is reported, because it is not an error', () => {
  const view = viewOf(fresh({ dictionary: ENTRY, state: 'settled' }), PINNED, t);
  assert.equal(view.dictionaryOnly, true);
  assert.equal(view.notice, null);
  assert.equal(view.footer, null);
  assert.equal(viewOf(fresh({ dictionary: null, state: 'settled' }), PINNED, t).footer, 'nothing');
});

test('every error is one sentence; limits are cream, errors are red; an unknown code gets the general sentence and the code is never shown; only a Meng-side error offers a report', () => {
  const of = (code: string) => noticeOf({ code, message: code }, [], t);
  assert.deepEqual(of('anonymous_limit_reached').buttons, [['sign_in', 'action.signIn'], ['open_keys', 'popup.useOwnKey']]);
  assert.equal(of('session_expired').kind, 'limit');
  assert.equal(of('offline').kind, 'error');
  assert.deepEqual(of('client_too_old').buttons, [['update', 'popup.update']]);
  assert.deepEqual(of('budget_paused').buttons, [['again', 'action.retry'], ['open_keys', 'popup.useOwnKey']]);
  assert.deepEqual(of('capacity_exhausted').buttons, [['again', 'action.retry']]);
  assert.deepEqual(of('provider_refused').buttons, []);
  assert.deepEqual(of('guest_grant_limited'), { kind: 'limit', text: 'popup.notice.guest_grant_limited', buttons: [['sign_in', 'action.signIn'], ['open_keys', 'popup.useOwnKey']] });
  assert.deepEqual(of('a_code_from_a_newer_server'), { kind: 'error', text: 'popup.notice.unknown', buttons: [['again', 'action.retry'], ['report', 'popup.report']] });
  for (const code of ['internal', 'provider_unavailable']) assert.ok(of(code).buttons.some(([action]) => action === 'report'), `${code} offers a report`);
  for (const code of ['quota_exhausted', 'offline', 'anonymous_limit_reached', 'provider_refused', 'budget_paused', 'session_expired']) {
    assert.ok(!of(code).buttons.some(([action]) => action === 'report'), `${code} is not a Meng fault, so no report button`);
  }
  for (const code of ['quota_exhausted', 'offline', 'internal', 'a_code_from_a_newer_server']) assert.doesNotMatch(t(of(code).text), new RegExp(code));
});

test('after the extension reloads under an open tab, the card asks to reload the page instead of waiting forever', () => {
  const notice = noticeOf({ code: EXTENSION_RELOADED, message: '' }, [], t);
  assert.deepEqual(notice, { kind: 'error', text: 'popup.notice.reloaded', buttons: [['reload', 'popup.reloadPage']] });
  assert.equal(t(notice.text), 'Meng vừa được cập nhật. Tải lại trang để tra tiếp.');
});

test('keys: a backup key that worked is only a key icon; when every key failed, one sentence names them and "Use a Meng lookup" leads', () => {
  const answered = viewOf(fresh({ dictionary: ENTRY, state: 'settled', fallbacks: [{ from: 'anthropic', to: 'google' }], sections: [{ key: 'meaning', text: 'dồn dập' }] }), PINNED, t);
  assert.deepEqual(answered.backup, { from: 'anthropic', to: 'google' });
  assert.equal(answered.notice, null);
  assert.equal(t('popup.fallback', { from: 'Claude', to: 'Gemini' }), 'Key Claude không dùng được, Meng đã dùng Gemini.');

  const all = noticeOf({ code: 'key_rejected', message: '' }, [{ from: 'anthropic', to: 'google' }, { from: 'google', to: null }], t);
  assert.equal(t(all.text, all.vars), 'Key Claude và Gemini đều không dùng được.');
  assert.deepEqual(all.buttons, [['use_quota', 'popup.useQuota'], ['open_keys', 'popup.fixKey']]);
  assert.equal(t('popup.useQuota'), 'Tra bằng lượt Meng');
  const allView = viewOf(fresh({ dictionary: ENTRY, state: 'error', error: { code: 'key_rejected', message: '' }, fallbacks: [{ from: 'anthropic', to: 'google' }, { from: 'google', to: null }] }), PINNED, t);
  assert.equal(allView.backup, null, 'no key icon next to the notice');

  const one = noticeOf({ code: 'key_rejected', message: '' }, [{ from: 'anthropic', to: null }], t);
  const gemini = noticeOf({ code: 'key_rejected', message: '' }, [{ from: 'google', to: 'google', key: 'google' }, { from: 'google', to: 'google', key: 'google-2' }, { from: 'google', to: null, key: 'google-3' }], t);
  assert.deepEqual(gemini.buttons.map(([action]) => action), ['use_quota', 'open_keys'], 'three Gemini keys are three keys: the Meng quota is offered');
  assert.equal(t(gemini.text, gemini.vars), 'Cả 3 key Gemini đều không dùng được.');
  assert.equal(translator('en')(gemini.text, gemini.vars), 'None of your 3 Gemini keys worked.');
  assert.deepEqual(one, { kind: 'error', text: 'popup.notice.key_rejected', buttons: [['use_quota', 'popup.useQuota'], ['open_keys', 'popup.fixKey']] }, 'one key that failed asks too');
  const busy = noticeOf({ code: 'provider_unavailable', message: '' }, [{ from: 'anthropic', to: null }], t);
  assert.equal(busy.buttons[0]?.[0], 'use_quota');
  for (const code of ['provider_refused', 'provider_unavailable']) {
    const spent = noticeOf({ code, message: '' }, [{ from: 'anthropic', to: null, spent: true }], t);
    assert.equal(t(spent.text, spent.vars), 'Key Claude đã hết tiền hoặc chạm trần.', 'the text is not to blame');
    assert.deepEqual(spent.buttons, [['use_quota', 'popup.useQuota'], ['open_keys', 'popup.fixKey']]);
  }
  assert.deepEqual(noticeOf({ code: 'provider_refused', message: '' }, [{ from: 'google', to: null }], t).buttons, [['use_quota', 'popup.useQuota']]);
  assert.ok(!noticeOf({ code: 'provider_unavailable', message: '' }, [], t).buttons.some(([action]) => action === 'use_quota'), 'no key of this device failed: nothing to go on without');
  const en = translator('en');
  const allEn = noticeOf({ code: 'key_rejected', message: '' }, [{ from: 'anthropic', to: 'google' }, { from: 'google', to: null }], en);
  assert.equal(en(allEn.text, allEn.vars), 'Neither your Claude nor your Gemini key worked.');
});

test('offline before the dictionary answered: no meaning line, only the notice; cut midway: what arrived stays, tabs included', () => {
  const offline = viewOf(fresh({ dictionary: null, state: 'error', error: { code: 'offline', message: '' } }), PINNED, t);
  assert.equal(offline.meaning, null);
  assert.equal(offline.dictionaryOnly, false);
  assert.equal(offline.notice?.text, 'popup.notice.offline');
  assert.equal(offline.icons, false, 'only the word and the notice');
  const reloaded = viewOf(fresh({ dictionary: null, state: 'error', error: { code: EXTENSION_RELOADED, message: '' } }), PINNED, t);
  assert.deepEqual([reloaded.notice?.text, reloaded.icons], ['popup.notice.reloaded', false], 'the extension reloaded: no icon that cannot work');
  const cut = viewOf(fresh({ dictionary: ENTRY, state: 'error', error: { code: 'interrupted', message: '' }, sections: [{ key: 'meaning', text: 'dồn dập' }, { key: 'explanation', text: 'Từ này tả' }] }), PINNED, t);
  assert.deepEqual(cut.tabs.map((one) => one.tab), ['explanation', 'dictionary']);
  assert.equal(cut.open, 'explanation');
  assert.equal(cut.notice?.text, 'popup.notice.interrupted');
});

test('a passage has only its translation: no tab row, "Đang dịch…" while it waits, and a reused answer says no lookup was spent', () => {
  const waiting = viewOf(fresh({ text: 'The coach was quieter.', mode: 'passage', dictionary: null }), PINNED, t);
  assert.equal(waiting.passage, true);
  assert.equal(waiting.wait, 'translating');
  const done = viewOf(fresh({ text: 'The coach was quieter.', mode: 'passage', dictionary: null, state: 'settled', recalled: 'reuse', sections: [{ key: 'translation', text: 'Huấn luyện viên kiệm lời hơn.' }] }), PINNED, t);
  assert.equal(done.body, 'Huấn luyện viên kiệm lời hơn.');
  assert.deepEqual(done.tabs, []);
  assert.equal(done.footer, 'reused');
});

test('a sign-in started from the trial notice that fails says why, in place of that notice, and keeps the other way out', () => {
  const t = translator('vi');
  const offered = noticeOf({ code: 'anonymous_limit_reached', message: '' }, undefined, t);
  assert.deepEqual(signInNotice({ failed: 'sign_in_cancelled' }, offered).buttons.map(([action]) => action), ['sign_in', 'open_keys']);
  const refused = signInNotice({ failed: 'extension_not_allowed' }, offered);
  assert.deepEqual([refused.text, refused.buttons.map(([action]) => action)], ['error.extension_not_allowed', ['open_keys']]);
  assert.equal(signInNotice({ failed: 'offline' }, offered).text, 'signIn.offlineTitle');
  assert.equal(signInNotice({ failed: 'refused' }, offered).text, 'signIn.refusedTitle');
  assert.deepEqual(signInNotice({ failed: 'in_options' }, offered), { kind: 'limit', text: 'popup.signInOptions', buttons: [] });
  assert.equal(signInNotice({ failed: 'something_new' }, offered).text, 'signIn.failedTitle');
});

test('only the first sense of the AI meaning is bold: the text before the first comma, semicolon or bracket, and a long meaning with no break is not bold at all', () => {
  assert.equal(leadOf('kiên cường, mau phục hồi'), 'kiên cường');
  assert.equal(leadOf('dồn dập'), 'dồn dập', 'a short meaning is all bold');
  assert.equal(leadOf('dự luật; luật đang bàn'), 'dự luật');
  assert.equal(leadOf('ngân hàng (nơi gửi tiền)'), 'ngân hàng');
  assert.equal(leadOf('số (báo, tạp chí), ấn bản'), 'số (báo, tạp chí)', 'one bare word keeps its bracket');
  assert.equal(leadOf('ô (trong bảng tính)'), 'ô (trong bảng tính)');
  assert.equal(leadOf('có khả năng chịu đựng và nhanh chóng phục hồi sau mọi khó khăn lớn'), null, 'too long to stand out');
  assert.equal(leadOf(', lạ'), null, 'nothing before the break');
  assert.equal(leadOf('"Resilient" ở đây có nghĩa là kiên cường, bền bỉ'), null, 'an old answer that opens with a lead-in');
  assert.equal(leadOf('ở đây là kiên cường, bền bỉ'), null);
});

test('clipping leaves out a body that hands its overflow to the viewport, and everything above the fullscreen element', () => {
  const at = (tag: string, overflow: string, fullscreen = false) => ({ tag, overflow: [overflow, overflow] as const, fullscreen });
  const visible = ['visible', 'visible'] as const;
  // YouTube: the body hides its overflow and is 0px high, while the card's text sits in a player that clips for real.
  assert.deepEqual(clipping([at('SPAN', 'visible'), at('DIV', 'hidden'), at('BODY', 'hidden')], visible), [false, true, false]);
  // A body under an html that hides its own overflow clips.
  assert.deepEqual(clipping([at('DIV', 'visible'), at('BODY', 'auto')], ['hidden', 'auto']), [false, true]);
  assert.deepEqual(clipping([at('DIV', 'hidden', true), at('DIV', 'hidden'), at('BODY', 'hidden')], ['clip', 'clip']), [true, false, false]);
});

test('the card\'s "Bỏ" counts every lookup of its word on the page, case and spaces aside, its own included before the marks have it', () => {
  const id = (n: number) => `01900000-0000-7000-8000-00000000000${n}` as MarkView['lookupId'];
  const marks = [
    { lookupId: id(1), mode: 'word' as const, text: 'Timeout' },
    { lookupId: id(2), mode: 'word' as const, text: 'timeout ' },
    { lookupId: id(3), mode: 'word' as const, text: 'timeouts' },
    { lookupId: id(4), mode: 'passage' as const, text: 'timeout' },
  ];
  assert.equal(wordLookupCount(marks, id(1), null), 2, 'a hover card reads its word from its mark');
  assert.equal(wordLookupCount(marks, id(9), { mode: 'word', text: 'TIMEOUT' }), 3, 'a lookup just made, not drawn yet');
  assert.equal(wordLookupCount(marks, id(4), null), 1, 'a passage is its own');
  assert.equal(wordLookupCount([], id(9), null), 1);
  const t = translator('vi');
  assert.equal(t('popup.discardYesMany', { count: 3 }), 'Bỏ 3 lần tra');
});

test('a word read unsure from a picture asks first and shows nothing else; a word read from a picture says so', () => {
  const ui = { selected: null, openPin: null, confirming: false };
  const asking = viewOf({ text: 'rnodern', mode: 'word', dictionary: null, sections: [], state: 'mark', error: null, scan: { read: 'rnodern', guess: 'modern', ask: true, fixed: false } }, ui, t);
  assert.equal(asking.scan, 'ask');
  assert.equal(asking.icons, false);
  assert.equal(asking.footer, null);
  assert.deepEqual(asking.tabs, []);
  const fixed = viewOf({ ...markModel(BILLS), scan: { read: 'bi11s', guess: null, ask: false, fixed: true } }, ui, t);
  assert.equal(fixed.scan, 'fixed');
  assert.equal(fixed.icons, true);
  assert.equal(viewOf({ ...markModel(BILLS), scan: { read: 'bills', guess: null, ask: false, fixed: false } }, ui, t).scan, 'read');
  assert.equal(viewOf(markModel(BILLS), ui, t).scan, null);
});

test('no content script asks for a bare `:hover` or `:active`, which matches only links on a page in quirks mode (no doctype), Meng\'s shadow roots included', () => {
  const dir = join(import.meta.dirname, '../src/content');
  const bare = /(?:matches|closest|querySelector(?:All)?)\(\s*(['"`])(?:[^'"`]*[\s,>+~])?:(?:hover|active)(?=[\s,>+~]|\1)/;
  assert.match("button.matches(':hover')", bare);
  assert.match("button.matches(':focus-visible, :hover')", bare);
  assert.doesNotMatch("button.matches('.m:hover')", bare);
  assert.deepEqual(readdirSync(dir).filter((name) => bare.test(readFileSync(join(dir, name), 'utf8'))), []);
});

test('who paid: one line only after Meng changed the payer by itself, and the button after a failed key names who would pay', () => {
  const settled = fresh({ dictionary: ENTRY, state: 'settled', sections: [{ key: 'meaning', text: 'dồn dập' }] });
  const payer = { type: 'payer', who: 'Tra bằng lượt Meng', notice: null, next: null } as const;
  assert.equal(viewOf(settled, PINNED, t).payer, null);
  assert.equal(viewOf({ ...settled, payer }, PINNED, t).payer, null, 'who paid stays in the tooltip');
  const notice = 'Nhóm đã hết lượt hôm nay, giờ dùng lượt Meng.';
  assert.equal(viewOf({ ...settled, payer: { ...payer, notice } }, PINNED, t).payer, notice);
  assert.equal(viewOf({ ...settled, state: 'loading', payer: { ...payer, notice } }, PINNED, t).payer, null);
  assert.equal(buttonText('use_quota', 'popup.useQuota', settled, t), 'Tra bằng lượt Meng');
  assert.equal(buttonText('use_quota', 'popup.useQuota', { ...settled, payer: { ...payer, next: 'Tra bằng AI của nhóm' } }, t), 'Tra bằng AI của nhóm');
  assert.equal(buttonText('open_keys', 'popup.fixKey', { ...settled, payer: { ...payer, next: 'Tra bằng AI của nhóm' } }, t), t('popup.fixKey'));
});
