import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HeldKeyView, Timestamp } from '@meng/domain';
import type { Locale } from '@meng/ui/i18n';
import { MESSAGES, translator } from '@meng/ui/i18n';
import { LocaleContext } from '../src/locale.tsx';
import { HeldKeyCard, Intro } from '../src/screens/held-key.tsx';

const render = (locale: Locale, element: ReactElement): string => renderToStaticMarkup(createElement(LocaleContext, { value: translator(locale) }, element));
const held: HeldKeyView = {
  provider: 'anthropic', model: 'claude-haiku-5-5', hint: 'Lm4q', createdAt: Date.UTC(2026, 11, 22) as Timestamp, state: 'ready', pausedBy: null, trouble: null,
  restUntil: null, capMicroUsd: 10_000_000, spentMicroUsd: 1_234_567, lookups: 2_057,
};
const card = (locale: Locale, change: Partial<HeldKeyView> = {}, canSend = true): string =>
  render(locale, createElement(HeldKeyCard, { held: { ...held, ...change }, group: null, canSend, onChange: async () => true, onDelete: async () => true, onReplace: () => {} }));

test('the card tells the vendor, the last characters, the lookups and the money left in the language of the reader', () => {
  const vi = card('vi');
  for (const text of ['Claude ····Lm4q', 'Claude Haiku 5.5', '2.057 lượt tra', 'Còn khoảng 8,76 USD / 10 USD tháng này', 'Đang chạy']) assert.ok(vi.includes(text), text);
  const en = card('en');
  for (const text of ['2,057 lookups', 'About 8.76 USD left of 10 USD this month', 'Running']) assert.ok(en.includes(text), text);
  assert.ok(card('vi', { spentMicroUsd: 10, lookups: 1 }).includes('Còn khoảng 9,99 USD / 10 USD tháng này'), 'a first lookup is not free');
  assert.ok(!vi.includes('data-meng-notice'), 'a key at work needs no notice');
});

test('a key that is not at work says why, unless its owner paused it', () => {
  assert.ok(card('vi', { state: 'resting', trouble: 'no_credit' }).includes(MESSAGES.vi['web.held.rest.no_credit']));
  assert.ok(card('vi', { state: 'resting', trouble: 'key_rejected' }).includes(MESSAGES.vi['web.held.rest.key_rejected']));
  assert.ok(card('vi', { state: 'resting', trouble: 'a_later_trouble' }).includes(MESSAGES.vi['web.held.rest.other']));
  assert.ok(card('vi', { state: 'capped' }).includes(MESSAGES.vi['web.held.capped.title']));
  assert.ok(card('vi', { state: 'paused', pausedBy: 'operator' }).includes(MESSAGES.vi['web.held.operator.title']));
  assert.ok(card('vi', { state: 'stopped' }).includes(MESSAGES.vi['web.held.stopped.title']));
  assert.ok(!card('vi', { state: 'stopped' }).includes('data-meng-held-turn'), 'its owner cannot turn it on while the operator stopped every key');
  assert.ok(!card('vi', { state: 'paused', pausedBy: 'owner' }).includes('data-meng-notice'));
  assert.ok(!card('vi', { state: 'resting', trouble: 'no_credit' }, false).includes('data-meng-held-replace'), 'no offer to send another key to a server that takes none');
  assert.ok(card('vi', { state: 'a_later_state' }).includes('a_later_state'));
});

test('the first screen names how long backups last only when the server says so', () => {
  const intro = (backupDays: number | null): string => render('vi', createElement(Intro, { backupDays, onStart: () => {} }));
  assert.ok(intro(14).includes('khoảng 14 ngày'));
  assert.ok(!/\d+ ngày/.test(intro(null)));
  assert.ok(intro(null).includes(MESSAGES.vi['web.held.stop.bodyNoDays']));
});
