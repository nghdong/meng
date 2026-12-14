import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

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
