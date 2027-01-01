import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import type { WordKey } from '@meng/domain';
import { ANTHROPIC_API_URL, GOOGLE_API_URL } from '@meng/providers';
import { MESSAGES } from '@meng/ui/i18n';
import { build } from 'vite';
import type { Manifest } from '../release.ts';
import { BRAND_ICONS, buildPlan, builtManifest, CONTENT_MESSAGES, DEFAULT_BACKEND, distFiles, droppedMessagesIn, extensionId, isChromeVersion, keeps, keptCatalog, loadsRemoteCode, localOcr, manifestIcons, OCR_FILES, pagesBuild, PDF_WORKER, refuseDroppedMessages, refusePermissions, refuseRemoteCode, scriptBuild, squashedCss, UNPACKED_KEY } from '../release.ts';
import { GOOGLE_SOURCE_URLS } from '../src/background/dictionary.ts';

const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../manifest.json'), 'utf8')) as Manifest & {
  permissions: string[]; content_scripts: { matches: string[] }[]; content_security_policy: { extension_pages: string };
  icons: Record<string, string>; action: { default_icon: Record<string, string> };
};

const CALLED = [ANTHROPIC_API_URL, GOOGLE_API_URL, ...Object.values(GOOGLE_SOURCE_URLS).map((url) => url('word' as WordKey))].map((url) => `${new URL(url).origin}/*`);

test('the manifest asks for the permissions of design.md 3.5, never tabs, and for the pages its content script already runs on', () => {
  assert.deepEqual([...manifest.permissions].sort(), ['activeTab', 'alarms', 'contextMenus', 'identity', 'offscreen', 'scripting', 'sidePanel', 'storage', 'system.display', 'unlimitedStorage']);
  const pages = ['http://*/*', 'https://*/*', 'file:///*'];
  assert.deepEqual([...manifest.host_permissions].sort(), [...CALLED, ...pages].sort(), 'the two AI providers, the three dictionary sources, and the pages Meng puts a new version into; never `<all_urls>`, which would let it picture a tab nobody asked it to');
  assert.deepEqual(manifest.content_scripts[0]!.matches, pages, 'no page beyond the ones the install prompt already names');
  assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'", 'WebAssembly for the bundled text reader, and no other source');
  assert.deepEqual(manifest.web_accessible_resources, [
    { resources: ['layers.js'], matches: ['http://*/*', 'https://*/*', 'file:///*'], use_dynamic_url: true },
    { resources: ['video-panel.js', 'video-ai.js'], matches: ['https://www.youtube.com/*'], use_dynamic_url: true },
  ], 'only the image layer, and on YouTube the settings panel and the AI button, which the content scripts load, at an address no page can guess');
  assert.deepEqual((manifest.commands as Record<string, { suggested_key: { default: string } }>)['look-up']?.suggested_key, { default: 'Alt+M' });
});

