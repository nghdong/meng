import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MessageKey } from '../src/i18n.ts';
import { LOCALES, MESSAGES, altShortcut, dateText, errorText, localeOf, statusText, translator } from '../src/i18n.ts';

const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();

test('every language has every message, with the same placeholders', () => {
  const keys = Object.keys(MESSAGES.vi) as MessageKey[];
  for (const locale of LOCALES) {
    assert.deepEqual(Object.keys(MESSAGES[locale]).sort(), [...keys].sort(), locale);
    for (const key of keys) {
      assert.notEqual(MESSAGES[locale][key].trim(), '', `${locale} ${key}`);
      assert.deepEqual(placeholders(MESSAGES[locale][key]), placeholders(MESSAGES.vi[key]), `${locale} ${key}`);
    }
  }
});

test('the translator fills placeholders and leaves a missing one visible', () => {
  const en = translator('en');
  assert.equal(en('data.imported', { sent: 3, added: 2, rejected: 1 }), 'Sent 3 items: 2 added, 1 rejected.');
  assert.equal(translator('vi')('export.done', { name: 'a.ndjson' }), 'Đã tải về a.ndjson.');
  assert.equal(en('export.done'), 'Downloaded {name}.');
});

test('an English noun follows its count', () => {
  const en = translator('en');
  assert.equal(en('options.hero.user', { n: 1 }), '1 lookup left today.');
  assert.equal(en('options.hero.user', { n: '1' }), '1 lookup left today.');
  assert.equal(en('options.hero.user', { n: 0 }), '0 lookups left today.');
  assert.equal(en('options.hero.user', { n: '1,000' }), '1,000 lookups left today.');
  assert.equal(en('options.signOut.title', { n: 1 }), '1 lookup is not sent yet.');
  assert.equal(en('options.signOut.discard', { n: 3 }), 'Delete those 3 lookups');
  assert.equal(en('panel.times'), '{count} times', 'a missing count reads as many');
  assert.equal(translator('vi')('options.hero.user', { n: 1 }), 'Còn 1 lượt hôm nay.');
});

test('a value of an open list that the catalog does not know is shown as it is', () => {
  const en = translator('en');
  assert.equal(errorText(en, 'offline'), 'Cannot reach Meng.');
  assert.equal(errorText(en, 'quota_exhausted_v9'), 'Error: quota_exhausted_v9');
  assert.equal(errorText(en, 'other'), 'Error: other', 'a key of the catalog that is not an error code');
  assert.equal(statusText(en, 'known'), 'Known');
  assert.equal(statusText(translator('vi'), 'archived'), 'archived');
  assert.equal(statusText(en, 'hasOwnProperty'), 'hasOwnProperty');
});

test('an unknown stored language falls back to Vietnamese, and dates follow the language', () => {
  assert.equal(localeOf('en'), 'en');
  assert.equal(localeOf('fr'), 'vi');
  assert.equal(localeOf(null), 'vi');
  const at = Date.UTC(2026, 10, 29, 12);
  assert.notEqual(dateText(translator('en'), at), dateText(translator('vi'), at));
});

test('Alt+M is written ⌥M on a Mac and Alt+M elsewhere', () => {
  assert.equal(altShortcut('M', 'MacIntel'), '⌥M');
  assert.equal(altShortcut('M', 'Win32'), 'Alt+M');
  assert.equal(altShortcut('M', 'Linux x86_64'), 'Alt+M');
  assert.equal(altShortcut('M', ''), 'Alt+M');
});
