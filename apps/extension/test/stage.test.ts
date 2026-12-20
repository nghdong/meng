import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActName, ActSpec, Stage, StageOptions, VoiceName } from '../src/content/stage.ts';
import { PAGE_STYLE, VIDEO_STYLE } from '@meng/ui/themes';
import { inPlayer } from '../src/content/images.ts';
import { wear } from '../src/content/reading.ts';
import { ACTS, GONE_MS, TIERS, VOICES, createStage, pageStage, stageOf } from '../src/content/stage.ts';

/** A stage with every declared act and voice joined as a plain flag, and one host menu in the seat of the player's menu, as YouTube's ⚙ menu is. */
function rig(options: StageOptions = {}): { stage: Stage; shown: Set<string>; press(name: ActName): void; hostOpens(): void } {
  const stage = createStage(options);
  const shown = new Set<string>();
  for (const name of Object.keys(ACTS) as ActName[]) stage.join(name, { open: () => shown.has(name), close: () => { shown.delete(name); } });
  for (const name of VOICES) stage.voice(name, { open: () => shown.has(`voice:${name}`), close: () => { shown.delete(`voice:${name}`); } });
  stage.host('page', { seat: 'player-menu', open: () => shown.has('host'), close: () => { shown.delete('host'); } });
  return {
    stage,
    shown,
    press(name) {
      stage.opening(name);
      shown.add(name);
    },
    hostOpens() {
      shown.add('host');
      stage.hostOpened();
    },
  };
}
const NAMES = Object.keys(ACTS) as ActName[];
const LAYERS = NAMES.filter((name) => ACTS[name].tier !== 'ink');
const rank = (name: ActName): number => TIERS.indexOf(ACTS[name].tier);
const spec = (name: ActName): ActSpec => ACTS[name];
const pairs = LAYERS.flatMap((first) => LAYERS.filter((second) => second !== first).map((second) => [first, second] as const));

test('every act declares a known tier and seat, and acts that share a seat give way to each other or hold what they hold', () => {
  for (const name of NAMES) assert.ok(TIERS.includes(spec(name).tier), name);
  for (const [a, b] of pairs) {
    if (spec(a).seat !== spec(b).seat) continue;
    assert.ok(spec(a).holds === true || spec(b).holds === true || spec(a).tier === spec(b).tier, `${a} and ${b} share the seat ${spec(a).seat}`);
  }
});

test('pair matrix: an act that opens closes every other act, save one that holds over acts of its tier and below', () => {
  for (const [first, second] of pairs) {
    const { stage, shown, press } = rig();
    press(first);
    press(second);
    assert.ok(shown.has(second), `${second} opened after ${first}`);
    const stays = spec(first).holds === true && rank(first) >= rank(second);
    assert.equal(shown.has(first), stays, `${first} ${stays ? 'stays under' : 'gives way to'} ${second}`);
    // Two acts show together only when the older one holds, as a reading frame under the card of a word read in it.
    const open = stage.open();
    for (const one of open) for (const other of open) if (one !== other && spec(one).seat === spec(other).seat) assert.ok(spec(one).holds === true || spec(other).holds === true, `${one} and ${other} in one seat`);
  }
});

test('pair matrix: nothing appears by itself over an act of a higher tier that does not hold, or while the host has a menu open', () => {
  for (const [first, second] of pairs) {
    const { stage, press } = rig();
    press(first);
    assert.equal(stage.may(second), rank(second) >= rank(first) || spec(first).holds === true, `${second} by itself with ${first} open`);
  }
  for (const name of LAYERS) {
    const { stage, hostOpens } = rig();
    hostOpens();
    assert.equal(stage.may(name), false, `${name} by itself with the host's menu open`);
  }
  for (const name of NAMES.filter((one) => ACTS[one].tier === 'ink')) assert.equal(rig().stage.may(name), true, `${name} is ink, part of the text`);
});

test('the host comes first: its menu closes every act of Meng\'s, and a board in the seat of that menu closes it', () => {
  for (const name of LAYERS) {
    const { shown, press, hostOpens } = rig();
    press(name);
    hostOpens();
    assert.equal(shown.has(name), false, `${name} gives way to the host's menu`);
  }
  for (const name of LAYERS) {
    const { shown, press } = rig();
    shown.add('host');
    press(name);
    assert.equal(shown.has('host'), spec(name).seat !== 'player-menu', `${name} ${spec(name).seat === 'player-menu' ? 'takes' : 'leaves'} the host's menu`);
  }
});

