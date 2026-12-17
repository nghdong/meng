import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { ENV, parseConfig, run } from '@meng/server';
import { env } from './kit.ts';

const refusal = (extra: Record<string, string | undefined>) => assert.throws(() => parseConfig(env(extra)));

describe('parseConfig', () => {
  test('a project key needs a monthly cap, and the message names the variable', () => {
    assert.throws(() => parseConfig(env({ MENG_PROJECT_UNITS_PER_MONTH: undefined })), /MENG_PROJECT_UNITS_PER_MONTH/);
    assert.equal(parseConfig(env({ ANTHROPIC_API_KEY: undefined, MENG_PROJECT_UNITS_PER_MONTH: undefined })).project, null);
  });

  test('MENG_TRUSTED_PROXY_HOPS is required, even as 0', () => {
    assert.throws(() => parseConfig(env({ MENG_TRUSTED_PROXY_HOPS: undefined })), /MENG_TRUSTED_PROXY_HOPS/);
    assert.throws(() => parseConfig(env({ MENG_TRUSTED_PROXY_HOPS: '' })), /MENG_TRUSTED_PROXY_HOPS/);
    assert.equal(parseConfig(env({ MENG_TRUSTED_PROXY_HOPS: '0' })).trustedProxyHops, 0);
  });

  test('the server reports the release of its image, and dev without one', () => {
    assert.equal(parseConfig(env()).version, 'dev');
    assert.equal(parseConfig(env({ MENG_VERSION: '0.3.0' })).version, '0.3.0');
  });

  test('the model defaults to Haiku 5.5', () => {
    assert.equal(parseConfig(env()).project?.model, 'claude-haiku-5-5');
  });

  test('ANTHROPIC_BASE_URL defaults to the Anthropic API and takes another http URL', () => {
    assert.equal(parseConfig(env()).project?.baseUrl, 'https://api.anthropic.com');
    assert.equal(parseConfig(env({ ANTHROPIC_BASE_URL: 'http://provider.lane:9000/' })).project?.baseUrl, 'http://provider.lane:9000');
    assert.throws(() => parseConfig(env({ ANTHROPIC_BASE_URL: 'ftp://provider.lane' })), /ANTHROPIC_BASE_URL/);
  });

  test('a short signing key, a path in the public URL, an empty extension list, a zero weight or an unknown dictionary source refuse to start', () => {
    refusal({ MENG_SIGNING_KEY: 'short' });
    refusal({ MENG_PUBLIC_URL: 'https://meng.test/app' });
    refusal({ MENG_EXTENSION_IDS: ' , ' });
    refusal({ MENG_UNITS_PER_WORD: '0' });
    refusal({ MENG_DICTIONARY_OFF: 'bing' });
    refusal({ MENG_PORT: '70000' });
  });

  test('run refuses to serve on a bad config with exit code 2 and the variable named', async () => {
    const lines: string[] = [];
    const write = console.error;
    console.error = (line: string) => { lines.push(line); };
    try {
      assert.equal(await run(['serve'], env({ MENG_TRUSTED_PROXY_HOPS: undefined })), 2);
    } finally {
      console.error = write;
    }
    assert.match(lines.join('\n'), /MENG_TRUSTED_PROXY_HOPS is required/);
  });

  test('.env.example names every variable of ENV and nothing else', () => {
    const text = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
    const named = text.split('\n').filter((line) => /^[A-Z_]+=/.test(line)).map((line) => line.slice(0, line.indexOf('=')));
    assert.deepEqual([...named].sort(), Object.keys(ENV).sort());
  });
});
