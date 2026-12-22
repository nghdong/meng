import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FEATURES, OLDER, RELEASES, latestRelease, versionAbove } from '@meng/ui/whats-new';
import type { NewsState } from '../src/news.ts';
import { HINTS, NO_NEWS, TIP_GAP_MS, afterInstall, lineFor, newsOf, panelOpened, quiet, seen, used } from '../src/news.ts';

const DAY = 86_400_000;
const updated = (now = 1_000): NewsState => afterInstall({ ...NO_NEWS, release: '0.0.1' }, 'update', now);

test('versions compare by number, part by part', () => {
  assert.equal(versionAbove('0.10.0', '0.9.9'), true);
  assert.equal(versionAbove('0.4.0', '0.4.0'), false);
  assert.equal(versionAbove('0.4.0', '0.4.1'), false);
  assert.equal(versionAbove('1.0', '0.99.99'), true);
  assert.ok(RELEASES.every((one, i) => i === 0 || versionAbove(RELEASES[i - 1]!.version, one.version)), 'newest first');
  assert.ok(RELEASES.every((one) => one.features.length > 0 || one.cards.length > 0), 'every version has something to show');
});

test('a fresh install is told nothing, an update to a new release starts the hints and lights the dot, the same release again does nothing', () => {
  const installed = afterInstall(NO_NEWS, 'install', 5);
  assert.deepEqual(installed, { ...NO_NEWS, release: latestRelease().version, quietSince: 5 });
  const fresh = updated(7);
  assert.deepEqual(fresh, { ...NO_NEWS, release: latestRelease().version, unseen: true, hintsLeft: HINTS, dot: true, quietSince: 7 });
  assert.equal(afterInstall(fresh, 'update', 99), fresh, 'a patch of the same release');
  assert.equal(afterInstall({ ...NO_NEWS, release: '99.0.0' }, 'update', 1).unseen, false, 'a release this build does not list');
  assert.equal(afterInstall(NO_NEWS, 'update', 1).dot, true, 'an update from a version that kept no news state');
});

test('the first lookups after an update each name one new thing, in the order of the release, and then the card goes quiet', () => {
  let state = updated();
  const named: string[] = [];
  for (let i = 0; i < HINTS + 2; i++) {
    const next = lineFor(state, 2_000 + i, false);
    if (next.line !== null) {
      assert.equal(next.line.kind, 'new');
      named.push(next.line.feature);
    }
    state = next.state;
  }
  assert.deepEqual(named, latestRelease().features.slice(0, HINTS));
  assert.equal(state.unseen, true, 'the panel still says it until "Có gì mới" is opened');
});

test('a thing used after its hint is not named again, and the next untried one follows', () => {
  const [first, second, third] = latestRelease().features;
  let state = updated();
  const one = lineFor(state, 2_000, false);
  assert.deepEqual(one.line, { kind: 'new', feature: first });
  state = used(one.state, second!, 2_100);
  assert.deepEqual(lineFor(state, 2_200, false).line, { kind: 'new', feature: third });
  state = used(used(state, first!, 1), third!, 1);
  const none = lineFor(state, 2_300, false);
  assert.equal(none.line, null, 'everything was used');
  assert.equal(none.state.hintsLeft, 0);
});

test('one place speaks at a time: with the side panel open the card shows nothing and spends no hint', () => {
  const state = updated();
  assert.deepEqual(lineFor(state, 2_000, true), { line: null, state });
});

test('× on the card stops its hints, opening "Có gì mới" quiets everything, opening the panel only clears the toolbar dot', () => {
  const state = updated();
  assert.deepEqual(quiet(state, 9), { ...state, hintsLeft: 0, quietSince: 9 });
  assert.deepEqual(seen(state, 9), { ...state, unseen: false, hintsLeft: 0, dot: false, quietSince: 9 });
  assert.deepEqual(panelOpened(state), { ...state, dot: false });
  assert.equal(panelOpened(NO_NEWS), NO_NEWS);
});

test('a week after Meng last spoke, a lookup may tip one thing never used, once per thing, at most once a week', () => {
  let state = seen(updated(), 0);
  assert.equal(lineFor(state, TIP_GAP_MS - 1, false).line, null, 'not before a week');
  const order = [...latestRelease().features, ...OLDER].filter((id) => FEATURES[id].tip !== null);
  state = used(state, order[0]!, 1);
  const tip = lineFor(state, TIP_GAP_MS, false);
  assert.deepEqual(tip.line, { kind: 'tip', feature: order[1] });
  assert.equal(lineFor(tip.state, TIP_GAP_MS + DAY, false).line, null, 'the next one waits another week');
  const later = lineFor(tip.state, 2 * TIP_GAP_MS, false);
  assert.deepEqual(later.line, { kind: 'tip', feature: order[2] });
  let rest = later.state;
  for (let week = 3; week < 20; week++) rest = lineFor(rest, week * TIP_GAP_MS, false).state;
  assert.equal(lineFor(rest, 30 * TIP_GAP_MS, false).line, null, 'every thing was tipped once');
  assert.deepEqual(new Set(rest.tipped).size, rest.tipped.length);
});

test('the stored state is read defensively: unknown things and bad values fall back', () => {
  assert.deepEqual(newsOf(undefined), NO_NEWS);
  assert.deepEqual(newsOf('nope'), NO_NEWS);
  const read = newsOf({ release: '0.4.0', unseen: true, hintsLeft: 40, dot: 'yes', used: { image: 3, hologram: 4, youtube: 'x' }, tipped: ['pdf', 'hologram'], quietSince: 'x' });
  assert.deepEqual(read, { release: '0.4.0', unseen: true, hintsLeft: HINTS, dot: false, used: { image: 3 }, tipped: ['pdf'], quietSince: 0 });
  const used1 = used(read, 'image', 99);
  assert.equal(used1, read, 'the first use is kept');
});
