import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { quotaKeyOf } from '@meng/core/accounts';
import type { Store } from '@meng/core';
import type { UserId } from '@meng/domain';
import { run } from '@meng/server';
import { openSqliteStore } from '@meng/store-sqlite';
import { WORD_TEXT, capture, env, guestToken, lookupOf, openLane, putEntities } from './kit.ts';

const MAIN = join(import.meta.dirname, '../src/main.ts');
const HANG = { timeout: 60_000 };

interface Meng { child: ChildProcess; output(): string; exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>; waitFor(pattern: RegExp): Promise<void> }
function meng(args: string[], vars: Record<string, string | undefined>): Meng {
  const child = spawn(process.execPath, [MAIN, ...args], { env: { PATH: process.env.PATH, ...vars }, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  const waiters: Array<{ pattern: RegExp; resolve: () => void }> = [];
  const take = (chunk: Buffer) => {
    text += chunk.toString('utf8');
    for (const waiter of waiters.filter((one) => one.pattern.test(text))) {
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  };
  child.stdout?.on('data', take);
  child.stderr?.on('data', take);
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  return {
    child, exited, output: () => text,
    waitFor: (pattern) => (pattern.test(text) ? Promise.resolve() : new Promise((resolve) => { waiters.push({ pattern, resolve }); })),
  };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function heldAnthropic(): Promise<{ url: string; requested: Promise<void>; release(): void; close(): Promise<void> }> {
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  let arrived = () => {};
  const requested = new Promise<void>((resolve) => { arrived = resolve; });
  const server = createServer((incoming, outgoing) => {
    arrived();
    incoming.resume();
    incoming.on('end', () => {
      void (async () => {
        const send = (event: string, data: unknown) => outgoing.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        outgoing.writeHead(200, { 'content-type': 'text/event-stream' });
        send('message_start', { type: 'message_start', message: { usage: { input_tokens: 40, output_tokens: 1 } } });
        const [head, ...rest] = WORD_TEXT;
        send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: head } });
        await released;
        for (const text of rest) send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
        send('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } });
        send('message_stop', { type: 'message_stop' });
        outgoing.end();
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requested, release,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

function dataDir(): { dir: string; file: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'meng-ops-'));
  return { dir, file: join(dir, 'meng.sqlite'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const signUp = (store: Store, subject: string): UserId => store.write((tx) => {
  const identity = { provider: 'google' as const, subject };
  return tx.accounts.findOrCreateUser(identity, quotaKeyOf(tx.accounts.quotaSalt(), identity), `${subject}@example.com`).user;
});
async function quietly(argv: string[], vars: Record<string, string | undefined>): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const [log, error] = [console.log, console.error];
  console.log = (line: string) => { lines.push(line); };
  console.error = (line: string) => { lines.push(line); };
  try {
    return { code: await run(argv, vars), lines };
  } finally {
    [console.log, console.error] = [log, error];
  }
}
const seed = (store: Store, user: UserId, count: number) => putEntities(store, user, Array.from({ length: count }, (_, n) => lookupOf(`w${n}`)));

describe('Test 25: backup and restore', () => {
  test('a backup taken while the server writes holds every account committed before it and a gapless run of the ones written during it', HANG, async () => {
    const { dir, file, cleanup } = dataDir();
    const store = openSqliteStore(file);
    try {
      seed(store, signUp(store, 'seed'), 20_000);
      const seeded = signUp(store, 'before');
      const users: UserId[] = [];
      const backup = meng(['backup', join(dir, 'backup.sqlite')], { MENG_DB: file });
      let running = true;
      void backup.exited.then(() => { running = false; });
      while (running) {
        users.push(signUp(store, `writer-${users.length}`));
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.deepEqual(await backup.exited, { code: 0, signal: null }, backup.output());
      assert.match(backup.output(), /backup written to .*backup\.sqlite/);
      const copy = openSqliteStore(join(dir, 'backup.sqlite'));
      try {
        const held = users.map((user) => copy.read.account(user) !== null);
        const kept = held.indexOf(false) === -1 ? held.length : held.indexOf(false);
        assert.ok(held.slice(kept).every((one) => !one), `the backup holds a later account without an earlier one: ${held.join(',')}`);
        assert.ok(users.length > 1, 'no write landed while the backup ran');
        assert.notEqual(copy.read.account(seeded), null, 'the backup lost an account committed before it started');
      } finally {
        copy.close();
      }
    } finally {
      store.close();
      cleanup();
    }
  });

  test('a second backup to the same path replaces the first with a complete, newer file', HANG, async () => {
    const { dir, file, cleanup } = dataDir();
    const store = openSqliteStore(file);
    const target = join(dir, 'backup.sqlite');
    try {
      const alice = signUp(store, 'alice');
      assert.equal((await quietly(['backup', target], { MENG_DB: file })).code, 0);
      const first = statSync(target).mtimeMs;
      await new Promise((resolve) => setTimeout(resolve, 20));
      const bob = signUp(store, 'bob');
      assert.equal((await quietly(['backup', target], { MENG_DB: file })).code, 0);
      assert.ok(statSync(target).mtimeMs > first, 'the second backup is not newer');
      assert.deepEqual(readdirSync(dir).sort(), ['backup.sqlite', 'meng.sqlite', 'meng.sqlite-shm', 'meng.sqlite-wal']);
      const copy = openSqliteStore(target);
      try {
        assert.notEqual(copy.read.account(alice), null);
        assert.notEqual(copy.read.account(bob), null, 'the second backup missed a write made after the first');
      } finally {
        copy.close();
      }
    } finally {
      store.close();
      cleanup();
    }
  });

  test('a backup killed halfway does not stop the next one', HANG, async () => {
    const { dir, file, cleanup } = dataDir();
    const store = openSqliteStore(file);
    const target = join(dir, 'backup.sqlite');
    try {
      const user = signUp(store, 'seed');
      seed(store, user, 40_000);
      const cut = meng(['backup', target], { MENG_DB: file });
      while (!existsSync(`${target}.tmp`) && cut.child.exitCode === null) await new Promise((resolve) => setImmediate(resolve));
      cut.child.kill('SIGKILL');
      assert.deepEqual(await cut.exited, { code: null, signal: 'SIGKILL' }, 'the backup finished before the kill: grow the seed');
      assert.equal(existsSync(target), false, 'a killed backup left a file at the target');
      const again = await quietly(['backup', target], { MENG_DB: file });
      assert.equal(again.code, 0, again.lines.join('\n'));
      assert.equal(existsSync(`${target}.tmp`), false);
      const copy = openSqliteStore(target);
      try {
        assert.notEqual(copy.read.account(user), null);
      } finally {
        copy.close();
      }
    } finally {
      store.close();
      cleanup();
    }
  });

  test('restoring by replacing the whole data folder gives a server at exactly the backup point', HANG, async () => {
    const { dir, file, cleanup } = dataDir();
    const backups = dataDir();
    const target = join(backups.dir, 'meng.sqlite');
    try {
      const store = openSqliteStore(file);
      const before = signUp(store, 'before');
      assert.equal((await quietly(['backup', target], { MENG_DB: file })).code, 0);
      const after = signUp(store, 'after');
      store.close();
      for (const name of readdirSync(dir)) rmSync(join(dir, name));
      copyFileSync(target, file);
      const port = await freePort();
      const server = meng(['serve'], env({ MENG_DB: file, MENG_PORT: String(port), ANTHROPIC_API_KEY: undefined }));
      await server.waitFor(/meng listening/);
      assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
      server.child.kill('SIGTERM');
      assert.deepEqual(await server.exited, { code: 0, signal: null }, server.output());
      const restored = openSqliteStore(file);
      try {
        assert.notEqual(restored.read.account(before), null);
        assert.equal(restored.read.account(after), null, 'the restored server holds a write made after the backup');
      } finally {
        restored.close();
      }
    } finally {
      cleanup();
      backups.cleanup();
    }
  });
});

describe('Test 26: stopping the process', () => {
  test('SIGTERM mid-stream: the stream finishes and closes its ledger row, a new lookup gets 503, and the data folder ends with one file', HANG, async () => {
    const { dir, file, cleanup } = dataDir();
    const provider = await heldAnthropic();
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const server = meng(['serve'], env({ MENG_DB: file, MENG_PORT: String(port), ANTHROPIC_BASE_URL: provider.url }));
    try {
      await server.waitFor(/meng listening/);
      const grant = await fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'urn:meng:grant:guest' }) });
      const token = String(((await grant.json()) as { access_token: string }).access_token);
      const lookup = (source = capture()) => fetch(`${base}/v1/lookups`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ capture: source, force: false }),
      });
      const source = capture();
      const streaming = await lookup(source);
      assert.equal(streaming.status, 200);
      const reader = streaming.body!.pipeThrough(new TextDecoderStream()).getReader();
      await provider.requested;
      let seen = '';
      server.child.kill('SIGTERM');
      await server.waitFor(/meng stopping/);
      const refused = await lookup();
      assert.equal(refused.status, 503);
      assert.equal(((await refused.json()) as { error: { code: string } }).error.code, 'shutting_down');
      provider.release();
      for (let next = await reader.read(); !next.done; next = await reader.read()) seen += next.value;
      assert.match(seen, /event: done/, 'the running stream did not finish');
      assert.deepEqual(await server.exited, { code: 0, signal: null }, server.output());
      assert.deepEqual(readdirSync(dir), ['meng.sqlite'], 'the stop left more than the data file');
      const store = openSqliteStore(file);
      try {
        const row = store.write((tx) => tx.ledger.entry(source.id));
        assert.deepEqual({ outcome: row?.outcome, units: row?.units }, { outcome: 'completed', units: 1 });
      } finally {
        store.close();
      }
      const usage = await quietly(['usage'], { MENG_DB: file });
      assert.equal(usage.code, 0);
      assert.match(usage.lines.join('\n'), /^anonymous_pool\tclaude-haiku-5-5\t1\t40\t12\t/m);
    } finally {
      server.child.kill('SIGKILL');
      await provider.close();
      cleanup();
    }
  });

  test('a stream cut by a kill leaves its row reserved, and the next start closes it aborted with its units still charged', HANG, async () => {
    const { file, cleanup } = dataDir();
    const provider = await heldAnthropic();
    const port = await freePort();
    const first = meng(['serve'], env({ MENG_DB: file, MENG_PORT: String(port), ANTHROPIC_BASE_URL: provider.url }));
    let second: Meng | undefined;
    try {
      await first.waitFor(/meng listening/);
      const base = `http://127.0.0.1:${port}`;
      const grant = await fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'urn:meng:grant:guest' }) });
      const token = String(((await grant.json()) as { access_token: string }).access_token);
      const source = capture();
      const streaming = await fetch(`${base}/v1/lookups`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ capture: source, force: false }),
      });
      assert.equal(streaming.status, 200);
      await provider.requested;
      first.child.kill('SIGKILL');
      await first.exited;
      await streaming.body?.cancel().catch(() => {});
      second = meng(['serve'], env({ MENG_DB: file, MENG_PORT: String(await freePort()) }));
      await second.waitFor(/meng listening/);
      assert.match(second.output(), /closed 1 reserved ledger rows/);
      second.child.kill('SIGTERM');
      assert.deepEqual(await second.exited, { code: 0, signal: null }, second.output());
      const store = openSqliteStore(file);
      try {
        const row = store.write((tx) => tx.ledger.entry(source.id));
        assert.deepEqual({ outcome: row?.outcome, units: row?.units }, { outcome: 'aborted', units: 1 });
      } finally {
        store.close();
      }
    } finally {
      first.child.kill('SIGKILL');
      second?.child.kill('SIGKILL');
      await provider.close();
      cleanup();
    }
  });

  test('the drain stops waiting at its cap while a stream is still running', { timeout: 10_000 }, async () => {
    const lane = openLane();
    lane.script = async function* (signal) {
      yield { type: 'text', text: WORD_TEXT[0]! };
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    };
    const abort = new AbortController();
    try {
      const token = await guestToken(lane);
      const streaming = await lane.send('POST', '/v1/lookups', { token, body: { capture: capture(), force: false }, signal: abort.signal });
      assert.equal(streaming.status, 200);
      const reader = streaming.body!.getReader();
      await reader.read();
      const started = Date.now();
      await lane.app.drain(200);
      assert.ok(Date.now() - started < 2_000, `the drain waited ${Date.now() - started} ms past a 200 ms cap`);
    } finally {
      abort.abort();
      lane.store.close();
    }
  });

  test('a SIGTERM that lands while the server is still starting stops it cleanly once it listens', HANG, async () => {
    const { dir, file, cleanup } = dataDir();
    const provider = await heldAnthropic();
    const port = await freePort();
    const first = meng(['serve'], env({ MENG_DB: file, MENG_PORT: String(port), ANTHROPIC_BASE_URL: provider.url }));
    let second: Meng | undefined;
    try {
      await first.waitFor(/meng listening/);
      const base = `http://127.0.0.1:${port}`;
      const grant = await fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'urn:meng:grant:guest' }) });
      const token = String(((await grant.json()) as { access_token: string }).access_token);
      const streaming = await fetch(`${base}/v1/lookups`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ capture: capture(), force: false }),
      });
      assert.equal(streaming.status, 200);
      await provider.requested;
      first.child.kill('SIGKILL');
      await first.exited;
      await streaming.body?.cancel().catch(() => {});
      second = meng(['serve'], env({ MENG_DB: file, MENG_PORT: String(await freePort()) }));
      await second.waitFor(/closed 1 reserved ledger rows/);
      second.child.kill('SIGTERM');
      assert.deepEqual(await second.exited, { code: 0, signal: null }, second.output());
      assert.match(second.output(), /meng stopped/);
      assert.deepEqual(readdirSync(dir), ['meng.sqlite']);
    } finally {
      first.child.kill('SIGKILL');
      second?.child.kill('SIGKILL');
      await provider.close();
      cleanup();
    }
  });

  test('SIGTERM with nothing running stops at once and leaves one file', HANG, async () => {
    const { dir, file, cleanup } = dataDir();
    const port = await freePort();
    const server = meng(['serve'], env({ MENG_DB: file, MENG_PORT: String(port) }));
    try {
      await server.waitFor(/meng listening/);
      const started = Date.now();
      server.child.kill('SIGTERM');
      assert.deepEqual(await server.exited, { code: 0, signal: null }, server.output());
      assert.ok(Date.now() - started < 1_000, `the idle stop took ${Date.now() - started} ms`);
      assert.deepEqual(readdirSync(dir), ['meng.sqlite']);
    } finally {
      server.child.kill('SIGKILL');
      cleanup();
    }
  });
});
