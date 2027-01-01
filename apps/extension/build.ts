import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import type { Manifest } from './release.ts';
import { BRAND_ICONS, CONTENT_MESSAGES, OCR_FILES, PDF_WORKER, VIDEO_AI_MESSAGES, VIDEO_MESSAGES, VIDEO_PANEL_MESSAGES, buildPlan, builtManifest, extensionId, distFiles, localOcr, manifestIcons, pagesBuild, refuseDroppedMessages, refusePermissions, refuseRemoteCode, scriptBuild } from './release.ts';

/** `bun apps/extension/build.ts [--store] [--version <x.y.z>] [--backend <url>] [--dictionary <url>] [--key <file>] [--probe] [--out <dir>]`.
 *  With no flag: the build to load unpacked, against the project's server, in `dist/`, with the id that server lets sign in.
 *  `--store`: the Chrome Web Store upload, in `dist-store/`, with no key. Loaded unpacked, it gets an id that no server lets sign in.
 *  `--version`: the version written into the built manifest, in place of the one in `manifest.json`. The release workflow passes it.
 *  `--backend`: the default `backendUrl`. Its origin goes into the host permissions.
 *  `--dictionary`: lanes only. Points the three dictionary sources at `tests/fakes/dictionary.ts` instead of Google.
 *  `--key`: a file holding a base64 public key, in place of `deploy/gcp/extension-key.pub` (`MENG_EXTENSION_IDS` on the lane server).
 *  `--probe`: adds `probe.html`, the lane's 'page_marks' round-trip page. */
const here = import.meta.dirname;
const { values } = parseArgs({
  options: {
    store: { type: 'boolean', default: false }, backend: { type: 'string' }, dictionary: { type: 'string' }, key: { type: 'string' },
    probe: { type: 'boolean', default: false }, out: { type: 'string' }, version: { type: 'string' },
  },
});
const plan = buildPlan(values, here);
const { out, backend, dictionary } = plan;
const key = plan.keyFile === null ? null : readFileSync(plan.keyFile, 'utf8').trim();
const source = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8')) as Manifest;
const manifest: Manifest = plan.version === null ? source : { ...source, version: plan.version };
const define = {
  __MENG_BACKEND__: JSON.stringify(backend.origin),
  __MENG_DICTIONARY__: JSON.stringify(dictionary === null ? null : dictionary.origin),
  __MENG_VERSION__: JSON.stringify(manifest.version),
  'process.env.NODE_ENV': JSON.stringify('production'),
};
const CONTENT_BUDGET = 57 * 1024;
/** `youtube.js` is loaded on YouTube only, after `content.js`. */
const VIDEO_BUDGET = 16 * 1024;

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const settings = { out, define };
await build(scriptBuild(settings, join(here, 'src/content/index.ts'), 'content.js', 'iife', CONTENT_MESSAGES));
await build(scriptBuild(settings, join(here, 'src/content/youtube.ts'), 'youtube.js', 'iife', VIDEO_MESSAGES));
await build(scriptBuild(settings, join(here, 'src/content/youtube-page.ts'), 'youtube-page.js', 'iife'));
await build(scriptBuild(settings, join(here, 'src/background/index.ts'), 'background.js', 'es'));
await build(scriptBuild(settings, join(here, 'src/content/layers.ts'), 'layers.js', 'es'));
await build(scriptBuild(settings, join(here, 'src/content/video-panel.ts'), 'video-panel.js', 'es', VIDEO_PANEL_MESSAGES));
await build(scriptBuild(settings, join(here, 'src/content/video-ai.ts'), 'video-ai.js', 'es', VIDEO_AI_MESSAGES));
const optionsOnly = new Set<string>();
await build(pagesBuild(settings, join(here, 'src/pages'), ['panel', 'options', 'viewer', 'report', 'quick', 'ocr', ...(plan.probe ? ['probe'] : [])], optionsOnly));
copyFileSync(PDF_WORKER.source, join(out, PDF_WORKER.path));
mkdirSync(join(out, 'ocr'), { recursive: true });
for (const { source, path } of OCR_FILES) {
  if (path.endsWith('.js')) writeFileSync(join(out, path), localOcr(readFileSync(source, 'utf8')));
  else copyFileSync(source, join(out, path));
}
for (const { path, bytes } of distFiles(out)) if (/\.(m?js|html)$/.test(path) && Buffer.from(bytes).includes('cdn.jsdelivr.net')) writeFileSync(join(out, path), localOcr(Buffer.from(bytes).toString('utf8')));
cpSync(join(here, '_locales'), join(out, '_locales'), { recursive: true });
for (const icon of manifestIcons(manifest)) {
  mkdirSync(dirname(join(out, icon)), { recursive: true });
  copyFileSync(join(BRAND_ICONS, basename(icon)), join(out, icon));
}

const origins = [backend.origin, ...(dictionary === null ? [] : [dictionary.origin])];
const built = builtManifest(manifest, origins, key);
writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(built, null, 2)}\n`);

const contentGzip = gzipSync(readFileSync(join(out, 'content.js')), { level: 9 }).length;
console.log(`extension ${manifest.version} built in ${out}`);
const videoGzip = gzipSync(readFileSync(join(out, 'youtube.js')), { level: 9 }).length;
console.log(`content.js ${contentGzip} bytes gzipped (budget ${CONTENT_BUDGET})`);
console.log(`youtube.js ${videoGzip} bytes gzipped (budget ${VIDEO_BUDGET})`);
console.log(`backend ${backend.origin}${dictionary === null ? '' : `, dictionary ${dictionary.origin}`}`);
console.log(key === null ? 'no key: the Chrome Web Store upload. Do not load it unpacked, the server refuses its id' : `extension id ${extensionId(key)}`);
const outputs = distFiles(out);
refuseDroppedMessages(readFileSync(join(out, 'content.js'), 'utf8'), CONTENT_MESSAGES);
refuseDroppedMessages(readFileSync(join(out, 'youtube.js'), 'utf8'), VIDEO_MESSAGES, 'youtube.js');
refuseDroppedMessages(readFileSync(join(out, 'video-panel.js'), 'utf8'), VIDEO_PANEL_MESSAGES, 'video-panel.js');
refuseDroppedMessages(readFileSync(join(out, 'video-ai.js'), 'utf8'), VIDEO_AI_MESSAGES, 'video-ai.js');
refuseRemoteCode(outputs.map(({ path, bytes }) => ({ path, text: Buffer.from(bytes).toString('utf8') })));
if (contentGzip > CONTENT_BUDGET) throw new Error(`content.js is ${contentGzip} bytes gzipped, over the ${CONTENT_BUDGET} byte budget`);
if (videoGzip > VIDEO_BUDGET) throw new Error(`youtube.js is ${videoGzip} bytes gzipped, over the ${VIDEO_BUDGET} byte budget`);
refusePermissions(outputs, optionsOnly);