test('Esc closes one answer or board at a time, the highest tier first and then the newest, and leaves invitations to the page', () => {
  for (const [first, second] of pairs) {
    const { stage, shown, press } = rig();
    press(first);
    press(second);
    const before = stage.open();
    const closable = before.filter((name) => rank(name) > TIERS.indexOf('invite'));
    for (const expected of closable) {
      assert.equal(stage.escape(), true, `Esc with ${expected} open`);
      assert.equal(shown.has(expected), false, `${expected} closed by Esc (${first}, then ${second})`);
      assert.equal(stage.open().length, before.length - closable.indexOf(expected) - 1, 'one layer per Esc');
    }
    assert.equal(stage.escape(), false, `nothing more for Esc after ${first} and ${second}`);
  }
  // A card opened over a reading frame closes first.
  const { stage, press } = rig();
  press('frame');
  press('card');
  assert.deepEqual(stage.open(), ['card', 'frame']);
});

test('one voice at a time: a notice takes the place of the one before', () => {
  for (const speaker of VOICES) {
    const { stage, shown } = rig();
    for (const other of VOICES) shown.add(`voice:${other}`);
    stage.saying(speaker);
    shown.add(`voice:${speaker}`);
    assert.deepEqual([...shown].filter((name) => name.startsWith('voice:')), [`voice:${speaker}`], speaker);
  }
});

test('a part that throws, as a script of an extension reloaded under the page, counts as closed, stops nothing else and is told of once', () => {
  const told: unknown[] = [];
  const stage = createStage({ report: (error) => told.push(error) });
  let card = true;
  stage.join('videoPanel', { open: () => { throw new Error('reloaded'); }, close: () => {} });
  stage.join('card', { open: () => card, close: () => { card = false; } });
  assert.equal(stage.may('card'), true);
  stage.opening('mDot');
  assert.equal(card, false);
  const voices: VoiceName[] = [];
  stage.voice('pill', { open: () => true, close: () => { throw new Error('reloaded'); } });
  stage.voice('bird', { open: () => true, close: () => { voices.push('bird'); } });
  stage.saying('toast');
  assert.deepEqual(voices, ['bird']);
  assert.equal(stage.may('card'), true);
  assert.deepEqual(told.map((error) => (error as Error).message), ['reloaded', 'reloaded']);
});

test('a voice of a lasting state that a notice silenced speaks again once the voices are quiet, while its state holds', () => {
  const runs: (() => void)[] = [];
  const stage = createStage({ later: (run) => { runs.push(run); } });
  const tick = (): void => { runs.shift()?.(); };
  let preparing = true;
  let pill = true;
  let toast = false;
  let resumed = 0;
  stage.voice('pill', { open: () => pill, close: () => { pill = false; }, resume: () => { if (preparing) { resumed++; stage.saying('pill'); pill = true; } } });
  stage.voice('toast', { open: () => toast, close: () => { toast = false; } });
  stage.saying('toast');
  toast = true;
  assert.equal(pill, false);
  tick();
  assert.equal(resumed, 0, 'the toast still speaks');
  toast = false;
  tick();
  assert.equal(resumed, 1);
  assert.equal(pill, true);
  assert.equal(runs.length, 0, 'nothing waits once it spoke again');

  stage.saying('toast');
  toast = true;
  preparing = false;
  toast = false;
  tick();
  assert.equal(pill, false, 'a state that ended does not come back');
  assert.equal(runs.length, 0);

  stage.saying('toast');
  assert.equal(runs.length, 0, 'a voice that was not speaking does not wait');
});

test('a picture of the page closes the host\'s menus and hides every surface until it is taken', () => {
  const told: unknown[] = [];
  const { stage, shown } = rig({ report: (error) => told.push(error) });
  const hidden: boolean[] = [];
  const leave = stage.veil((on) => hidden.push(on));
  stage.veil(() => { throw new Error('reloaded'); });
  shown.add('host');
  shown.add('frame');
  stage.picturing(true);
  assert.equal(shown.has('host'), false, 'a menu of the page\'s would be read as the image\'s words');
  assert.equal(shown.has('frame'), true, 'the stage closes no act of Meng\'s for a picture: the surface that takes it does');
  stage.picturing(false);
  assert.deepEqual(hidden, [true, false]);
  assert.equal(told.length, 1, 'a veil that throws is told of once and hides the others all the same');
  leave();
  stage.picturing(true);
  assert.deepEqual(hidden, [true, false]);
});

