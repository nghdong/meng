import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { minify } from 'terser';
import type { InlineConfig, Plugin } from 'vite';
import type { MessageKey } from '@meng/ui/i18n';
import { MESSAGES } from '@meng/ui/i18n';

export interface Manifest { version: string; host_permissions: string[]; [field: string]: unknown }

export function builtManifest(manifest: Manifest, origins: string[], key: string | null): Manifest {
  return {
    ...manifest,
    host_permissions: [...new Set([...origins.map((origin) => `${new URL(origin).origin}/*`), ...manifest.host_permissions])],
    ...(key === null ? {} : { key }),
  };
}

export const DEFAULT_BACKEND = 'https://meng-app.nguyenhuydong.com';
/** Pins the unpacked id that `MENG_EXTENSION_IDS` of `deploy/gcp/compose.yaml` lets sign in. Without a key, Chrome derives the id from the folder path, and the server refuses it. */
export const UNPACKED_KEY = fileURLToPath(new URL('../../deploy/gcp/extension-key.pub', import.meta.url));

export interface BuildArgs { backend?: string; dictionary?: string; key?: string; probe: boolean; store: boolean; out?: string; version?: string }
export interface BuildPlan { backend: URL; dictionary: URL | null; keyFile: string | null; probe: boolean; out: string; version: string | null }

/** A Chrome extension version: one to four dot-separated integers from 0 to 65535, with no leading zero. */
export const isChromeVersion = (text: string): boolean =>
  /^(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){0,3}$/.test(text) && text.split('.').every((part) => Number(part) <= 65535);

/** `store`: the Chrome Web Store upload. The store refuses a manifest with a `key` field and assigns its own id, and the upload is a release build.
 *  `version`: replaces the `version` of `manifest.json` in the build. The release workflow computes it from the `ext-v*` tags, so `manifest.json` holds only a floor. */
export function buildPlan(args: BuildArgs, here: string): BuildPlan {
  if (args.store) {
    const refused = [args.key !== undefined ? '--key' : null, args.dictionary !== undefined ? '--dictionary' : null, args.probe ? '--probe' : null].filter((flag) => flag !== null);
    if (refused.length > 0) throw new Error(`--store is the Chrome Web Store upload, which takes no ${refused.join(', ')}`);
  }
  if (args.version !== undefined && !isChromeVersion(args.version)) throw new Error(`--version ${args.version} is not a Chrome extension version such as 0.2.1`);
  return {
    backend: new URL(args.backend ?? DEFAULT_BACKEND),
    dictionary: args.dictionary === undefined ? null : new URL(args.dictionary),
    keyFile: args.store ? null : args.key ?? UNPACKED_KEY,
    probe: args.probe,
    out: resolve(args.out ?? join(here, args.store ? 'dist-store' : 'dist')),
    version: args.version ?? null,
  };
}

