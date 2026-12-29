import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { cpus, tmpdir } from 'node:os';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import type { Entity } from '@meng/domain';
import { openSqliteStore } from '@meng/store-sqlite';
import { putEntities, testerOf, vaultEntities } from '../reads/seed.ts';
import type { CpuProfile, Session } from './cdp.ts';
import { Browser, callsOf, profileTime, until } from './cdp.ts';
import type { Frame } from './pages.ts';
import { article, framed, growing, lookupsOn, pdf, smallFrame, tangled, youtube } from './pages.ts';
import { BUDGETS, table } from './report.ts';

/** Usage: `bun tests/perf/run.ts [--ref <git ref>] [--label <name>] [--out <dir>] [--runs 3] [--port 18900] [--only <scenario,…>] [--headed]`.
 *  Measures what a reader of the extension feels, in a real Chrome with the extension loaded over CDP, against the lane server with the fake AI and the fake Google.
 *  It writes `<out>/<label>.json` (default `.perf/`) and prints a table. `bun tests/perf/compare.ts <before.json> <after.json>` compares two runs.
 *  `--ref`: build the extension of that commit or tag (for example `ext-v0.3.0`) in a temporary worktree; the server, the pages and the vault stay those of this tree.
 *  `--runs`: how many times each page load is measured; the median is kept.
 *  `--only`: some of `bundle,sync,load,frames,youtube,select,popup,hover,sweep,scroll,grow,panel,pdf,memory`.
 *  Chrome: `MENG_CHROME`, else Chrome for Testing at `/opt/pw-browsers/chromium`, else Google Chrome on a Mac. */
const ROOT = resolve(import.meta.dirname, '../..');
const PINNED = join(ROOT, '.claude/skills/verify-meng-web/ext');
const SCENARIOS = ['bundle', 'sync', 'load', 'frames', 'youtube', 'select', 'popup', 'hover', 'sweep', 'scroll', 'grow', 'panel', 'pdf', 'memory'] as const;
type Scenario = typeof SCENARIOS[number];
const { values } = parseArgs({
  options: {
    ref: { type: 'string' }, label: { type: 'string' }, out: { type: 'string', default: join(ROOT, '.perf') }, runs: { type: 'string', default: '3' },
    port: { type: 'string', default: '18900' }, only: { type: 'string' }, headed: { type: 'boolean', default: false },
  },
});
const port = Number(values.port);
const base = `http://localhost:${port}`;
const runs = Math.max(1, Number(values.runs));
const only = new Set<Scenario>((values.only?.split(',') ?? SCENARIOS) as Scenario[]);
const label = values.label ?? values.ref ?? 'worktree';
const work = join('/tmp/meng-perf', String(port));
const chrome = process.env.MENG_CHROME ?? ['/opt/pw-browsers/chromium', '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((path) => existsSync(path));
if (chrome === undefined) throw new Error('no Chrome found: set MENG_CHROME');

const metrics: Record<string, number> = {};
const notes: string[] = [];
const put = (name: string, value: number): void => {
  metrics[name] = Math.round(value * 10) / 10;
  console.log(`  ${name} = ${metrics[name]}`);
};
const median = (list: number[]): number => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted.length === 0 ? Number.NaN : sorted[Math.floor((sorted.length - 1) / 2)]!;
};
const quantile = (list: number[], q: number): number => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted.length === 0 ? Number.NaN : sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;
};
const sh = (command: string, args: string[], cwd = ROOT): string => {
  const done = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (done.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${done.stdout}${done.stderr}`);
  return done.stdout.trim();
};

// ---- Build the extension, the pages and the vault, start the server ----

rmSync(work, { recursive: true, force: true });
mkdirSync(join(work, 'web/perf'), { recursive: true });
const extDir = join(work, 'ext');
const source = values.ref === undefined ? ROOT : join(work, 'src');
const commit = values.ref === undefined ? `${sh('git', ['rev-parse', '--short', 'HEAD'])}${sh('git', ['status', '--porcelain']) === '' ? '' : '+dirty'}` : sh('git', ['rev-parse', '--short', `${values.ref}^{commit}`]);
console.log(`meng perf: ${label} (${commit}) on ${chrome}`);
if (values.ref !== undefined) {
  sh('git', ['worktree', 'add', '--detach', source, values.ref]);
  sh('bun', ['install', '--frozen-lockfile'], source);
}
sh('bun', ['apps/extension/build.ts', '--backend', base, '--dictionary', `http://localhost:${port + 1}`, '--key', join(PINNED, 'key.b64'), '--probe', '--out', extDir], source);
if (values.ref !== undefined) sh('git', ['worktree', 'remove', '--force', source]);

const ARTICLE = article(120);
const LONG = article(900, 0x10ef);
const pages = { 'article-0': ARTICLE, 'article-100': ARTICLE, 'article-500': ARTICLE, 'long-0': LONG, 'long-500': LONG, 'grow-500': ARTICLE, 'tangled-0': tangled(ARTICLE) } as const;
type PageName = keyof typeof pages;
const urlOf = (name: PageName): string => `${base}/perf/${name}.html`;
const onPage = (name: PageName): number => Number(name.split('-')[1]);
for (const [name, page] of Object.entries(pages) as [PageName, typeof ARTICLE][]) {
  if (name.startsWith('grow')) {
    const grown = growing(page, `/perf/${name}.js`, 200, 50);
    writeFileSync(join(work, `web/perf/${name}.html`), grown.html);
    writeFileSync(join(work, `web/perf/${name}.js`), grown.js);
  } else writeFileSync(join(work, `web/perf/${name}.html`), page.html);
}
const PDF_PAGES = 150;
const pdfFile = join(work, 'long.pdf');
writeFileSync(pdfFile, pdf(PDF_PAGES));
const pdfSecond = join(work, 'second.pdf');
writeFileSync(pdfSecond, pdf(PDF_PAGES, 0x5ec0));

// The lane server keeps its pages out of frames (`frame-ancestors 'none'`), and YouTube has to be www.youtube.com over https, so these pages have servers of their own.
// The frames page is the article with 500 lookups and 24 frames: small ones on its own origin, on another site (their own process), written in place, and two
// embedded posts. Chrome sends www.youtube.com to the local https server (`--host-resolver-rules`).
const sitePort = port + 2;
const site = `http://localhost:${sitePort}`;
const otherSite = `http://127.0.0.1:${sitePort}`;
const siteUrl = (name: 'frames-0' | 'frames-500'): string => `${site}/${name}.html`;
const EMBED = article(20, 0xe1bed);
const FRAMES: Frame[] = [
  ...Array.from({ length: 10 }, (_, n): Frame => ({ src: `${site}/small-${n}.html`, width: 300, height: 120 })),
  ...Array.from({ length: 8 }, (_, n): Frame => ({ src: `${otherSite}/small-${10 + n}.html`, width: 300, height: 250 })),
  ...Array.from({ length: 4 }, (_, n): Frame => ({ srcdoc: smallFrame(20 + n), width: 300, height: 100 })),
  { src: `${site}/embed.html`, width: 680, height: 600 },
  { src: `${site}/embed.html?second`, width: 680, height: 600 },
];
const framesPage = framed(ARTICLE, FRAMES);
const sitePages = new Map<string, string>([['/frames-0.html', framesPage], ['/frames-500.html', framesPage], ['/embed.html', EMBED.html]]);
for (let n = 0; n < 24; n++) sitePages.set(`/small-${n}.html`, smallFrame(n));
const siteServer = createServer((request, response) => {
  const page = sitePages.get(new URL(request.url ?? '/', site).pathname);
  response.writeHead(page === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }).end(page ?? 'not found');
}).listen(sitePort);

const VIDEO_ID = 'mengPerf001';
const VIDEO_SECONDS = 90;
const watchUrl = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
const video = youtube(VIDEO_ID, VIDEO_SECONDS, 150);
const videoFile = join(tmpdir(), `meng-perf-video-${VIDEO_SECONDS}.webm`);
if (!existsSync(videoFile)) {
  sh('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=640x360:rate=24:duration=${VIDEO_SECONDS}`, '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '300k', '-an', `${videoFile}.part.webm`]);
  renameSync(`${videoFile}.part.webm`, videoFile);
}
sh('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=www.youtube.com', '-keyout', join(work, 'yt-key.pem'), '-out', join(work, 'yt-cert.pem')]);
const youtubePort = port + 3;
const videoBytes = readFileSync(videoFile);
const youtubeServer = createHttpsServer({ cert: readFileSync(join(work, 'yt-cert.pem')), key: readFileSync(join(work, 'yt-key.pem')) }, (request, response) => {
  const url = new URL(request.url ?? '/', 'https://www.youtube.com');
  const send = (type: string, body: string | Buffer): void => { response.writeHead(200, { 'content-type': type }).end(body); };
  if (url.pathname === '/watch') send('text/html; charset=utf-8', video.html);
  else if (url.pathname === '/player.js') send('text/javascript', video.js);
  else if (url.pathname === '/video.webm') send('video/webm', videoBytes);
  // Like YouTube, a track's own address with no `pot` answers with an empty body.
  else if (url.pathname === '/api/timedtext') send('application/json', url.searchParams.has('pot') ? video.captions(url.searchParams.get('tlang') === 'vi' ? 'vi' : 'en') : '');
  else response.writeHead(404).end();
}).listen(youtubePort, '127.0.0.1');

