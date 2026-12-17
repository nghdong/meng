import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { MESSAGES } from '@meng/ui/i18n';
import { extensionSettingsUrl, fileHint, fileSwitchLabel } from '../src/pages/file-access.ts';

test('with file access off, a silent tab whose URL Chrome hides or that is a file gets the note', () => {
  assert.equal(fileHint(undefined, false), true);
  assert.equal(fileHint('file:///Users/a/page.html', false), true);
  assert.equal(fileHint('https://story.example/a.html', false), false, 'a web page that gave no answer is not about files');
});

test('with file access on, no tab gets the note: a file page answers, and a chrome:// page has nothing to turn on', () => {
  assert.equal(fileHint(undefined, true), false);
  assert.equal(fileHint('file:///Users/a/page.html', true), false);
});

test('the switch is named as Chrome labels it, in the language of Chrome', () => {
  assert.equal(MESSAGES.en[fileSwitchLabel('en-US')], 'Allow access to file URLs');
  assert.equal(MESSAGES.vi[fileSwitchLabel('vi')], 'Cho phép truy cập vào các URL của tệp');
  assert.equal(MESSAGES.vi[fileSwitchLabel('en-GB')], 'Allow access to file URLs', 'a Vietnamese Meng on an English Chrome names the English switch');
});

test('the settings link opens Meng on chrome://extensions', () => {
  assert.equal(extensionSettingsUrl('abc'), 'chrome://extensions/?id=abc');
});

test('the content script runs on file pages, so a local page can be looked up once Chrome allows it', () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../manifest.json'), 'utf8')) as { content_scripts: { matches: string[]; js: string[] }[] };
  const everywhere = manifest.content_scripts.filter((script) => script.js.includes('content.js'));
  assert.deepEqual(everywhere.flatMap((script) => script.matches).sort(), ['file:///*', 'http://*/*', 'https://*/*']);
});

test('the subtitle scripts load on YouTube and nowhere else', () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../manifest.json'), 'utf8')) as { content_scripts: { matches: string[]; js: string[]; world?: string; all_frames?: boolean }[] };
  const video = manifest.content_scripts.filter((script) => !script.js.includes('content.js'));
  assert.deepEqual(video.map((script) => [script.js, script.matches, script.world ?? 'ISOLATED', script.all_frames ?? false]), [
    [['youtube.js'], ['https://www.youtube.com/*'], 'ISOLATED', false],
    [['youtube-page.js'], ['https://www.youtube.com/*'], 'MAIN', false],
  ]);
});