/** Chrome's id for a manifest `key`: the first 32 hex digits of the SHA-256 of the key bytes, with 0-f written as a-p. */
export const extensionId = (key: string): string =>
  [...createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');

/** The Chrome Web Store rejects a file that loads remote code. */
const REMOTE = String.raw`(?:https?:)?\/\/`;
export const loadsRemoteCode = (text: string): boolean =>
  new RegExp(String.raw`<script[^>]+src\s*=\s*["']?${REMOTE}`, 'i').test(text)
  || new RegExp(String.raw`\b(?:import|importScripts)\s*\(\s*["'\x60]${REMOTE}`).test(text)
  || new RegExp(String.raw`\bimport\b[^'"()]*\bfrom\s*["']${REMOTE}`).test(text);

export function refuseRemoteCode(files: Array<{ path: string; text: string }>): void {
  const remote = files.filter(({ path, text }) => /\.(m?js|html)$/.test(path) && loadsRemoteCode(text)).map(({ path }) => path);
  if (remote.length > 0) throw new Error(`remote code in ${remote.join(', ')}`);
}

export const BRAND_ICONS = fileURLToPath(new URL('../../assets/brand/app-icon/', import.meta.url));

export function manifestIcons(manifest: Manifest): string[] {
  const icons = (manifest.icons ?? {}) as Record<string, string>;
  const action = (manifest.action ?? {}) as { default_icon?: Record<string, string> };
  return [...new Set([...Object.values(icons), ...Object.values(action.default_icon ?? {})])];
}

/** Tesseract's worker, its WebAssembly core with SIMD and LSTM only (Chrome 120 has both), and the English model, copied into `ocr/` so the offscreen document
 *  fetches nothing. Their defaults point at a CDN: `localOcr` rewrites those addresses to the extension's own folder, so no build can load remote code. */
const resolveIn = (pkg: string, file: string): string => fileURLToPath(import.meta.resolve(`${pkg}/${file}`));
export const OCR_FILES = [
  { source: resolveIn('tesseract.js', 'dist/worker.min.js'), path: 'ocr/worker.min.js' },
  { source: resolveIn('tesseract.js-core', 'tesseract-core-simd-lstm.js'), path: 'ocr/tesseract-core-simd-lstm.js' },
  { source: resolveIn('tesseract.js-core', 'tesseract-core-simd-lstm.wasm'), path: 'ocr/tesseract-core-simd-lstm.wasm' },
  { source: resolveIn('@tesseract.js-data/eng', '4.0.0_best_int/eng.traineddata.gz'), path: 'ocr/eng.traineddata.gz' },
];
/** The reader's files fetch nothing from a CDN, and build no code from a string: the worker's two fallbacks that would (for an old engine with no `globalThis`)
 *  read `globalThis` instead, so no store scanner sees `Function` built from text next to the CSP's `'wasm-unsafe-eval'`.
 *  Tesseract and Leptonica write their notes ("Estimating resolution as 120", "boxClipToRectangle: box outside rectangle") to stderr, which the WebAssembly
 *  core sends to `console.error`, and Chrome lists every one under the extension's Errors. The core's stderr goes to `console.debug`: a real failure still
 *  rejects the read. */
export const localOcr = (text: string): string => text
  .replaceAll('https://cdn.jsdelivr.net/npm/', '/ocr/')
  .replaceAll('Function("r","regeneratorRuntime = r")(i)', 'void (globalThis.regeneratorRuntime = i)')
  .replaceAll('new Function("return this")()', 'globalThis')
  .replaceAll('console.error.bind(console)', 'console.debug.bind(console)');

export const PDF_WORKER = { source: fileURLToPath(import.meta.resolve('pdfjs-dist/build/pdf.worker.min.mjs')), path: 'pdf.worker.min.mjs' };

export function optionsChunks(options: string, optionsOnly: Set<string>): Plugin {
  return {
    name: 'options-chunks',
    // The chunk graph is read before Vite's html plugin, which drops an entry chunk that only imports other chunks: after it, a chunk shared with that page looks like Options' alone.
    enforce: 'pre',
    generateBundle(_, bundle) {
      const chunks = new Map(Object.values(bundle).flatMap((file) => (file.type === 'chunk' ? [[file.fileName, file] as const] : [])));
      const reached = new Set<string>();
      const walk = (name: string): void => {
        if (reached.has(name)) return;
        reached.add(name);
        const chunk = chunks.get(name);
        for (const next of [...(chunk?.imports ?? []), ...(chunk?.dynamicImports ?? [])]) walk(next);
      };
      for (const chunk of chunks.values()) if (chunk.isEntry && chunk.facadeModuleId !== options) walk(chunk.fileName);
      for (const name of chunks.keys()) if (!reached.has(name)) optionsOnly.add(name);
    },
  };
}

export function refusePermissions(files: Array<{ path: string; bytes: Uint8Array }>, optionsOnly: ReadonlySet<string>): void {
  const allowed = (path: string, bytes: Uint8Array): boolean => optionsOnly.has(path) || path === 'manifest.json'
    || (path === PDF_WORKER.path && Buffer.from(bytes).equals(readFileSync(PDF_WORKER.source)));
  const asking = files.filter(({ path, bytes }) => Buffer.from(bytes).includes('permissions') && !allowed(path, bytes)).map(({ path }) => path);
  if (asking.length > 0) throw new Error(`the permissions API outside Options in ${asking.join(', ')}`);
}

export const distFiles = (dir: string): Array<{ path: string; bytes: Uint8Array }> =>
  readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => { const full = join(entry.parentPath, entry.name); return { path: relative(dir, full).split(sep).join('/'), bytes: readFileSync(full) }; });