mkdirSync(join(work, 'data'));
const store = openSqliteStore(join(work, 'data/meng.sqlite'));
const VAULT = { lookups: 2000, lemmas: 300, big: 0 };
let seeded = 0;
try {
  const user = testerOf(store);
  const background = vaultEntities(VAULT);
  let rev = background.length + 10;
  const entities: Entity[] = [...background];
  for (const [i, name] of (Object.keys(pages) as PageName[]).entries()) {
    const count = onPage(name);
    if (count === 0) continue;
    const page = lookupsOn(pages[name], urlOf(name), count, rev, 0x5eed + i);
    rev += page.length;
    entities.push(...page);
  }
  for (const [at, [url, source, count]] of ([[siteUrl('frames-500'), ARTICLE, 500], [watchUrl, video.source, 40]] as const).entries()) {
    const page = lookupsOn(source, url, count, rev, 0xf4a3 + at);
    rev += page.length;
    entities.push(...page);
  }
  putEntities(store, user, entities);
  seeded = entities.filter((entity) => entity.type === 'lookup').length;
} finally {
  store.close();
}
console.log(`meng perf: seeded ${seeded} lookups`);

const extensionId = readFileSync(join(PINNED, 'id.txt'), 'utf8').trim();
const server = spawn('bun', ['tests/server/serve.ts', '--port', String(port), '--dir', join(work, 'data'), '--web', join(work, 'web'), '--dictionary-port', String(port + 1)], {
  cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, MENG_EXTENSION_IDS: extensionId },
});
await until(() => fetch(`${base}/healthz`).then((answer) => answer.ok, () => false), 30_000, 'the lane server', 100);

const browser = await Browser.launch(chrome, values.headed, [
  `--host-resolver-rules=MAP www.youtube.com 127.0.0.1:${youtubePort}`, '--ignore-certificate-errors', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required',
]);
const finish = async (): Promise<void> => {
  await browser.close();
  server.kill('SIGTERM');
  siteServer.close();
  youtubeServer.close();
};
process.on('SIGINT', () => void finish().then(() => process.exit(130)));

// ---- Helpers on a tab ----

/** The service worker's `chrome`, for code run there. */
interface Extension { chrome: { storage: { local: { get(key: string): Promise<Record<string, Record<string, unknown> | undefined>>; set(items: Record<string, unknown>): Promise<void> } } } }