test('the text reader ships whole, and the build points its CDN defaults at the package', () => {
  for (const { source, path } of OCR_FILES) assert.ok(readFileSync(source).length > 1000 && path.startsWith('ocr/'), path);
  assert.equal(localOcr('const p = "https://cdn.jsdelivr.net/npm/tesseract.js-core@v7";'), 'const p = "/ocr/tesseract.js-core@v7";');
  for (const { source } of OCR_FILES.filter(({ path }) => path.endsWith('.js'))) {
    const shipped = localOcr(readFileSync(source, 'utf8'));
    assert.equal(loadsRemoteCode(shipped), false, source);
    assert.doesNotMatch(shipped, /\bFunction\(|\beval\(/, `${source} builds no code from a string`);
  }
});

test('reading an image leaves nothing in console.error: the notes Tesseract writes to stderr go to console.debug', async () => {
  const core = OCR_FILES.find(({ path }) => path.endsWith('-lstm.js'))!;
  const model = OCR_FILES.find(({ path }) => path.endsWith('.traineddata.gz'))!;
  const errors: string[] = [];
  const notes: string[] = [];
  // The core as the build ships it, run as the offscreen worker would, with no Node around it: its console is the only way out.
  const quiet = { log: () => {}, error: (...said: unknown[]) => { errors.push(said.join(' ')); }, debug: (...said: unknown[]) => { notes.push(said.join(' ')); } };
  const held = { exports: {} as { TesseractCore?: unknown } };
  runInNewContext(localOcr(readFileSync(core.source, 'utf8')), { console: quiet, module: held, exports: held.exports, WebAssembly, TextDecoder, URL, performance, setTimeout, clearTimeout });
  const start = held.exports as unknown as (module: { wasmBinary: Uint8Array }) => Promise<TesseractModule>;
  {
    const tesseract = await start({ wasmBinary: readFileSync(core.source.replace(/\.js$/, '.wasm')) });
    tesseract.FS.writeFile('/eng.traineddata', gunzipSync(readFileSync(model.source)));
    const api = new tesseract.TessBaseAPI();
    assert.equal(api.Init(null, 'eng'), 0);
    // A picture of the page carries no resolution, so Tesseract estimates one and says so: the note that showed under Errors.
    tesseract.FS.writeFile('/input', readFileSync(new URL('./fixtures/ocr-line.png', import.meta.url)));
    api.SetImageFile(1, 0);
    api.SetPageSegMode(3);
    api.Recognize(null);
    const text = api.GetUTF8Text();
    api.End();
    assert.match(text, /reading/);
  }
  assert.deepEqual(errors, []);
  assert.ok(notes.some((note) => note.startsWith('Estimating resolution')), 'the note was written, only not as an error');
});
interface TesseractModule {
  FS: { writeFile(path: string, data: Uint8Array): void };
  TessBaseAPI: new () => { Init(path: null, lang: string): number; SetImageFile(exif: number, angle: number): number; SetPageSegMode(mode: number): void; Recognize(monitor: null): number; GetUTF8Text(): string; End(): void };
}

const ASK = `export const ask = () => chrome.permissions.request({ origins: ['https://x/*'] });\n`;
const OPTIONS = `${ASK}document.body.onclick = () => void ask();\n`;
const page = (name: string): string => `<!doctype html><html><body><script type="module" src="./${name}.ts"></script></body></html>\n`;
async function buildPages(viewer: string, extra: Record<string, string> = {}, pages = ['options', 'viewer']): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), 'meng-pages-'));
  try {
    const files = { 'options.html': page('options'), 'options.ts': OPTIONS, 'viewer.html': page('viewer'), 'viewer.ts': viewer, ...extra };
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    const out = join(root, 'dist');
    const optionsOnly = new Set<string>();
    await build({ ...pagesBuild({ out, define: {} }, root, pages, optionsOnly), logLevel: 'silent' });
    const built = distFiles(out);
    refusePermissions(built, optionsOnly);
    return built.filter(({ bytes }) => Buffer.from(bytes).includes('permissions')).map(({ path }) => path);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('the build lets only the chunks that the Options entry alone reaches mention the permissions API', async () => {
  assert.deepEqual((await buildPages('document.title = "viewer";\n')).map((name) => name.replace(/-[\w-]+\.js$/, '')), ['assets/options']);
});

test('the build copies nothing from a public directory', async () => {
  assert.deepEqual((await buildPages('document.title = "viewer";\n', { 'public/ask.js': ASK })).map((name) => name.replace(/-[\w-]+\.js$/, '')), ['assets/options']);
  const root = mkdtempSync(join(tmpdir(), 'meng-script-'));
  const cwd = process.cwd();
  try {
    mkdirSync(join(root, 'public'));
    writeFileSync(join(root, 'public/ask.js'), ASK);
    writeFileSync(join(root, 'index.ts'), 'console.log(1);\n');
    process.chdir(root);
    await build({ ...scriptBuild({ out: join(root, 'dist'), define: {} }, join(root, 'index.ts'), 'content.js', 'iife'), logLevel: 'silent' });
    assert.deepEqual(distFiles(join(root, 'dist')).map(({ path }) => path), ['content.js'], 'a one-file script build, whose root is the working directory');
  } finally {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
});

test('the build refuses a page other than Options that reaches the permissions API through the module graph', async () => {
  for (const [why, viewer, extra] of [
    ['a static import of the Options module', `import { ask } from './options.ts';\ndocument.body.onclick = () => void ask();\n`, {}],
    ['a dynamic import of the Options module', `document.body.onclick = () => void import('./options.ts').then((m) => m.ask());\n`, {}],
    ['a module whose chunk is named like Options', `document.body.onclick = () => void import('./options-ask.ts').then((m) => m.ask());\n`, { 'options-ask.ts': ASK }],
    ['a module shared with Options by a page that only imports it', `import './shared.ts';\n`, { 'shared.ts': 'void chrome.permissions.contains({ origins: [] });\n', 'options.ts': `import './shared.ts';\n${OPTIONS}` }],
    ['a key the minifier folds', `const k = 'perm' + 'issions';\ndocument.body.onclick = () => void (chrome as any)[k].request({ origins: [] });\n`, {}],
  ] as const) {
    await assert.rejects(buildPages(viewer, extra), /the permissions API outside Options in assets\//, why);
  }
});

test('the build refuses an emitted script that is not a chunk of the Options entry, even when no chunk imports it', async () => {
  const script = (name: string): string => `const s = document.createElement('script');\ns.src = new URL('./${name}', import.meta.url).href;\ndocument.head.append(s);\n`;
  for (const ext of ['js', 'mjs', 'cjs', 'txt']) {
    const pattern = new RegExp(String.raw`the permissions API outside Options in assets/ask-[\w-]+\.${ext}`);
    await assert.rejects(buildPages(script(`ask.${ext}`), { [`ask.${ext}`]: `${ASK}// ${'x'.repeat(5000)}\n` }), pattern, `a .${ext} asset too large to inline`);
  }
  await assert.rejects(buildPages('document.title = "viewer";\n', { 'viewer.html': page('viewer').replace('<body>', '<body><script>void chrome.permissions;</script>') }), /the permissions API outside Options in viewer\.html/, 'an HTML page');
});

test('the build exempts the Options entry by its path, not a page whose name contains options', async () => {
  await assert.rejects(
    buildPages('document.title = "viewer";\n', { 'options-extra.html': page('options-extra'), 'options-extra.ts': OPTIONS }, ['options', 'options-extra', 'viewer']),
    /the permissions API outside Options in assets\/options-extra-[\w-]+\.js/,
  );
});

test('the build refuses a one-file script that mentions the permissions API', async () => {
  const root = mkdtempSync(join(tmpdir(), 'meng-script-'));
  try {
    writeFileSync(join(root, 'index.ts'), `const { permissions } = chrome;\nvoid permissions.contains({ origins: [] });\n`);
    await build({ ...scriptBuild({ out: join(root, 'dist'), define: {} }, join(root, 'index.ts'), 'content.js', 'iife'), logLevel: 'silent' });
    assert.throws(() => refusePermissions(distFiles(join(root, 'dist')), new Set()), /the permissions API outside Options in content\.js/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the final scan judges every file by its bytes and allows only the Options chunks, the root manifest and the copied pdf.js worker', () => {
  const asks = Buffer.from('chrome.permissions.request({ origins: [] })');
  const worker = readFileSync(PDF_WORKER.source);
  const sameSize = Buffer.from(worker);
  sameSize[0] = sameSize[0]! ^ 1;
  const optionsOnly = new Set(['assets/options-1.js']);
  for (const [path, bytes] of [
    ['panel.html', asks], ['assets/a.js', asks], ['assets/a.mjs', asks], ['assets/a.cjs', asks], ['assets/a.txt', asks], ['assets/a.png', asks],
    ['ask', asks], ['data.json', asks], ['assets/manifest.json', asks], ['assets/options-2.js', asks],
    [PDF_WORKER.path, Buffer.concat([worker, Buffer.from('\n')])], [PDF_WORKER.path, sameSize], [`assets/${PDF_WORKER.path}`, worker],
  ] as const) {
    assert.throws(() => refusePermissions([{ path, bytes }], optionsOnly), new RegExp(`the permissions API outside Options in ${path.replace(/\./g, '\\.')}$`), path);
  }
  assert.doesNotThrow(() => refusePermissions([
    { path: 'assets/options-1.js', bytes: asks }, { path: 'manifest.json', bytes: asks }, { path: PDF_WORKER.path, bytes: worker }, { path: 'content.js', bytes: Buffer.from('console.log(1)') },
  ], optionsOnly));
});

test('the build adds the default backend origin to the host permissions, and nothing else', () => {
  const built = builtManifest(manifest, ['https://meng.example/some/path'], null);
  assert.deepEqual(built.host_permissions, ['https://meng.example/*', ...manifest.host_permissions]);
  assert.equal('key' in built, false, 'a release build has no key: the Chrome Web Store assigns the id');
  assert.equal(builtManifest(manifest, [], 'AAAA').key, 'AAAA');
});

const here = join(import.meta.dirname, '..');
const plain = { probe: false, store: false };

test('a build with no flag loads unpacked against the project server, with the id that server lets sign in', () => {
  const plan = buildPlan(plain, here);
  assert.equal(plan.backend.origin, DEFAULT_BACKEND);
  assert.equal(plan.keyFile, UNPACKED_KEY);
  assert.equal(plan.out, join(here, 'dist'));
  const allowed = /MENG_EXTENSION_IDS:\s*(\S+)/.exec(readFileSync(join(here, '../../deploy/gcp/compose.yaml'), 'utf8'))?.[1].split(',') ?? [];
  assert.ok(allowed.includes(extensionId(readFileSync(UNPACKED_KEY, 'utf8').trim())), 'the unpacked id is one the deployed server lets sign in');
  assert.equal(buildPlan({ ...plain, key: '/lane/key.b64' }, here).keyFile, '/lane/key.b64', 'an explicit key wins');
});

test('the store upload has no key, and refuses the flags of a lane build', () => {
  const plan = buildPlan({ ...plain, store: true }, here);
  assert.equal(plan.keyFile, null);
  assert.equal(plan.out, join(here, 'dist-store'));
  assert.throws(() => buildPlan({ ...plain, store: true, key: 'k', dictionary: 'http://localhost:1', probe: true }, here), /takes no --key, --dictionary, --probe$/);
});

test('the release workflow stamps the version it computed, and a version Chrome would refuse stops the build', () => {
  assert.equal(buildPlan(plain, here).version, null, 'with no flag the build keeps the version of manifest.json');
  assert.equal(buildPlan({ ...plain, store: true, version: '0.2.1' }, here).version, '0.2.1');
  for (const good of ['1', '0.2.1', '1.0.0.65535']) assert.ok(isChromeVersion(good), good);
  for (const bad of ['', 'v0.2.1', '0.2.1-beta', '01.2', '1.2.3.4.5', '1.65536', '1..2']) {
    assert.equal(isChromeVersion(bad), false, bad);
    assert.throws(() => buildPlan({ ...plain, store: true, version: bad }, here), /is not a Chrome extension version/);
  }
  assert.ok(isChromeVersion(manifest.version), 'manifest.json holds a valid floor');
});

test('the extension id is the one Chrome shows for the key', () => {
  assert.equal(extensionId(readFileSync(UNPACKED_KEY, 'utf8').trim()), 'heejibmbojlpipmejnbbhpdfnefehckn', 'the id of deploy/gcp/README.md');
});

test('remote code is caught in every form a bundle can load it', () => {
  for (const text of [
    '<script type="module" src="https://cdn.example/app.js"></script>',
    'await import("https://cdn.example/x.js")',
    "importScripts('http://cdn.example/w.js')",
    'import{a as b}from"https://cdn.example/m.js";',
    '<script src="//cdn.example/app.js"></script>',
    '<script src=https://cdn.example/app.js></script>',
    '<script defer src = //cdn.example/app.js></script>',
    'import("//cdn.example/x.js")',
    'importScripts("//cdn.example/w.js")',
    'import{a}from"//cdn.example/m.js";',
  ]) assert.equal(loadsRemoteCode(text), true, text);
  for (const text of [
    '<script type="module" crossorigin src="./assets/panel.js"></script>',
    'import("./chunk.js"); fetch("https://api.anthropic.com/v1/messages")',
    'import{a}from"./shared.js";',
    '<script src=./assets/panel.js></script>',
    'import("./x.js") // see https://example.com',
  ]) assert.equal(loadsRemoteCode(text), false, text);
});

test('the build refuses a bundle with remote code and names the file', () => {
  assert.throws(() => refuseRemoteCode([
    { path: 'dist/content.js', text: 'console.log(1)' },
    { path: 'dist/panel.html', text: '<script src="https://cdn.example/x.js"></script>' },
  ]), /remote code in dist\/panel\.html/);
  assert.doesNotThrow(() => refuseRemoteCode([{ path: 'dist/content.js', text: 'console.log(1)' }, { path: 'dist/notes.txt', text: 'import("https://x")' }]));
});

test('every icon the manifest names is a PNG in assets/brand/app-icon whose size matches its key', () => {
  const sized = [...Object.entries(manifest.icons), ...Object.entries(manifest.action.default_icon)];
  assert.ok(sized.some(([size]) => size === '128'), 'Chrome Web Store needs a 128 icon');
  for (const [size, path] of sized) {
    const png = readFileSync(join(BRAND_ICONS, basename(path)));
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', path);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [Number(size), Number(size)], path);
  }
  assert.deepEqual(manifestIcons(manifest), [...new Set(sized.map(([, path]) => path))]);
});

test('every __MSG_ name in the manifest has a message in each language, and the default language is Vietnamese', () => {
  const text = readFileSync(join(import.meta.dirname, '../manifest.json'), 'utf8');
  assert.equal(manifest.default_locale, 'vi');
  const names = [...text.matchAll(/__MSG_(\w+)__/g)].map((match) => match[1]!);
  assert.ok(names.includes('description'));
  for (const locale of ['vi', 'en']) {
    const messages = JSON.parse(readFileSync(join(import.meta.dirname, `../_locales/${locale}/messages.json`), 'utf8')) as Record<string, { message: string }>;
    for (const name of names) assert.ok((messages[name]?.message ?? '').trim() !== '', `${locale} ${name}`);
    assert.ok(messages.description!.message.length <= 132, `${locale} description fits the store limit of 132 characters`);
  }
});

test('content.js ships only the messages it keeps, in both languages, and the rest of the catalog stays out', async () => {
  const root = mkdtempSync(join(tmpdir(), 'meng-catalog-'));
  try {
    const i18n = join(import.meta.dirname, '../../../packages/ui/src/i18n.ts');
    writeFileSync(join(root, 'index.ts'), `import { MESSAGES } from '${i18n}';\n(globalThis as { m?: unknown }).m = MESSAGES;\n`);
    await build({ ...scriptBuild({ out: join(root, 'dist'), define: {} }, join(root, 'index.ts'), 'content.js', 'iife', CONTENT_MESSAGES), logLevel: 'silent' });
    const js = readFileSync(join(root, 'dist/content.js'), 'utf8');
    const shipped = new Function(`${js}; return globalThis.m;`)() as Record<'vi' | 'en', Record<string, string>>;
    for (const locale of ['vi', 'en'] as const) {
      const kept = Object.keys(MESSAGES[locale]).filter((key) => keeps(CONTENT_MESSAGES, key));
      assert.deepEqual(Object.keys(shipped[locale]).sort(), kept.sort());
      for (const key of kept) assert.equal(shipped[locale][key], MESSAGES[locale][key as keyof typeof MESSAGES.vi]);
    }
    assert.ok(Object.keys(shipped.vi).includes('popup.bubble') && !Object.keys(shipped.vi).includes('options.title'));
    refuseDroppedMessages(js, CONTENT_MESSAGES);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the content build stops on a message it does not ship, named whole or built at run time', () => {
  assert.deepEqual(droppedMessagesIn('t("popup.bubble");t(`provider.${c}`)', CONTENT_MESSAGES), []);
  assert.deepEqual(droppedMessagesIn('t("signIn.intro")', CONTENT_MESSAGES), ['signIn.intro']);
  assert.deepEqual(droppedMessagesIn("t(`viewer.${tab}`)", CONTENT_MESSAGES), ['viewer.*']);
  assert.deepEqual(droppedMessagesIn("t('report.'+kind)", CONTENT_MESSAGES), ['report.*']);
  assert.throws(() => refuseDroppedMessages("t('options.title')", CONTENT_MESSAGES), /options\.title.*CONTENT_MESSAGES/);
  assert.throws(() => keptCatalog('const vi = {};', CONTENT_MESSAGES), /update keptCatalog/);
});

test('the CSS a content script ships as text loses its comments and the whitespace it does not need, and nothing between two values', () => {
  const source = 'export const SHEET = (tokens) => `\n/* why */\n.a, .b > i {\n  margin: 0 ${tokens.gap} 1px;\n  border: ${tokens.width} solid;\n}\n@media (width > 1px) and (hover: hover) { .a :hover { top: calc(1px + 2px); } }\n`;';
  assert.equal(squashedCss(source), 'export const SHEET = (tokens) => `.a,.b > i{margin:0 ${tokens.gap} 1px;border:${tokens.width} solid}@media (width > 1px) and (hover:hover){.a :hover{top:calc(1px + 2px)}}`;');
  const other = 'const text = `\n  a: b;\n`;\nconst SHEET = `.one { top: 0; }`;';
  assert.equal(squashedCss(other), other, 'only a template named for CSS that opens a line of its own');
});
