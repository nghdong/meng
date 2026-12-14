import { readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';

export type WebFiles = ReadonlyMap<string, { body: Uint8Array<ArrayBuffer>; type: string }>;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.map': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf',
};

export function loadWebFiles(dir: string): WebFiles {
  const files = new Map<string, { body: Uint8Array<ArrayBuffer>; type: string }>();
  let entries;
  try {
    entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch {
    console.log(`meng: no webapp at ${dir}, so / answers 404`);
    return files;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    files.set(`/${relative(dir, file).split(sep).join('/')}`, { body: readFileSync(file), type: TYPES[extname(entry.name)] ?? 'application/octet-stream' });
  }
  const index = files.get('/index.html');
  if (index === undefined) console.log(`meng: no index.html in ${dir}, so / answers 404`);
  else files.set('/', index);
  return files;
}