/** Installed in the main world of every page before its scripts run. It timestamps the hooks the extension sets on its hosts, input events and long tasks. */
const PROBE = `(() => {
  const perf = window.__mengPerf = { long: [], events: [], up: [], keys: [], moves: [], frames: 0, change: [] };
  try { new PerformanceObserver((list) => { for (const e of list.getEntries()) perf.long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true }); } catch {}
  const watch = ['data-meng-underlined', 'data-meng-bubble', 'data-meng-popup', 'data-meng-state', 'data-meng-ready', 'data-meng-pages'];
  const seen = (el, name) => perf.events.push([performance.now(), el.getAttribute('data-meng-root') || el.getAttribute('data-meng-pdf-page') || el.localName, name, el.getAttribute(name)]);
  new MutationObserver((records) => { for (const r of records) { if (r.type === 'attributes') seen(r.target, r.attributeName); else for (const n of r.addedNodes) if (n.nodeType === 1 && n.localName === 'meng-root') for (const a of watch) if (n.hasAttribute(a)) seen(n, a); } })
    .observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: watch });
  addEventListener('mouseup', () => perf.up.push(performance.now()), true);
  addEventListener('keydown', (e) => perf.keys.push([performance.now(), e.code]), true);
  addEventListener('mousemove', () => perf.moves.push(performance.now()), true);
  document.addEventListener('change', () => perf.change.push(performance.now()), true);
  const tick = () => { perf.frames++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
})();`;
interface Probe { long: [number, number][]; events: [number, string, string, string | null][]; up: number[]; keys: [number, string][]; moves: number[]; frames: number; change: number[] }
const probeOf = (tab: Session): Promise<Probe> => tab.run(() => (window as unknown as { __mengPerf: Probe }).__mengPerf);
/** The first time, at or after `from`, that `root` got `name` (with `value`, when given). */
const eventAt = (probe: Probe, root: string, name: string, from: number, value?: (value: string | null) => boolean): number | null =>
  probe.events.find(([at, r, n, v]) => at >= from && r === root && n === name && (value === undefined || value(v)))?.[0] ?? null;
const waitEvent = async (tab: Session, root: string, name: string, from: number, ms: number, value?: (value: string | null) => boolean): Promise<number> => {
  let found: number | null = null;
  await until(async () => (found = eventAt(await probeOf(tab), root, name, from, value)) !== null, ms, `${root} ${name}`).catch(async (error: unknown) => {
    if (process.env.MENG_PERF_DEBUG) console.log(JSON.stringify((await probeOf(tab)).events.slice(-12)));
    throw error;
  });
  return found!;
};
const now = (tab: Session): Promise<number> => tab.run(() => performance.now());

const ourScript = (url: string): boolean => url.startsWith(`chrome-extension://${extensionId}/`);
async function openTab(url: string, context?: string): Promise<Session> {
  const { targetId } = await browser.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', ...(context === undefined ? {} : { browserContextId: context }) });
  const tab = await browser.attach(targetId);
  await Promise.all(['Page.enable', 'Runtime.enable', 'Performance.enable', 'Profiler.enable'].map((method) => tab.send(method)));
  await tab.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });
  await tab.send('Profiler.setSamplingInterval', { interval: 100 });
  if (url !== 'about:blank') await navigate(tab, url);
  return tab;
}
async function navigate(tab: Session, url: string): Promise<void> {
  const loaded = new Promise<void>((done) => {
    const off = browser.on('Page.loadEventFired', (_params, session) => {
      if (session !== tab.id) return;
      off();
      done();
    });
  });
  await tab.send('Page.navigate', { url });
  await Promise.race([loaded, sleep(20_000)]);
}
const closeTab = async (tab: Session): Promise<void> => {
  const { targetInfo } = await tab.send<{ targetInfo: { targetId: string } }>('Target.getTargetInfo');
  await browser.send('Target.closeTarget', { targetId: targetInfo.targetId });
};
/** `MENG_PERF_PROFILES=<dir>` keeps each CPU profile as `<dir>/<name>.cpuprofile`, which Chrome DevTools opens in its Performance panel. */
const profiled = async <T>(tab: Session, body: () => Promise<T>, name?: string): Promise<{ value: T; meng: { ms: number; blockMs: number }; profile: CpuProfile }> => {
  await tab.send('Profiler.start');
  const value = await body();
  const { profile } = await tab.send<{ profile: CpuProfile }>('Profiler.stop');
  const keep = process.env.MENG_PERF_PROFILES;
  if (keep !== undefined && name !== undefined) {
    mkdirSync(keep, { recursive: true });
    writeFileSync(join(keep, `${label.replace(/[^\w.-]+/g, '_')}-${name}.cpuprofile`), JSON.stringify(profile));
  }
  return { value, meng: profileTime(profile, ourScript), profile };
};
/** `profiled`, plus the service worker's time and the time in the tab's frames from other sites, which run in a process of their own. All those frames come from
 *  one site, so the first one's profile holds them all: a second profiler on the same process would count it twice. */
const profiledAll = async <T>(tab: Session, worker: Session, body: () => Promise<T>, name?: string): Promise<{ value: T; meng: { ms: number; blockMs: number }; sw: { ms: number; blockMs: number }; others: { ms: number; blockMs: number } }> => {
  const children: Session[] = [];
  const off = browser.on('Target.attachedToTarget', (params, session) => {
    if (session !== tab.id) return;
    const child = browser.session(String(params.sessionId));
    const first = children.length === 0 && (params.targetInfo as { type: string }).type === 'iframe';
    if (first) children.push(child);
    void (async () => {
      if (first) {
        await child.send('Profiler.enable');
        await child.send('Profiler.setSamplingInterval', { interval: 100 });
        await child.send('Profiler.start');
      }
      await child.send('Runtime.runIfWaitingForDebugger');
    })().catch(() => {});
  });
  await tab.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  await worker.send('Profiler.start');
  const { value, meng } = await profiled(tab, body, name);
  const { profile } = await worker.send<{ profile: CpuProfile }>('Profiler.stop');
  off();
  let others = { ms: 0, blockMs: 0 };
  const child = children[0];
  if (child !== undefined) others = await child.send<{ profile: CpuProfile }>('Profiler.stop').then((stopped) => profileTime(stopped.profile, ourScript), () => others);
  await tab.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true });
  return { value, meng, sw: profileTime(profile, ourScript), others };
};
const mouse = (tab: Session, type: string, x: number, y: number, extra: Record<string, unknown> = {}): Promise<unknown> =>
  tab.send('Input.dispatchMouseEvent', { type, x, y, ...extra });
