import assert from 'node:assert/strict';
import { test } from 'node:test';
import { translator } from '@meng/ui/i18n';
import { agoText, recentId, sourceText } from '../src/pages/pdf/recent.ts';

const vi = translator('vi');
const en = translator('en');

test('a web file is one row per URL, a file on this computer one row per fingerprint', () => {
  assert.equal(recentId({ kind: 'web', url: 'https://cs.example.edu/os/lecture-4.pdf' }, 'f1', 'lecture-4.pdf'), 'web:https://cs.example.edu/os/lecture-4.pdf');
  assert.equal(recentId({ kind: 'local', handle: {} }, 'f1', 'Bài đọc.pdf'), 'local:f1');
  assert.equal(recentId({ kind: 'local', handle: {} }, null, 'Bài đọc.pdf'), 'local:Bài đọc.pdf');
  assert.equal(recentId({ kind: 'path', url: 'file:///Users/an/B%C3%A0i%20%C4%91%E1%BB%8Dc.pdf' }, 'f1', 'Bài đọc.pdf'), 'local:f1');
});

test('the source is "this computer" or the host of the URL', () => {
  assert.equal(sourceText(vi, { kind: 'local', handle: {} }), 'Trên máy này');
  assert.equal(sourceText(en, { kind: 'local', handle: {} }), 'On this computer');
  assert.equal(sourceText(vi, { kind: 'path', url: 'file:///Users/an/lecture-4.pdf' }), 'Trên máy này');
  assert.equal(sourceText(vi, { kind: 'web', url: 'https://cs.example.edu/os/lecture-4.pdf?token=abc' }), 'cs.example.edu');
});

test('the last opening reads as minutes, hours, then calendar days and weeks, then a date', () => {
  const now = new Date(2026, 11, 13, 20, 0).getTime();
  const at = (days: number, hour: number) => new Date(2026, 11, 13 - days, hour, 0).getTime();
  assert.equal(agoText(vi, now - 20_000, now), 'vừa xong');
  assert.equal(agoText(vi, now - 5 * 60_000, now), '5 phút trước');
  assert.equal(agoText(vi, at(0, 9), now), '11 giờ trước');
  assert.equal(agoText(vi, at(1, 23), now), 'hôm qua', 'yesterday evening is yesterday, though fewer than 24 hours ago');
  assert.equal(agoText(vi, at(3, 12), now), '3 ngày trước');
  assert.equal(agoText(en, at(9, 12), now), '1 week ago');
  assert.equal(agoText(en, at(15, 12), now), '2 weeks ago');
  assert.match(agoText(vi, at(60, 12), now), /2026/);
  assert.equal(agoText(vi, now + 60_000, now), 'vừa xong', 'a clock moved back reads as now');
});