test('a picture waits for a menu of the host to finish fading out, and no longer than GONE_MS', async () => {
  const runs: (() => void)[] = [];
  const stage = createStage({ later: (run) => { runs.push(run); } });
  let open = true;
  let fading = 3;
  stage.host('page', { seat: 'player-menu', open: () => open, close: () => { open = false; }, shown: () => open || fading > 0 });
  let taken = false;
  const gone = stage.picturing(true).then(() => { taken = true; });
  assert.equal(open, false);
  for (let step = 0; step < 3; step++) {
    runs.shift()!();
    await Promise.resolve();
    assert.equal(taken, false, 'the menu still shows as it fades');
    fading--;
  }
  runs.shift()!();
  await gone;
  assert.equal(taken, true);

  let stuck = false;
  const late = stage.picturing(true).then(() => { stuck = true; });
  stage.host('page', { seat: 'player-menu', open: () => false, close: () => {}, shown: () => true });
  let steps = 0;
  while (runs.length > 0 && steps < 1000) {
    runs.shift()!();
    steps++;
  }
  await late;
  assert.equal(stuck, true);
  assert.ok(steps <= GONE_MS / 20 + 2, `a menu that never goes stops the picture only GONE_MS: ${steps} steps`);
});

test('youtube.js takes the stage content.js made, which the manifest loads first, and with no content script on the page decides nothing', async () => {
  const global = globalThis as unknown as Record<string, unknown>;
  delete global.__mengStage;
  const alone = pageStage();
  assert.equal(alone.may('card'), true);
  assert.equal(alone.escape(), false);
  await alone.picturing(true);
  const made = stageOf();
  assert.equal(pageStage(), made);
  delete global.__mengStage;
  const { readFileSync } = await import('node:fs');
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')) as { content_scripts: Array<{ js: string[] }> };
  const at = (file: string): number => manifest.content_scripts.findIndex((entry) => entry.js.includes(file));
  assert.ok(at('content.js') >= 0 && at('content.js') < at('youtube.js'), 'content.js loads before youtube.js');
});

test('a surface that leaves takes its parts off the stage, and only its own', () => {
  const stage = createStage();
  let menu = true;
  const leaveHost = stage.host('youtube', { seat: 'player-menu', open: () => menu, close: () => { menu = false; } });
  assert.equal(stage.may('card'), false, 'a host menu is open');
  leaveHost();
  assert.equal(stage.may('card'), true, 'the menu of a player that left holds nothing back');
  const first = stage.join('videoPanel', { open: () => true, close: () => {} });
  stage.join('videoPanel', { open: () => true, close: () => {} });
  first();
  assert.deepEqual(stage.open(), ['videoPanel'], 'the part that took its place stays');
  let pill = true;
  const runs: (() => void)[] = [];
  const voiced = createStage({ later: (run) => { runs.push(run); } });
  const leavePill = voiced.voice('pill', { open: () => pill, close: () => { pill = false; }, resume: () => assert.fail('a voice that left speaks no more') });
  voiced.saying('toast');
  leavePill();
  runs.shift()?.();
});

test('every act that is not ink and every voice is joined by a surface, and every act a surface opens is one it declared', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('../src/content/', import.meta.url);
  const code = readdirSync(dir).filter((file) => file.endsWith('.ts') && file !== 'stage.ts').map((file) => readFileSync(new URL(file, dir), 'utf8')).join('\n');
  const named = (call: string): Set<string> => new Set([...code.matchAll(new RegExp(`stage\\.${call}\\('(\\w+)'`, 'g'))].map((match) => match[1]!));
  const joined = named('join');
  for (const name of LAYERS) assert.ok(joined.has(name), `no surface joins ${name}: declared in ACTS but never wired`);
  for (const name of VOICES) assert.ok(named('voice').has(name), `no surface speaks with ${name}`);
  for (const name of named('opening')) assert.ok(joined.has(name), `${name} opens but no surface joins it`);
  for (const name of named('may')) assert.ok(name in ACTS, `${name} is asked about but not declared`);
});