async function clickAt(tab: Session, x: number, y: number, count = 1): Promise<void> {
  await mouse(tab, 'mouseMoved', x, y);
  for (let c = 1; c <= count; c++) {
    await mouse(tab, 'mousePressed', x, y, { button: 'left', buttons: 1, clickCount: c });
    await mouse(tab, 'mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: c });
  }
}
async function altM(tab: Session): Promise<void> {
  await tab.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 1, key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18 });
  await tab.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 1, key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
  await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 1, key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
  await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 0, key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18 });
}
const rectOf = (tab: Session, selector: string): Promise<{ x: number; y: number } | null> => tab.run((css: string) => {
  const element = document.querySelector(css);
  if (element === null) return null;
  element.scrollIntoView({ block: 'center' });
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}, selector);
/** The middle of the `n`-th word of at least six letters in the paragraph `p`, outside links, scrolled into view. */
const wordAt = (tab: Session, p: number, n: number): Promise<{ x: number; y: number; word: string } | null> => tab.run((paragraph: number, nth: number) => {
  const element = document.querySelectorAll('article p')[paragraph];
  if (element === undefined) return null;
  element.scrollIntoView({ block: 'center' });
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
    if (node.parentElement?.closest('a') !== null) continue;
    for (const match of node.data.matchAll(/[a-z]{6,}/g)) {
      if (seen++ < nth) continue;
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, word: match[0] };
    }
  }
  return null;
}, p, n);
const metricsOf = async (tab: Session): Promise<Record<string, number>> =>
  Object.fromEntries((await tab.send<{ metrics: { name: string; value: number }[] }>('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
const heapMb = async (tab: Session): Promise<number> => {
  await tab.send('HeapProfiler.collectGarbage');
  return (await tab.send<{ usedSize: number }>('Runtime.getHeapUsage')).usedSize / 1024 / 1024;
};
const longOf = (probe: Probe, from = 0): { count: number; max: number; over100: number } => {
  const after = probe.long.filter(([at]) => at >= from);
  return { count: after.length, max: Math.max(0, ...after.map(([, duration]) => duration)), over100: after.filter(([, duration]) => duration > 100).length };
};
const clearSelection = async (tab: Session): Promise<void> => {
  await clickAt(tab, 1200, 20);
  await sleep(50);
};

// ---- Scenarios ----

const errors: string[] = [];
const scenario = async (name: Scenario, body: () => Promise<void>): Promise<void> => {
  if (!only.has(name)) return;
  console.log(`- ${name}`);
  try {
    await body();
  } catch (error) {
    const message = `${name}: ${error instanceof Error ? error.message : String(error)}`;
    errors.push(message);
    console.log(`  failed: ${message}`);
  }
};

try {
  const { id } = await browser.send<{ id: string }>('Extensions.loadUnpacked', { path: extDir });
  if (id !== extensionId) throw new Error(`the extension loaded as ${id}, not ${extensionId}`);
  const extUrl = (page: string): string => `chrome-extension://${extensionId}/${page}`;
  const worker = await browser.attach((await browser.waitTarget((target) => target.type === 'service_worker' && target.url.includes(extensionId))).targetId);
  await worker.send('Runtime.enable');
  await worker.send('Profiler.enable');
  await worker.send('Profiler.setSamplingInterval', { interval: 100 });
  const control = (await browser.send<{ browserContextId: string }>('Target.createBrowserContext')).browserContextId;

  await scenario('bundle', async () => {
    const files = readdirSync(extDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && /\.(js|mjs|css)$/.test(entry.name));
    const size = (match: (path: string) => boolean): [number, number] => {
      let raw = 0;
      let gz = 0;
      for (const entry of files) {
        const path = relative(extDir, join(entry.parentPath, entry.name));
        if (!match(path)) continue;
        const bytes = readFileSync(join(entry.parentPath, entry.name));
        raw += bytes.length;
        gz += gzipSync(bytes, { level: 9 }).length;
      }
      return [raw, gz];
    };
    const worker = /pdf\.worker/;
    for (const [name, match] of [
      ['content', (path: string) => path === 'content.js'], ['background', (path: string) => path === 'background.js'],
      ['youtube', (path: string) => path === 'youtube.js' || path === 'youtube-page.js'], ['layers', (path: string) => path === 'layers.js'],
      ['pages', (path: string) => !['content.js', 'background.js', 'youtube.js', 'youtube-page.js', 'layers.js'].includes(path) && !worker.test(path)], ['pdf_worker', (path: string) => worker.test(path)],
    ] as const) {
      const [raw, gz] = size(match);
      put(`bundle.${name}.raw_bytes`, raw);
      put(`bundle.${name}.gzip_bytes`, gz);
    }
    put('bundle.total.raw_bytes', readdirSync(extDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).reduce((sum, entry) => sum + statSync(join(entry.parentPath, entry.name)).size, 0));
  });

  // Signing in runs the first pull, so it is also the cost of syncing a vault of this size onto a new device. Every later scenario needs it.
  {
    const requests = new Map<string, string>();
    let bytes = 0;
    let count = 0;
    await worker.send('Network.enable');
    const offSent = browser.on('Network.requestWillBeSent', (params, session) => {
      if (session === worker.id) requests.set(String(params.requestId), String((params.request as { url: string }).url));
    });
    const offDone = browser.on('Network.loadingFinished', (params, session) => {
      if (session !== worker.id || !(requests.get(String(params.requestId)) ?? '').startsWith(base)) return;
      bytes += Number(params.encodedDataLength);
      count++;
    });
    const options = await openTab(extUrl('options.html'));
    await until(() => options.run(() => document.querySelector('[data-meng-session="none"] [data-meng-sign-in]') !== null), 20_000, 'the sign-in button');
    const button = await rectOf(options, '[data-meng-sign-in]');
    const started = Date.now();
    await clickAt(options, button!.x, button!.y);
    await until(() => options.run(() => document.querySelector('[data-meng-session="active"][data-meng-replica="complete"]') !== null), 120_000, 'sign-in and the first pull', 10);
    const synced = Date.now() - started;
    offSent();
    offDone();
    await worker.send('Network.disable');
    if (only.has('sync')) {
      console.log('- sync');
      put('sync.first_pull_ms', synced);
      put('sync.first_pull.bytes', bytes);
      put('sync.first_pull.requests_count', count);
      put('sync.vault_lookups_count', seeded);
      const probe = await openTab(extUrl(`probe.html?url=${encodeURIComponent(urlOf('article-500'))}&n=100`));
      await until(() => probe.run(() => document.querySelector('[data-meng-probe-done]') !== null), 60_000, 'the page_marks probe');
      const read = await probe.run(() => ({ ...(document.querySelector<HTMLElement>('[data-meng-probe]')!.dataset) }));
      put('sync.page_marks_500.first_ms', Number(read.mengProbeFirst));
      put('sync.page_marks_500.p50_ms', Number(read.mengProbeP50));
      put('sync.page_marks_500.p99_ms', Number(read.mengProbeP99));
      await closeTab(probe);
    }
    await closeTab(options);
  }

  await scenario('load', async () => {
    for (const name of ['article-0', 'article-100', 'article-500', 'long-0', 'long-500'] as const) {
      const samples: Record<string, number[]> = {};
      const add = (key: string, value: number): void => { (samples[key] ??= []).push(value); };
      for (let run = 0; run < runs; run++) {
        const tab = await openTab('about:blank');
        const { value: probe, meng } = await profiled(tab, async () => {
          await navigate(tab, urlOf(name));
          if (onPage(name) > 0) await waitEvent(tab, 'popup', 'data-meng-underlined', 0, 20_000, (value) => Number(value) > 0);
          await sleep(1500);
          return probeOf(tab);
        }, `load-${name}-${run}`);
        const drawn = eventAt(probe, 'popup', 'data-meng-underlined', 0, (value) => Number(value) > 0);
        const timing = await tab.run(() => performance.getEntriesByType('navigation')[0]!.toJSON() as { loadEventEnd: number; domContentLoadedEventEnd: number });
        if (drawn !== null) {
          add('underline_ms', drawn);
          add('underline_after_load_ms', drawn - timing.loadEventEnd);
          add('underlined_count', Number(probe.events.filter(([, root, attr]) => root === 'popup' && attr === 'data-meng-underlined').at(-1)?.[3]));
        }
        add('meng_cpu_ms', meng.ms);
        add('meng_block_ms', meng.blockMs);
        const long = longOf(probe);
        add('long_tasks_count', long.count);
        add('long_task_max_ms', long.max);
        await closeTab(tab);
        const plain = await openTab(urlOf(name), control);
        await sleep(1500);
        add('without_meng.long_task_max_ms', longOf(await probeOf(plain)).max);
        await closeTab(plain);
      }
      for (const [key, list] of Object.entries(samples)) put(`load.${name}.${key}`, median(list));
    }
  });

  // The cost of frames: every frame of a tab runs content.js, and each one asks the background for its tab's marks (`frame_start`).
  await scenario('frames', async () => {
    for (const name of ['frames-0', 'frames-500'] as const) {
      const samples: Record<string, number[]> = {};
      const add = (key: string, value: number): void => { (samples[key] ??= []).push(value); };
      for (let run = 0; run < runs; run++) {
        const tab = await openTab('about:blank');
        const { value: probe, meng, sw, others } = await profiledAll(tab, worker, async () => {
          await navigate(tab, siteUrl(name));
          if (name === 'frames-500') await waitEvent(tab, 'popup', 'data-meng-underlined', 0, 20_000, (value) => Number(value) > 0);
          await sleep(2000);
          return probeOf(tab);
        }, `${name}-${run}`);
        const drawn = eventAt(probe, 'popup', 'data-meng-underlined', 0, (value) => Number(value) > 0);
        const timing = await tab.run(() => performance.getEntriesByType('navigation')[0]!.toJSON() as { loadEventEnd: number });
        if (drawn !== null) {
          add('underline_ms', drawn);
          add('underline_after_load_ms', drawn - timing.loadEventEnd);
        }
        add('meng_cpu_ms', meng.ms);
        add('meng_block_ms', meng.blockMs);
        add('other_site_frames.meng_cpu_ms', others.ms);
        add('service_worker.meng_cpu_ms', sw.ms);
        add('service_worker.meng_block_ms', sw.blockMs);
        add('long_task_max_ms', longOf(probe).max);
        if (name === 'frames-500') {
          // The embedded posts draw the lookups of the page that stand in their own text, once the page is idle.
          add('embeds_underlined_count', await tab.run(() => [...document.querySelectorAll('iframe')].filter((one) => one.src.includes('/embed.html')).reduce((sum, one) => {
            const events = (one.contentWindow as unknown as { __mengPerf?: { events: [number, string, string, string | null][] } }).__mengPerf?.events ?? [];
            return sum + Number(events.filter(([, root, attr]) => root === 'popup' && attr === 'data-meng-underlined').at(-1)?.[3] ?? 0);
          }, 0)));
        }
        if (name === 'frames-500' && run === runs - 1) {
          // The first selection in an embedded post: the frame has been idle, so it builds its surface now.
          const word = await tab.run(() => {
            const frame = [...document.querySelectorAll('iframe')].find((one) => one.src.includes('/embed.html'))!;
            const inner = frame.contentDocument!;
            const paragraph = inner.querySelectorAll('article p')[3]!;
            paragraph.scrollIntoView({ block: 'center' });
            const walker = inner.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
              if (node.parentElement?.closest('a') !== null) continue;
              const match = /[a-z]{6,}/.exec(node.data);
              if (match === null) continue;
              const range = inner.createRange();
              range.setStart(node, match.index);
              range.setEnd(node, match.index + match[0].length);
              const rect = range.getBoundingClientRect();
              const box = frame.getBoundingClientRect();
              return { x: box.left + rect.left + rect.width / 2, y: box.top + rect.top + rect.height / 2 };
            }
            return null;
          });
          if (word === null) throw new Error('no word in the embedded post');
          await sleep(300);
          await clickAt(tab, word.x, word.y, 2);
          const at = (): Promise<{ up: number | null; shown: number | null }> => tab.run(() => {
            const frame = [...document.querySelectorAll('iframe')].find((one) => one.src.includes('/embed.html'))!;
            const inner = (frame.contentWindow as unknown as { __mengPerf: { up: number[]; events: [number, string, string, string | null][] } }).__mengPerf;
            const origin = (frame.contentWindow as Window & typeof globalThis).performance.timeOrigin;
            const up = inner.up.at(-1);
            const shown = inner.events.find(([, root, name, value]) => root === 'bubble' && name === 'data-meng-bubble' && value === 'shown');
            return { up: up === undefined ? null : origin + up, shown: shown === undefined ? null : origin + shown[0] };
          });
          await until(async () => (await at()).shown !== null, 5000, 'the M dot in the embedded post').catch(async (error: unknown) => {
            if (process.env.MENG_PERF_DEBUG) console.log(JSON.stringify(await tab.run(() => {
              const frame = [...document.querySelectorAll('iframe')].find((one) => one.src.includes('/embed.html'))!;
              const inner = (frame.contentWindow as unknown as { __mengPerf?: { up: number[]; events: unknown[] } }).__mengPerf;
              return { selected: frame.contentDocument!.getSelection()?.toString(), up: inner?.up, events: inner?.events.slice(-8), top: (window as unknown as { __mengPerf: { events: unknown[] } }).__mengPerf.events.slice(-5) };
            })));
            throw error;
          });
          const { up, shown } = await at();
          put('frames.frames-500.first_select_in_frame.dot_ms', shown! - up!);
        }
        await closeTab(tab);
        const plain = await openTab(siteUrl(name), control);
        await sleep(2000);
        add('without_meng.long_task_max_ms', longOf(await probeOf(plain)).max);
        await closeTab(plain);
      }
      for (const [key, list] of Object.entries(samples)) put(`frames.${name}.${key}`, median(list));
    }
    notes.push('frames: the 120-paragraph article with 24 frames (10 small on its origin, 8 small on another site, 4 written in place, 2 embedded posts of 20 paragraphs).');
  });

  await scenario('youtube', async () => {
    const hasVideo = existsSync(join(extDir, 'youtube.js'));
    // The page starts with its captions on, as for a viewer who left CC on. Meng's subtitles follow CC since 0.4.0 (`meng`); a build from before showed them
    // only once turned on (`on`), so the run sets both in the stored prefs, and puts the prefs back at the end.
    const prefs = await worker.run(async () => (await (globalThis as unknown as Extension).chrome.storage.local.get('extensionPrefs')).extensionPrefs ?? {});
    const setPrefs = (stored: Record<string, unknown>): Promise<void> =>
      worker.run(async (value: Record<string, unknown>) => { await (globalThis as unknown as Extension).chrome.storage.local.set({ extensionPrefs: value }); }, stored);
    await setPrefs({ ...prefs, video: { on: true, meng: true, vietnamese: 'paused', view: 'sentence' } });
    const samples: Record<string, number[]> = {};
    const add = (key: string, value: number): void => { (samples[key] ??= []).push(value); };
    const subtitled = (tab: Session): Promise<boolean> => tab.run(() => {
      const box = document.querySelector('.meng-yt-box');
      return box instanceof HTMLElement && !box.hidden && (box.textContent ?? '').trim() !== '';
    });
    for (let run = 0; run < runs; run++) {
      const tab = await openTab('about:blank');
      await tab.send('Page.bringToFront');
      let shownAt: number | null = null;
      const { value: probe, meng, sw } = await profiledAll(tab, worker, async () => {
        await navigate(tab, watchUrl);
        await tab.run(() => { void document.querySelector('video')!.play(); });
        if (hasVideo) {
          await until(() => subtitled(tab), 20_000, 'Meng subtitles', 10);
          shownAt = await now(tab);
        }
        await waitEvent(tab, 'popup', 'data-meng-underlined', 0, 20_000, (value) => Number(value) > 0);
        await sleep(1500);
        return probeOf(tab);
      }, `youtube-load-${run}`);
      const drawn = eventAt(probe, 'popup', 'data-meng-underlined', 0, (value) => Number(value) > 0);
      if (drawn !== null) add('load.underline_ms', drawn);
      if (shownAt !== null) add('load.subtitles_shown_ms', shownAt);
      add('load.meng_cpu_ms', meng.ms);
      add('load.meng_block_ms', meng.blockMs);
      add('load.service_worker.meng_cpu_ms', sw.ms);
      add('load.long_task_max_ms', longOf(probe).max);
      // Watching: the subtitle follows the video frame by frame.
      const from = await now(tab);
      const framesBefore = probe.frames;
      const started = Date.now();
      const watched = await profiled(tab, () => sleep(8000), `youtube-play-${run}`);
      const after = await probeOf(tab);
      const seconds = (Date.now() - started) / 1000;
      add('play.meng_cpu_ms_per_s', watched.meng.ms / seconds);
      add('play.meng_block_ms', watched.meng.blockMs);
      add('play.long_task_max_ms', longOf(after, from).max);
      add('play.fps', (after.frames - framesBefore) / seconds);
      add('play.redraws_count', after.events.filter(([at, root, attr]) => at >= from && root === 'popup' && attr === 'data-meng-underlined').length);
      await closeTab(tab);
    }
    for (const [key, list] of Object.entries(samples)) put(`youtube.${key}`, median(list));
    if (!hasVideo) notes.push('youtube: this build has no youtube.js, so no subtitles: only the page load and watching are measured.');
    notes.push(`youtube: a local copy of a watch page (player, 150 comments, ${VIDEO_SECONDS} s video, 40 lookups) with Meng subtitles on; play.* is 8 s of playback.`);
    await setPrefs(prefs);
  });

  // One tab on the page with 500 lookups serves the hover, the sweep, the selection and the side panel.
  let page: Session | null = null;
  const pageTab = async (): Promise<Session> => {
    if (page !== null) return page;
    page = await openTab(urlOf('article-500'));
    await waitEvent(page, 'popup', 'data-meng-underlined', 0, 20_000, (value) => Number(value) > 0);
    await page.send('Page.bringToFront');
    return page;
  };

  await scenario('hover', async () => {
    const tab = await pageTab();
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      // The underlined places are the ranges of the highlight `meng-mark`, which the main world can read too.
      const spot = await tab.run((nth: number) => {
        const ranges = [...(CSS.highlights.get('meng-mark') as Highlight | undefined ?? [])] as Range[];
        const range = ranges[Math.floor((nth * ranges.length) / 6) + 3];
        if (range === undefined) return null;
        range.startContainer.parentElement?.scrollIntoView({ block: 'center' });
        const rect = range.getClientRects()[0];
        return rect === undefined ? null : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }, i);
      if (spot === null) throw new Error('no underlined place to hover');
      await sleep(100);
      await mouse(tab, 'mouseMoved', spot.x, spot.y);
      const moved = (await probeOf(tab)).moves.at(-1)!;
      const opened = await waitEvent(tab, 'popup', 'data-meng-popup', moved, 5000, (value) => value === 'open');
      waits.push(opened - moved);
      await mouse(tab, 'mouseMoved', 5, 5);
      await waitEvent(tab, 'popup', 'data-meng-popup', opened, 5000, (value) => value === 'closed');
    }
    put('hover.card_open_ms', median(waits));
    put('hover.card_open_max_ms', Math.max(...waits));
    notes.push('hover.card_open_ms includes the 200 ms the card waits on purpose (HOVER_OPEN_MS).');
  });

  await scenario('sweep', async () => {
    const tab = await pageTab();
    await tab.run(() => document.querySelectorAll('article p')[40]!.scrollIntoView({ block: 'start' }));
    await sleep(200);
    const from = await now(tab);
    const moves = 300;
    const { meng } = await profiled(tab, async () => {
      for (let i = 0; i < moves; i++) {
        const x = 40 + ((i * 37) % 640);
        const y = 60 + ((i * 53) % 760);
        await mouse(tab, 'mouseMoved', x, y);
        await sleep(8);
      }
      await sleep(300);
    });
    const probe = await probeOf(tab);
    put('sweep.meng_cpu_per_move_ms', meng.ms / moves);
    put('sweep.meng_block_ms', meng.blockMs);
    put('sweep.long_task_max_ms', longOf(probe, from).max);
  });

  const selecting = async (tab: Session, prefix: string): Promise<void> => {
    const waits: number[] = [];
    const { meng, profile } = await profiled(tab, async () => {
      for (let i = 0; i < 10; i++) {
        await clearSelection(tab);
        const word = await wordAt(tab, 10 + i * 9, 2);
        if (word === null) throw new Error('no word to select');
        await sleep(100);
        await clickAt(tab, word.x, word.y, 2);
        const up = (await probeOf(tab)).up.at(-1)!;
        const shown = await waitEvent(tab, 'bubble', 'data-meng-bubble', up, 5000, (value) => value === 'shown');
        waits.push(shown - up);
      }
    });
    await clearSelection(tab);
    put(`${prefix}.dot_ms`, median(waits));
    put(`${prefix}.dot_max_ms`, Math.max(...waits));
    put(`${prefix}.meng_cpu_per_selection_ms`, meng.ms / 10);
    put(`${prefix}.meng_block_ms`, meng.blockMs);
    const captures = callsOf(profile, ourScript, 'captureSelection');
    if (captures.length > 0) put(`${prefix}.capture_ms`, median(captures));
  };
  await scenario('select', async () => {
    await selecting(await pageTab(), 'select');
    const tab = await openTab(urlOf('tangled-0'));
    await tab.send('Page.bringToFront');
    await sleep(1000);
    // The first selection on a page also reads the whole page once.
    await clickAt(tab, 300, 300, 2);
    await sleep(300);
    await selecting(tab, 'select.tangled');
    await closeTab(tab);
    await (await pageTab()).send('Page.bringToFront');
  });

  await scenario('scroll', async () => {
    const tab = await openTab(urlOf('long-500'));
    await waitEvent(tab, 'popup', 'data-meng-underlined', 0, 20_000, (value) => Number(value) > 0);
    await tab.send('Page.bringToFront');
    await sleep(500);
    const from = await now(tab);
    const framesBefore = (await probeOf(tab)).frames;
    const started = Date.now();
    const { meng } = await profiled(tab, async () => {
      for (let i = 0; i < 60; i++) {
        await mouse(tab, 'mouseWheel', 400, 400, { deltaX: 0, deltaY: 400 });
        await sleep(50);
      }
      await sleep(300);
    });
    const probe = await probeOf(tab);
    put('scroll.long-500.fps', (probe.frames - framesBefore) / ((Date.now() - started) / 1000));
    put('scroll.long-500.meng_cpu_ms', meng.ms);
    put('scroll.long-500.long_task_max_ms', longOf(probe, from).max);
    await closeTab(tab);
  });

  await scenario('grow', async () => {
    const tab = await openTab('about:blank');
    const { value: probe, meng } = await profiled(tab, async () => {
      await navigate(tab, urlOf('grow-500'));
      await sleep(12_000);
      return probeOf(tab);
    }, 'grow');
    const draws = probe.events.filter(([, root, attr]) => root === 'popup' && attr === 'data-meng-underlined').length;
    put('grow.meng_cpu_ms', meng.ms);
    put('grow.meng_block_ms', meng.blockMs);
    put('grow.long_task_max_ms', longOf(probe).max);
    put('grow.long_tasks_over_100_count', longOf(probe).over100);
    put('grow.redraws_count', draws);
    notes.push('grow: a page with 500 lookups that adds a paragraph every 200 ms for 10 s, measured over 12 s.');
    await closeTab(tab);
  });

  await scenario('popup', async () => {
    const tab = await openTab(urlOf('article-100'));
    await waitEvent(tab, 'popup', 'data-meng-underlined', 0, 20_000, (value) => Number(value) > 0);
    await tab.send('Page.bringToFront');
    const open: number[] = [];
    const settled: number[] = [];
    for (let i = 0; i < 5; i++) {
      await clearSelection(tab);
      const word = await wordAt(tab, 20 + i * 15, 1);
      if (word === null) throw new Error('no word to select');
      await clickAt(tab, word.x, word.y, 2);
      const up = (await probeOf(tab)).up.at(-1)!;
      await waitEvent(tab, 'bubble', 'data-meng-bubble', up, 5000, (value) => value === 'shown');
      await altM(tab);
      const key = (await probeOf(tab)).keys.filter(([, code]) => code === 'KeyM').at(-1)![0];
      const opened = await waitEvent(tab, 'popup', 'data-meng-popup', key, 5000, (value) => value === 'open');
      const done = await waitEvent(tab, 'popup', 'data-meng-state', key, 20_000, (value) => value === 'settled' || value === 'error');
      open.push(opened - key);
      settled.push(done - key);
    }
    put('popup.open_ms', median(open));
    put('popup.open_max_ms', Math.max(...open));
    put('popup.settled_ms', median(settled));
    notes.push('popup.settled_ms runs against the fake AI on this machine: it shows the extension and server path, not a real model.');
    await clearSelection(tab);
    await closeTab(tab);
  });

  await scenario('panel', async () => {
    const tab = await pageTab();
    await clearSelection(tab);
    await tab.run(() => window.scrollTo(0, 0));
    await altM(tab);
    const key = (await probeOf(tab)).keys.filter(([, code]) => code === 'KeyM').at(-1)![0];
    const keyAt = await tab.run((at: number) => performance.timeOrigin + at, key);
    const target = await browser.waitTarget((one) => one.url.startsWith(extUrl('panel.html')), 10_000);
    const panel = browser.session((await browser.send<{ sessionId: string }>('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId);
    let ready = 0;
    await until(async () => {
      const at = await panel.run(() => (document.querySelectorAll('[data-meng-panel-mark]').length > 0 ? performance.timeOrigin + performance.now() : 0));
      ready = at;
      return at > 0;
    }, 20_000, 'side panel cards', 5);
    const listed = await panel.run(() => document.querySelectorAll('[data-meng-panel-mark]').length);
    put('panel.open_to_cards_ms', ready - keyAt);
    put('panel.cards_count', listed);
    notes.push('panel.open_to_cards_ms is polled every 5 ms after the panel target appears, so it can read up to ~10 ms late.');
  });

  await scenario('pdf', async () => {
    /** A fresh viewer tab given the file from disk: the time from choosing the file to page 1 drawn. */
    const openFile = async (): Promise<{ tab: Session; chosen: number; firstPage: number; before: Record<string, number> }> => {
      const tab = await openTab(extUrl('viewer.html'));
      await tab.send('Page.bringToFront');
      await until(() => tab.run(() => document.querySelector('[data-meng-pdf-file]') !== null), 20_000, 'the viewer');
      const { root } = await tab.send<{ root: { nodeId: number } }>('DOM.getDocument');
      const { nodeId } = await tab.send<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-meng-pdf-file]' });
      const before = await metricsOf(tab);
      await tab.send('DOM.setFileInputFiles', { nodeId, files: [pdfFile] });
      const chosen = await until(async () => (await probeOf(tab)).change.length > 0, 5000, 'the file input change').then(async () => (await probeOf(tab)).change[0]!);
      return { tab, chosen, firstPage: await waitEvent(tab, '0', 'data-meng-ready', chosen, 30_000), before };
    };
    const firsts: number[] = [];
    for (let run = 1; run < Math.max(3, runs); run++) {
      const once = await openFile();
      firsts.push(once.firstPage - once.chosen);
      await closeTab(once.tab);
    }
    const { tab, chosen, firstPage, before } = await openFile();
    firsts.push(firstPage - chosen);
    put('pdf.first_page_ms', median(firsts));
    await sleep(5000);
    const opened = await probeOf(tab);
    const afterOpen = await metricsOf(tab);
    put('pdf.open_long_task_max_ms', longOf(opened, chosen).max);
    put('pdf.open_long_tasks_over_100_count', longOf(opened, chosen).over100);
    put('pdf.open_script_ms', ((afterOpen.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0)) * 1000);
    const from = await now(tab);
    const frames = opened.frames;
    const started = Date.now();
    for (let i = 0; i < 80; i++) {
      await mouse(tab, 'mouseWheel', 640, 450, { deltaX: 0, deltaY: 600 });
      await sleep(50);
    }
    await sleep(500);
    const scrolled = await probeOf(tab);
    const afterScroll = await metricsOf(tab);
    put('pdf.scroll.fps', (scrolled.frames - frames) / ((Date.now() - started) / 1000));
    put('pdf.scroll.long_task_max_ms', longOf(scrolled, from).max);
    put('pdf.scroll.script_ms', ((afterScroll.ScriptDuration ?? 0) - (afterOpen.ScriptDuration ?? 0)) * 1000);
    put('pdf.heap_mb', await heapMb(tab));
    // A second file in the same tab: the viewer drops the first document and opens the next.
    const again = await tab.send<{ nodeId: number }>('DOM.querySelector', { nodeId: (await tab.send<{ root: { nodeId: number } }>('DOM.getDocument')).root.nodeId, selector: '[data-meng-pdf-file]' });
    const changes = (await probeOf(tab)).change.length;
    await tab.send('DOM.setFileInputFiles', { nodeId: again.nodeId, files: [pdfSecond] });
    await until(async () => (await probeOf(tab)).change.length > changes, 5000, 'the second file input change');
    const second = (await probeOf(tab)).change[changes]!;
    put('pdf.second_file_first_page_ms', (await waitEvent(tab, '0', 'data-meng-ready', second, 30_000)) - second);
    notes.push(`pdf: a ${PDF_PAGES}-page text PDF opened from disk, then 80 wheel steps of 600 px, then a second ${PDF_PAGES}-page file in the same tab.`);
    await closeTab(tab);
  });

  await scenario('memory', async () => {
    const tab = await openTab(urlOf('long-500'));
    await waitEvent(tab, 'popup', 'data-meng-underlined', 0, 20_000, (value) => Number(value) > 0);
    await sleep(1000);
    const withMeng = await heapMb(tab);
    const plain = await openTab(urlOf('long-500'), control);
    await sleep(1500);
    const without = await heapMb(plain);
    put('memory.long-500.page_heap_added_mb', withMeng - without);
    await worker.send('HeapProfiler.collectGarbage');
    put('memory.service_worker_heap_mb', (await worker.send<{ usedSize: number }>('Runtime.getHeapUsage')).usedSize / 1024 / 1024);
    await closeTab(tab);
    await closeTab(plain);
  });
} finally {
  await finish();
}

const result = { label, commit, date: new Date().toISOString(), chrome: chrome.split('/').at(-1), cpus: cpus().length, runs, metrics, notes, errors };
mkdirSync(values.out, { recursive: true });
const file = join(values.out, `${label.replace(/[^\w.-]+/g, '_')}.json`);
writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
console.log(`\n${table([result])}`);
console.log(`\nwrote ${file}`);
if (errors.length > 0) console.log(`\n${errors.length} scenario(s) failed:\n${errors.join('\n')}`);
const over = Object.entries(BUDGETS).filter(([name, limit]) => metrics[name] !== undefined && metrics[name] > limit);
for (const [name, limit] of over) console.log(`over budget: ${name} = ${metrics[name]} (budget ${limit})`);
process.exit(errors.length > 0 ? 1 : 0);