export interface Settings { out: string; define: Record<string, string> }

/** The messages `content.js` ships: whole groups (ending in a dot) and single keys. Every page of the extension shares one catalog of both languages
 *  (`MESSAGES`), about 93 KB, and the content script, which runs on every page the user opens, needs a sixth of it. A key the content script names that is
 *  not kept fails the build (`refuseDroppedMessages`): add it here. */
export const CONTENT_MESSAGES = ['popup.', 'error.extension_not_allowed', 'error.sign_in_cancelled', 'provider.', 'action.', 'signIn.again', 'signIn.failedTitle', 'signIn.offlineTitle', 'signIn.refusedTitle',
  'news.newLabel', 'news.see', 'news.tryShort', 'news.later', 'news.image.hint', 'news.youtube.hint', 'news.quick.hint', 'news.image.tip', 'news.youtube.tip', 'news.quick.tip', 'news.pdf.tip'];
/** The messages `youtube.js` ships: Meng's subtitles on a video, which no other page shows. Single keys, not the `video.` group, since the settings panel's
 *  share of that group rides in `video-panel.js`. */
export const VIDEO_MESSAGES = ['video.button', 'video.notice.none', 'video.notice.empty', 'video.notice.live', 'video.tip.failed', 'video.preparing', 'video.failed', 'video.previous', 'video.replay', 'video.next', 'video.whole', 'video.grip'];
/** The messages `video-panel.js` ships: the settings panel on a video, loaded on the first press of its M button. */
export const VIDEO_PANEL_MESSAGES = ['video.', 'videoPanel.'];
/** The messages `video-ai.js` ships: the AI button under the subtitles, with what it says when there is no translation. */
export const VIDEO_AI_MESSAGES = ['videoAi.', 'popup.notice.project_quota_off', 'popup.notice.session_expired', 'popup.notice.key_rejected', 'popup.notice.busy', 'popup.notice.rate_limited',
  'popup.notice.guest_grant_limited', 'popup.notice.client_too_old', 'popup.notice.server_too_old', 'popup.notice.trouble', 'popup.notice.reloaded', 'action.signIn', 'popup.useOwnKey', 'popup.fixKey'];
export const keeps = (keep: readonly string[], key: string): boolean => keep.some((one) => (one.endsWith('.') ? key.startsWith(one) : key === one));

const I18N = fileURLToPath(new URL('../../packages/ui/src/i18n.ts', import.meta.url));
/** Replaces the two catalogs in the source of `@meng/ui/i18n` by the kept messages. It throws when the source no longer has the shape it expects,
 *  so a change to that file cannot quietly ship the whole catalog again. */
