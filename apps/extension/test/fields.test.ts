import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PageRef } from '@meng/domain';
import type { Field } from '../src/content/fields.ts';
import { fieldCapture, fieldSpan, secretField } from '../src/content/fields.ts';

const PAGE: PageRef = { kind: 'web', url: 'https://mail.example.com/compose', title: 'Draft' };
const field = (value: string, start: number, end: number): Field => ({ value, selectionStart: start, selectionEnd: end }) as unknown as Field;
const around = (value: string, word: string): Field => field(value, value.indexOf(word), value.indexOf(word) + word.length);

test('a word selected in a field is looked up with its sentence, and with no anchor since Meng cannot underline inside a field', () => {
  const text = 'First line here.\nThe committee postponed the vote. Then it rained.';
  const capture = fieldCapture(around(text, 'postponed'), { start: text.indexOf('postponed'), end: text.indexOf('postponed') + 9 }, PAGE, true);
  assert.equal(capture?.text, 'postponed');
  assert.equal(capture?.context.sentence, 'The committee postponed the vote.');
  assert.equal(capture?.context.paragraph, 'The committee postponed the vote. Then it rained.');
  assert.equal(capture?.anchor, null);
  assert.deepEqual(capture?.page, PAGE);
});

test('a field selection follows the page rules: part of a word grows to the word, a space, code or a link is not looked up', () => {
  const text = 'Please type a cogent argument at https://example.com/x';
  const part = fieldCapture(field(text, text.indexOf('cogent') + 1, text.indexOf('cogent') + 4), { start: text.indexOf('cogent') + 1, end: text.indexOf('cogent') + 4 }, PAGE, true);
  assert.equal(part?.text, 'cogent');
  const space = text.indexOf(' a ') + 2;
  assert.equal(fieldCapture(field(text, space, space + 1), { start: space, end: space + 1 }, PAGE, true), null);
  const link = text.indexOf('https');
  assert.equal(fieldCapture(field(text, link, text.length), { start: link, end: text.length }, PAGE, true), null);
});

test('a field with nothing selected has no span', () => {
  assert.equal(fieldSpan(field('hello', 2, 2)), null);
  assert.deepEqual(fieldSpan(field('hello', 0, 5)), { start: 0, end: 5 });
});

test('a field that holds a secret is never read, whatever its type: by its autocomplete, or with its letters hidden', () => {
  for (const autocomplete of ['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc', 'cc-exp', 'section-pay billing CC-Number']) {
    assert.equal(secretField(autocomplete, ''), true, autocomplete);
  }
  assert.equal(secretField('', 'disc'), true);
  assert.equal(secretField('', 'none'), false);
  assert.equal(secretField('', ''), false);
  for (const autocomplete of ['', 'off', 'on', 'name', 'street-address', 'username']) assert.equal(secretField(autocomplete, 'none'), false, autocomplete);
});
