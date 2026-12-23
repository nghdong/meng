import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { RATE_LIMITS, WEB_CSP, listen, loadWebFiles } from '@meng/server';
import { codeOf, openLane } from './kit.ts';

function build(withIndex = true): string {
  const root = mkdtempSync(join(tmpdir(), 'meng-web-'));
  const dist = join(root, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  if (withIndex) writeFileSync(join(dist, 'index.html'), '<!doctype html><script type="module" src="/assets/index-a1.js"></script>');
  writeFileSync(join(dist, 'assets', 'index-a1.js'), 'console.log(1)');
  writeFileSync(join(dist, 'assets', 'index-a1.css'), 'body{}');
  writeFileSync(join(root, 'secret.txt'), 'secret');
  symlinkSync(join(root, 'secret.txt'), join(dist, 'assets', 'link.txt'));
  return dist;
}

describe('webapp files', () => {
  test('GET / is index.html and an asset is served by its exact path, both with the CSP', async () => {
    const lane = openLane({}, loadWebFiles(build()));
    for (const [path, type, body] of [
      ['/', 'text/html; charset=utf-8', '<!doctype html>'], ['/assets/index-a1.js', 'text/javascript; charset=utf-8', 'console.log(1)'], ['/assets/index-a1.css', 'text/css; charset=utf-8', 'body{}'],
    ]) {
      const response = await lane.send('GET', path);
      assert.deepEqual([response.status, response.headers.get('content-type'), response.headers.get('content-security-policy')], [200, type, WEB_CSP], path);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
      assert.equal(response.headers.get('cache-control'), path === '/' ? 'no-cache' : 'public, max-age=31536000, immutable', path);
      assert.ok((await response.text()).startsWith(body), path);
    }
  });

  test('the CSP runs only the webapp\'s own scripts and names nowhere else to send or load anything', () => {
    const rules = new Map(WEB_CSP.split('; ').map((rule) => { const [name, ...from] = rule.split(' '); return [name, from.join(' ')]; }));
    for (const [name, from] of [["default-src", "'none'"], ["script-src", "'self'"], ["connect-src", "'self'"], ["base-uri", "'none'"], ["form-action", "'none'"], ["frame-ancestors", "'none'"]]) {
      assert.equal(rules.get(name), from, name);
    }
    assert.ok(!/https?:|\*/.test(WEB_CSP));
  });

  test('an unknown path, a POST to a file, a symlink, and path traversal keep the JSON 404', async () => {
    const lane = openLane({}, loadWebFiles(build()));
    for (const path of ['/nothing', '/assets/', '/assets/index-a1.js/', '/assets/link.txt', '/../secret.txt', '/assets/%2e%2e/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/%2e%2e/secret.txt']) {
      const response = await lane.send('GET', path);
      assert.deepEqual([response.status, response.headers.get('content-type'), await codeOf(Promise.resolve(response))], [404, 'application/json', 'not_found'], path);
    }
    assert.equal(await codeOf(lane.send('POST', '/')), 'not_found');
  });

  test('over a real socket, a raw ../ path does not leave the build folder', async () => {
    const lane = openLane({}, loadWebFiles(build()));
    const { server, port } = await listen(lane.app, 0, '127.0.0.1');
    try {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        request({ host: '127.0.0.1', port, path: '/assets/../../secret.txt' }, (response) => { response.resume(); resolve(response.statusCode); }).on('error', reject).end();
      });
      assert.equal(status, 404);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  test('no build folder, or one without index.html, leaves / at the JSON 404 and logs one line at start-up', async (t) => {
    const log = t.mock.method(console, 'log', () => {});
    const missing = openLane({}, loadWebFiles(join(tmpdir(), 'meng-no-such-web-dir')));
    const partial = openLane({}, loadWebFiles(build(false)));
    assert.deepEqual(log.mock.calls.map(({ arguments: [line] }) => String(line).replace(/ at .*| in .*/, '')), ['meng: no webapp', 'meng: no index.html']);
    assert.equal(await codeOf(missing.send('GET', '/')), 'not_found');
    assert.equal(await codeOf(partial.send('GET', '/')), 'not_found');
    assert.equal((await partial.send('GET', '/assets/index-a1.js')).status, 200);
  });

  test('files count in the anonymous bucket by address', async () => {
    const lane = openLane({}, loadWebFiles(build()));
    for (let n = 0; n < RATE_LIMITS.anonymous.max; n++) assert.equal((await lane.send('GET', n % 2 === 0 ? '/' : '/v1/config')).status, 200);
    assert.equal(await codeOf(lane.send('GET', '/assets/index-a1.js')), 'rate_limited');
    assert.equal((await lane.send('GET', '/', { peer: '198.51.100.8' })).status, 200);
  });
});