export function keptCatalog(source: string, keep: readonly string[]): string {
  const of = (locale: 'vi' | 'en'): string =>
    JSON.stringify(Object.fromEntries(Object.entries(MESSAGES[locale]).filter(([key]) => keeps(keep, key))));
  const vi = /^const vi = \{\n[\s\S]*?\n\} as const;$/m;
  const en = /^const en: Record<MessageKey, string> = \{\n[\s\S]*?\n\};$/m;
  if (!vi.test(source) || !en.test(source)) throw new Error('packages/ui/src/i18n.ts no longer declares `const vi = {…} as const;` and `const en: Record<MessageKey, string> = {…};`: update keptCatalog');
  return source.replace(vi, () => `const vi = ${of('vi')} as const;`).replace(en, () => `const en = ${of('en')} as Record<MessageKey, string>;`);
}
const contentCatalog = (keep: readonly string[]): Plugin => ({
  name: 'meng-content-catalog',
  enforce: 'pre',
  transform(code, id) {
    return id.split('?')[0] === I18N ? keptCatalog(code, keep) : null;
  },
});
/** The keys of `MESSAGES` that `js` names but `keep` drops, as a quoted string, or as the start of a key built at run time (`` `viewer.${…}` ``, `"viewer."+…`). */
export function droppedMessagesIn(js: string, keep: readonly string[]): string[] {
  const dropped = (Object.keys(MESSAGES.vi) as MessageKey[]).filter((key) => !keeps(keep, key));
  const named = dropped.filter((key) => ['"', "'", '`'].some((quote) => js.includes(`${quote}${key}${quote}`)));
  const groups = [...new Set(dropped.map((key) => key.split('.')[0]!))].filter((group) => !keep.includes(`${group}.`));
  const built = groups.filter((group) => js.includes(`\`${group}.\${`) || ['"', "'", '`'].some((quote) => js.includes(`${quote}${group}.${quote}`))).map((group) => `${group}.*`);
  return [...named, ...built];
}
export function refuseDroppedMessages(js: string, keep: readonly string[], file = 'content.js'): void {
  const found = droppedMessagesIn(js, keep);
  const list = keep === VIDEO_MESSAGES ? 'VIDEO_MESSAGES' : keep === VIDEO_PANEL_MESSAGES ? 'VIDEO_PANEL_MESSAGES' : keep === VIDEO_AI_MESSAGES ? 'VIDEO_AI_MESSAGES' : 'CONTENT_MESSAGES';
  if (found.length > 0) throw new Error(`${file} uses messages it does not ship: ${found.join(', ')}. Add them to ${list} in apps/extension/release.ts`);
}

/** The CSS a content script ships as text, a template that opens a line of its own in a constant or a function named for it. Its interpolations stay as they are. */
const SHIPPED_CSS = /((?:SHEET|CSS|Css)\b[^`\n]*`)(\n[^`]*)`/g;
/** Drops the comments of that CSS and the whitespace it does not need, which every page would load. A `}` that ends an interpolation keeps the space after it:
 *  `${width} solid` is two values. */
export const squashedCss = (source: string): string => source.replace(SHIPPED_CSS, (_, before: string, css: string) =>
  `${before}${css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\$\{[^{}]*\}|;?\s*(\})\s*|\s*([{;])\s*|([:,])\s+|\s+/g, (found, close?: string, open?: string, after?: string) =>
    (found.startsWith('${') ? found : close ?? open ?? after ?? ' ')).trim()}\``);
const shippedCss: Plugin = { name: 'meng-shipped-css', enforce: 'pre', transform: (code) => squashedCss(code) };

/** Minifies a script once more with terser, which finds what Vite's minifier leaves. `reduce_funcs` stays off: it writes a function used once into its caller, and
 *  one made anew on each turn of a loop runs unoptimized (13 ms more on a page of 24 frames). */
const smaller: Plugin = {
  name: 'meng-smaller',
  async generateBundle({ format }, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type === 'chunk') file.code = (await minify(file.code, { ecma: 2022, module: format === 'es', compress: { passes: 2, reduce_funcs: false } })).code!;
    }
  },
};

/** `keep`: for a content script, the messages of `@meng/ui/i18n` it ships (`CONTENT_MESSAGES`, `VIDEO_MESSAGES`). */
export const scriptBuild = ({ out, define }: Settings, entry: string, name: string, format: 'iife' | 'es', keep?: readonly string[]): InlineConfig => ({
  configFile: false, logLevel: 'warn', define, publicDir: false, plugins: [shippedCss, smaller, ...(keep === undefined ? [] : [contentCatalog(keep)])],
  build: { outDir: out, emptyOutDir: false, minify: true, sourcemap: false, lib: { entry, formats: [format], name: 'meng', fileName: () => name } },
});

export const pagesBuild = ({ out, define }: Settings, root: string, pages: string[], optionsOnly: Set<string>): InlineConfig => ({
  configFile: false, logLevel: 'warn', define, root, base: './', publicDir: false,
  plugins: [react(), tailwindcss(), optionsChunks(realpathSync(join(root, 'options.html')), optionsOnly)],
  build: { outDir: out, emptyOutDir: false, minify: true, sourcemap: false, rollupOptions: { input: pages.map((page) => join(root, `${page}.html`)) } },
});