test('inside a video player the reading frame and the chim Lac wear the player\'s dark', async () => {
  const { readFileSync } = await import('node:fs');
  const real = (globalThis as { HTMLVideoElement?: unknown }).HTMLVideoElement;
  class Video { closest(): null { return null; } }
  (globalThis as { HTMLVideoElement?: unknown }).HTMLVideoElement = Video;
  try {
    assert.equal(inPlayer(new Video() as unknown as Element), true, 'a video of any site is a player');
    assert.equal(inPlayer({ closest: (query: string) => (query === '[data-meng-home]' ? {} : null) } as unknown as Element), true, 'inside the player a host marks');
    assert.equal(inPlayer({ closest: () => null } as unknown as Element), false, 'an image of the page');
  } finally {
    (globalThis as { HTMLVideoElement?: unknown }).HTMLVideoElement = real;
  }
  for (const [style, name] of [[PAGE_STYLE, 'page'], [VIDEO_STYLE, 'video']] as const) {
    for (const value of [style.background, style.foreground, style.border, style.shadow, style.backdrop]) assert.ok(wear(style).includes(value), `${name}: ${value}`);
  }
  for (const file of ['reading.ts', 'bird.ts']) {
    const code = readFileSync(new URL(`../src/content/${file}`, import.meta.url), 'utf8');
    assert.match(code, /\.video \{ \$\{wear\(VIDEO_STYLE\)\} \}/, `${file} has the player's dress`);
    assert.doesNotMatch(code, /PAGE_STYLE\.(background|foreground|border|muted|mutedHover|mutedForeground|faintForeground|hover|shadow)\b/, `${file} paints a colour the player cannot change`);
  }
});

test('every holder that can float into the top layer draws no box of its own there', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('../src/content/', import.meta.url);
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts') && name !== 'float.ts')) {
    const code = readFileSync(new URL(file, dir), 'utf8');
    if (!/\bmount\(/.test(code)) continue;
    const holders = code.match(/createElement\(('meng-root'|ROOT)\)/g)?.length ?? 0;
    const reset = code.match(/style\.cssText = 'all: initial;[^']*width: 0; height: 0;/g)?.length ?? 0;
    assert.ok(reset >= holders, `${file}: a holder that mount() may make a popover keeps the browser's popover box, a bordered square at the middle of the window`);
  }
});

test('Test 41: an act that opens over a reading frame keeps out of the images the frame holds, save the one its text was read in', () => {
  const stage = createStage();
  let open = true;
  const images = [{ left: 600, top: 100, right: 1000, bottom: 300 }, { left: 0, top: 400, right: 300, bottom: 600 }];
  stage.join('frame', { open: () => open, close: () => { open = false; }, held: () => images });
  stage.join('card', { open: () => false, close: () => {} });
  const word = { left: 100, top: 50, right: 160, bottom: 70 };
  assert.deepEqual(stage.kept('card', word), images, 'a word of the page beside both frames');
  assert.deepEqual(stage.kept('card', { left: 700, top: 150, right: 760, bottom: 170 }), [images[1]], 'a word read in the first image keeps out of the other one only');
  assert.deepEqual(stage.kept('frame', word), [], 'an act keeps out of no box of its own');
  open = false;
  assert.deepEqual(stage.kept('card', word), [], 'a closed frame holds nothing');
  const broken = createStage({ report: () => {} });
  broken.join('frame', { open: () => true, close: () => {}, held: () => { throw new Error('gone'); } });
  assert.deepEqual(broken.kept('card', word), [], 'a part that throws holds nothing');
  assert.deepEqual(pageStage().kept('card', word), [], 'where content.js does not run, nothing is held');
});

test('Test 41: the reading frames sit one step under the card, so a card opened over a frame covers it whichever came first', async () => {
  const { readFileSync } = await import('node:fs');
  const z = (file: string, holder: RegExp): number => Number(holder.exec(readFileSync(new URL(`../src/content/${file}`, import.meta.url), 'utf8'))?.[1]);
  const card = z('popup.ts', /\.card \{ position: fixed; z-index: (\d+);/);
  const frames = z('reading.ts', /dataset\.mengRoot = 'reading';[\s\S]*?z-index: (\d+);/);
  assert.ok(card > 0 && frames > 0 && frames < card, `frames ${frames}, card ${card}`);
});
