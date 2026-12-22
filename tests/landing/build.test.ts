import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { RELEASES } from '@meng/ui/whats-new';

// The landing deploys apps/landing as it is, with no build step, so the pages built from apps/landing/src are committed.
const root = new URL('../../', import.meta.url);

test('the built landing pages match their sources', () => {
  const run = spawnSync(process.execPath, ['apps/landing/src/build.mjs', '--check'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('the sources of the landing are not served', () => {
  const ignored = readFileSync(new URL('apps/landing/.assetsignore', root), 'utf8').split('\n').map((l) => l.trim());
  assert.ok(ignored.includes('src'));
});

test('the story page links back to the landing and the landing links to the story', () => {
  const landing = readFileSync(new URL('apps/landing/index.html', root), 'utf8');
  const story = readFileSync(new URL('apps/landing/chim-lac.html', root), 'utf8');
  assert.ok(landing.includes('href="/chim-lac"'));
  assert.ok(story.includes('href="/"'));
});

test('the support page links home, the landing links to it, and it names the support email', () => {
  const landing = readFileSync(new URL('apps/landing/index.html', root), 'utf8');
  const support = readFileSync(new URL('apps/landing/support.html', root), 'utf8');
  assert.ok(landing.includes('href="/support"'));
  assert.ok(support.includes('href="/"'));
  assert.ok(support.includes('mailto:nguyenhuydong1998@gmail.com'));
  const keys = [...support.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]);
  const en = support.match(/var EN = (\{.*\});/)?.[1];
  assert.ok(en, 'the English strings are on the page');
  const missing = keys.filter((key) => !(key in JSON.parse(en)));
  assert.deepEqual(missing, [], 'every text has an English version');
});

test('the "Có gì mới" page links home, the landing links to it, and every text of both has an English version', () => {
  const landing = readFileSync(new URL('apps/landing/index.html', root), 'utf8');
  const news = readFileSync(new URL('apps/landing/co-gi-moi.html', root), 'utf8');
  assert.ok(landing.includes('href="/co-gi-moi"'));
  assert.ok(news.includes('href="/"'));
  const english = (page: string): Record<string, string> => JSON.parse(page.match(/window\.MENG_NEWS_EN = (\{.*\});/)?.[1] ?? '{}');
  const keysOf = (page: string): string[] => [...page.matchAll(/data-i18n="([^"]+)"/g), ...page.matchAll(/data-i18n-attr="[^":]+:([^"]+)"/g)].map((m) => m[1]!);
  const newsEn = english(news);
  assert.deepEqual(keysOf(news).filter((key) => !(key in newsEn)), [], 'every text of the page has an English version');
  const homeEn = english(landing);
  assert.deepEqual(keysOf(landing).filter((key) => (key.startsWith('news.') || key.startsWith('wn.')) && !(key in homeEn)), [], 'every news text of the landing has an English version');
});

test('the "Có gì mới" page heads each version with its own number, in both languages, and marks only the first as the newest', () => {
  const news = readFileSync(new URL('apps/landing/co-gi-moi.html', root), 'utf8');
  const english: Record<string, string> = JSON.parse(news.match(/window\.MENG_NEWS_EN = (\{.*\});/)?.[1] ?? '{}');
  const heads = [...news.matchAll(/<h2 class="wn-ver[^>]*><span data-i18n="([^"]+)">([^<]+)<\/span>(.*?)<\/h2>/g)];
  assert.deepEqual(heads.map(([, , text]) => text!.match(/\d+\.\d+\.\d+/)?.[0]), RELEASES.map((one) => one.version));
  assert.deepEqual(heads.map(([, key]) => english[key!]?.match(/\d+\.\d+\.\d+/)?.[0]), RELEASES.map((one) => one.version));
  assert.deepEqual(heads.map(([, , , rest]) => rest!.includes('news.latest')), RELEASES.map((_, i) => i === 0));
});

test('the practice image of the "Có gì mới" page is served', () => {
  const news = readFileSync(new URL('apps/landing/co-gi-moi.html', root), 'utf8');
  const image = news.match(/id="chu-trong-anh"[\s\S]*?<img src="([^"]+)"/)?.[1];
  assert.ok(image);
  assert.ok(readFileSync(new URL(`apps/landing/${image}`, root)).length > 1000);
});
