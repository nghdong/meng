import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MESSAGES } from '@meng/ui/i18n';
import { keeps, VIDEO_AI_MESSAGES } from '../release.ts';
import { aroundOf, nextDay, problemOf, videoTitle } from '../src/content/video-ai.ts';
import { forgetTranslations, keepTranslation, readTranslations, VIDEO_LINES, videoLinesOf } from '../src/storage.ts';

const sentences = ['One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.'];
const at = (index: number) => (sentences[index] === undefined ? null : { index, from: 0, to: 1, english: sentences[index], vietnamese: '' });

test('a sentence goes to the AI with three before it and two after it, or as many as the video has', () => {
  assert.deepEqual(aroundOf(at, 3), { before: 'One. Two. Three.', after: 'Five. Six.' });
  assert.deepEqual(aroundOf(at, 4), { before: 'Two. Three. Four.', after: 'Six.' });
  assert.deepEqual(aroundOf(at, 0), { before: '', after: 'Two. Three.' });
  assert.deepEqual(aroundOf(at, 5), { before: 'Three. Four. Five.', after: '' });
});

test('the title sent is the video\'s, without what YouTube adds to the tab', () => {
  assert.equal(videoTitle('(12) How to speak - so that people listen - YouTube'), 'How to speak - so that people listen');
  assert.equal(videoTitle('(99+) Memory - YouTube'), 'Memory');
  assert.equal(videoTitle('(Live) Memory'), '(Live) Memory');
});

test('every reason there is no translation has words, which the file ships in both languages', () => {
  for (const code of ['quota_exhausted', 'anonymous_limit_reached', 'provider_refused', 'key_rejected', 'rate_limited', 'server_too_old', 'session_expired', 'offline', 'no answer', 'a code of a later version']) {
    const key = problemOf(code, true);
    assert.ok(keeps(VIDEO_AI_MESSAGES, key), key);
    assert.ok(MESSAGES.vi[key] !== '' && MESSAGES.en[key] !== '');
  }
  assert.equal(problemOf('offline', true), 'videoAi.offline');
  for (const code of ['invalid_request', 'conflict', 'provider_unavailable', 'a code of a later version']) assert.equal(problemOf(code, true), 'popup.notice.trouble', 'the connection is not to blame');
  assert.equal(problemOf('offline', false), 'popup.notice.reloaded', 'after the extension was reloaded under the page');
});

test('the lookups of the next day open at the next midnight UTC', () => {
  assert.equal(nextDay(Date.UTC(2027, 0, 1, 23, 59)).toISOString(), '2027-01-02T00:00:00.000Z');
  assert.equal(nextDay(Date.UTC(2027, 0, 1)).toISOString(), '2027-01-02T00:00:00.000Z');
});

test('the device keeps the newest translations by video and sentence, and forgets them all at once', async () => {
  const held: Record<string, unknown> = {};
  const saved = (globalThis as { chrome?: unknown }).chrome;
  (globalThis as { chrome?: unknown }).chrome = { storage: { local: {
    get: async (key: string) => ({ [key]: structuredClone(held[key]) }), set: async (items: object) => { Object.assign(held, structuredClone(items)); }, remove: async (key: string) => { delete held[key]; },
  } } };
  try {
    await Promise.all([keepTranslation('v1', 'One.', 'Một.'), keepTranslation('v1', 'Two.', 'Hai.'), keepTranslation('v2', 'One.', 'Số một.')]);
    await keepTranslation('v1', 'One.', 'Một!');
    assert.deepEqual(await readTranslations('v1'), { 'One.': 'Một!', 'Two.': 'Hai.' }, 'two writes at once lose neither, and a later answer replaces the one before');
    assert.deepEqual(await readTranslations('v2'), { 'One.': 'Số một.' });
    held.videoLines = [...Array.from({ length: VIDEO_LINES }, (_, index) => ['v3', `s${index}`, 'x'])];
    await keepTranslation('v4', 'new', 'mới');
    assert.equal((held.videoLines as unknown[]).length, VIDEO_LINES);
    assert.equal((await readTranslations('v3')).s0, undefined, 'the oldest goes first');
    assert.deepEqual(await readTranslations('v4'), { new: 'mới' });
    await forgetTranslations();
    assert.deepEqual(held, {});
  } finally {
    (globalThis as { chrome?: unknown }).chrome = saved;
  }
  assert.deepEqual(videoLinesOf([['v', 'a', 'b'], ['v', 'a'], 'x', ['v', 1, 'b']]), [['v', 'a', 'b']]);
  assert.deepEqual(videoLinesOf('broken'), []);
});
