import { AsyncLocalStorage } from 'node:async_hooks';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { AuthDriver, DevicePrefs, DeviceSecrets, DeviceStore, DictionaryPort, PrefsDriver } from '@meng/client/extension';
import { createMeng } from '@meng/client/extension';
import type { Digest, DictionaryEntry, Entity, EntityFamily, RemoteConfig, Rev, Timestamp, WordKey } from '@meng/domain';
import { entityStamp, moveDigest, refOf, revOf } from '@meng/domain';
import type { ProviderAdapter, ProviderEvent } from '@meng/providers';
import { ProviderError, anthropicAdapter } from '@meng/providers';
import type { App, ServerConfig } from '@meng/server';
import { createApp, memoryRateLimiter, parseConfig } from '@meng/server';
import { backupSqlite, openSqliteStore } from '@meng/store-sqlite';
import { openIdbStore } from '@meng/store-idb';
import { FAKE_USAGE, fakeAnswer } from '../fakes/anthropic.ts';
import { fakeGoogle } from '../fakes/google.ts';
import { fakeProvider } from '../fakes/provider.ts';
import { fakeSealer } from '../fakes/sealer.ts';

export interface Steps {
  step<T>(op: string, run: () => Promise<T>, detail?: { subject?: string; faults?: readonly Fault[]; args?: readonly unknown[] }): Promise<T>;
}
export interface Fault { name: string; error(): Error }

const thread = new AsyncLocalStorage<string>();
export const inThread = <T>(name: string, run: () => T): T => thread.run(name, run);
export const threadNow = (): string => thread.getStore() ?? 'main';

export function freeRun(options: { crashAfter?: string | null; before?: (label: string) => Promise<void>; after?: (label: string) => void } = {}): Steps & { crashed: Promise<string>; labels: string[] } {
  let frozen = false;
  let crash: (label: string) => void = () => {};
  const crashed = new Promise<string>((resolve) => { crash = resolve; });
  const labels: string[] = [];
  const never = new Promise<never>(() => {});
  return {
    crashed, labels,
    async step(op, run, detail) {
      const label = `${threadNow()}:${op}`;
      if (frozen) return never;
      await options.before?.(label);
      if (frozen) return never;
      const value = await run();
      if (frozen) return never;
      labels.push(label);
      options.after?.(label);
      if (options.crashAfter === op || options.crashAfter === label || (detail?.subject !== undefined && options.crashAfter === `${op} ${detail.subject}`)) {
        frozen = true;
        crash(label);
        return never;
      }
      return value;
    },
  };
}

export function gatedStore(store: DeviceStore, steps: Steps): DeviceStore {
  const subjectOf = (first: unknown): string | undefined =>
    typeof first === 'string' ? first : typeof first === 'object' && first !== null && 'id' in first && typeof first.id === 'string' ? first.id : undefined;
  const wrap = <N extends object>(name: string, methods: N): N => Object.fromEntries(Object.entries(methods).map(([key, method]) => [
    key, (...args: unknown[]) => steps.step(`${name}.${key}`, () => (method as (...a: unknown[]) => Promise<unknown>).apply(methods, args), { subject: subjectOf(args[0]), args }),
  ])) as N;
  return {
    session: wrap('session', store.session), drafts: wrap('drafts', store.drafts), replica: wrap('replica', store.replica), changes: wrap('changes', store.changes),
    local: wrap('local', store.local), usage: wrap('usage', store.usage), reads: wrap('reads', store.reads),
    onChange: (listener) => store.onChange(listener), close: () => store.close(),
  };
}

export const SEND_FAULTS: readonly Fault[] = [
  { name: 'key_rejected', error: () => new ProviderError('key_rejected', false, 'fault: the provider refused the key') },
  { name: 'unreachable', error: () => new ProviderError('provider_unavailable', false, 'fault: the request never left') },
];
export const STREAM_FAULTS: readonly Fault[] = [{ name: 'broken_stream', error: () => new ProviderError('provider_unavailable', true, 'fault: the stream broke') }];
export const DICTIONARY_FAULTS: readonly Fault[] = [{ name: 'dictionary_down', error: () => new Error('fault: the dictionary source did not answer') }];

export function gatedAdapter(inner: ProviderAdapter, steps: Steps): ProviderAdapter {
  return {
    ...inner,
    async *stream(request, credentials, signal): AsyncIterable<ProviderEvent> {
      const events = inner.stream(request, credentials, signal)[Symbol.asyncIterator]();
      for (let op = 'ai.send'; ; op = 'ai.next') {
        const next = await steps.step(op, () => events.next(), { faults: op === 'ai.send' ? SEND_FAULTS : STREAM_FAULTS });
        if (next.done === true) return;
        yield next.value;
        if (next.value.type === 'end') return;
      }
    },
  };
}
export function inProcessAdapter(): ProviderAdapter & { calls: number } {
  const adapter = {
    ...anthropicAdapter, calls: 0,
    async *stream(request: Parameters<ProviderAdapter['stream']>[0]): AsyncIterable<ProviderEvent> {
      adapter.calls++;
      yield { type: 'text', text: fakeAnswer(request).join('') };
      yield { type: 'end', usage: FAKE_USAGE, stop: 'complete' };
    },
  };
  return adapter;
}

export function fakeDictionary(at: () => Timestamp = () => Date.now() as Timestamp): DictionaryPort & { calls: number } {
  const port = {
    calls: 0,
    lookup: async (word: WordKey): Promise<Omit<DictionaryEntry, 'rev'>> => {
      port.calls++;
      return { wordKey: word, sources: ['google_gtx'], translation: `dịch ${word}`, phonetic: `/${word}/`, senses: [{ pos: 'verb', terms: [`dịch ${word}`] }], definitions: [], fetchedAt: at() };
    },
  };
  return port;
}
export function gatedDictionary(port: DictionaryPort, steps: Steps): DictionaryPort {
  return { lookup: (word, signal) => steps.step('dictionary.lookup', () => port.lookup(word, signal), { subject: word, faults: DICTIONARY_FAULTS }) };
}

export const GUEST_PREFS: DevicePrefs = { backendUrl: 'http://127.0.0.1:9', byok: [{ id: 'anthropic', provider: 'anthropic', model: null }], aiForWords: true, reportUsage: true };
export const QUOTA_PREFS: DevicePrefs = { ...GUEST_PREFS, byok: [] };
export function prefsDriver(prefs: () => DevicePrefs, key: string | null, config: { value: RemoteConfig | null } = { value: null }): PrefsDriver {
  return {
    read: async () => prefs(), byokKey: async () => key,
    config: { read: async () => config.value, write: async (value) => { config.value = value; } },
  };
}
const signedOut = async (): Promise<never> => { throw new Error('the guest flow has no sign-in'); };
export const NO_AUTH: AuthDriver = { authorize: signedOut, secrets: { read: signedOut, write: signedOut, clearGrant: signedOut } };
export function guestSecrets(held: DeviceSecrets = { origin: '', grant: null, guestToken: null }): AuthDriver & { held: DeviceSecrets } {
  return {
    held, authorize: signedOut,
    secrets: {
      read: async () => ({ ...held }),
      write: async (patch) => { Object.assign(held, patch); },
      clearGrant: async (grant) => { if (held.grant?.id === grant) held.grant = null; },
    },
  };
}

export const FETCH_FAULTS: readonly Fault[] = [{ name: 'offline', error: () => new TypeError('fault: fetch failed') }];
export const READ_FAULTS: readonly Fault[] = [{ name: 'cut', error: () => new TypeError('fault: the response body broke') }];
/** `highWaterMark: 0` stops the stream from pulling ahead, so a 'fetch.read' step runs only when the caller reads. */
function gatedBody(response: Response, steps: Steps): Response {
  if (response.body === null) return response;
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await steps.step('fetch.read', () => reader.read(), { faults: READ_FAULTS });
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel: (reason) => reader.cancel(reason),
  }, { highWaterMark: 0 });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export function device(options: {
  factory: IDBFactory; steps: Steps; prefs: () => DevicePrefs; key: string | null;
  adapter: ProviderAdapter; dictionary: DictionaryPort | null; fetch: typeof fetch;
  auth?: AuthDriver; config?: { value: RemoteConfig | null }; now?: () => Timestamp; version?: string;
}): { meng: Meng; createMs: number; opened: () => DeviceStore | null } {
  const { factory, steps } = options;
  let real: DeviceStore | null = null;
  const auth = options.auth ?? guestSecrets();
  const started = performance.now();
  const meng = createMeng({
    store: () => steps.step('store.open', async () => {
      real = await openIdbStore(factory);
      return gatedStore(real, steps);
    }),
    auth,
    prefs: prefsDriver(options.prefs, options.key, options.config),
    dictionary: options.dictionary === null ? null : gatedDictionary(options.dictionary, steps),
    providers: { anthropic: gatedAdapter(options.adapter, steps) },
    fetch: async (input, init) => gatedBody(await steps.step('fetch', () => options.fetch(input, init), {
      subject: new URL(input instanceof Request ? input.url : String(input)).pathname, faults: FETCH_FAULTS,
    }), steps),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.version === undefined ? {} : { version: options.version }),
  });
  return { meng, createMs: performance.now() - started, opened: () => real };
}
export const newFactory = (): IDBFactory => new IDBFactory();

export async function collect(events: AsyncIterable<ClientLookupEvent>): Promise<Array<ClientLookupEvent | { type: 'thrown'; error: string }>> {
  const seen: Array<ClientLookupEvent | { type: 'thrown'; error: string }> = [];
  try {
    for await (const event of events) seen.push(event);
  } catch (error) {
    seen.push({ type: 'thrown', error: error instanceof Error ? error.message : String(error) });
  }
  return seen;
}

export function pinnedServerConfig(origin: string, port: number, file: string, env: Record<string, string> = {}): ServerConfig {
  return parseConfig({
    MENG_PUBLIC_URL: origin, MENG_PORT: String(port), MENG_DB: file, MENG_SIGNING_KEY: 'device-lane-signing-key-not-a-secret-0123456789',
    GOOGLE_CLIENT_ID: 'fake', GOOGLE_CLIENT_SECRET: 'fake', MENG_TRUSTED_PROXY_HOPS: '0', MENG_EXTENSION_IDS: 'abcdefghijklmnopabcdefghijklmnop',
    MENG_MIN_EXTENSION: '1.0.0', MENG_DICTIONARY_OFF: '', ANTHROPIC_API_KEY: 'fake-key', MENG_MODEL: 'claude-haiku-5-5', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    MENG_PROJECT_UNITS_PER_MONTH: '100000', MENG_PERSONAL_UNITS_PER_DAY: '30', MENG_GUEST_UNITS_LIFETIME: '10', MENG_GUEST_POOL_UNITS_PER_DAY: '1000',
    MENG_UNITS_PER_WORD: '1', MENG_UNITS_PER_PASSAGE: '3', MENG_VAULT_BYTES: '268435456',
    ...env,
  });
}

const exits: Array<() => void> = [];
export function atExit(cleanup: () => void): void {
  if (exits.length === 0) {
    process.on('exit', () => { for (const run of exits.splice(0).reverse()) run(); });
    for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) process.on(signal, () => process.exit(code));
  }
  exits.push(cleanup);
}
export function scratchDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  atExit(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export type FrontMode = 'live' | 'html-502' | 'cut' | 'in-progress' | 'already-processed' | 'shutting-down' | 'proxy-504';
export interface TestServer {
  origin: string;
  fetch: typeof fetch;
  app: App;
  requests: string[];
  reached: string[];
  store: ReturnType<typeof openSqliteStore>;
  file: string;
  front(path: string, mode: FrontMode): void;
  providerCalls(): number;
  rotateKey(): void;
  snapshot(): string;
  restore(snapshot: string): void;
  close(): void;
}
const RESTORE_GAP_MS = 60_000;

export function inProcessServer(options: { origin?: string; port?: number; limits?: boolean; env?: Record<string, string> } = {}): TestServer {
  const dir = scratchDir('meng-device-');
  const port = options.port ?? 8787;
  const origin = options.origin ?? `http://127.0.0.1:${port}`;
  const file = join(dir, 'meng.sqlite');
  let store = openSqliteStore(file);
  let floor = 0;
  const clock = { now: () => Math.max(Date.now(), floor) as Timestamp };
  let snapshots = 0;
  const rateLimiter = options.limits === false ? { check: () => true, allows: () => true } : memoryRateLimiter(clock);
  const provider = fakeProvider({ delayMs: 0, log: () => {} });
  let hold: Promise<void> | null = null;
  const held: ProviderAdapter = {
    ...provider,
    async *stream(request, credentials, signal) {
      if (hold !== null) await hold;
      yield* provider.stream(request, credentials, signal);
    },
  };
  let keys = 0;
  const build = (): App => createApp({
    config: pinnedServerConfig(origin, port, file, { ...options.env, ...(keys === 0 ? {} : { MENG_SIGNING_KEY: `device-lane-rotated-signing-key-${keys}-not-a-secret-0123` }) }),
    store, clock, rateLimiter, idp: fakeGoogle(), providers: { anthropic: held }, held: options.env?.MENG_KMS_KEY === undefined ? undefined : { sealer: fakeSealer(), providers: {} },
  });
  let inner = build();
  const modes = new Map<string, FrontMode>();
  const requests: string[] = [];
  const reached: string[] = [];
  const pass = (request: Request, peer: string): Promise<Response> => {
    reached.push(`${request.method} ${new URL(request.url).pathname}`);
    return inner.fetch(request, peer);
  };
  const app: App = {
    async fetch(request, peer) {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      switch (modes.get(path) ?? 'live') {
        case 'live': return pass(request, peer);
        case 'html-502': return new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', { status: 502, headers: { 'content-type': 'text/html' } });
        case 'cut': return cutAfterFirstChunk(await pass(request, peer));
        case 'in-progress': {
          let release = (): void => {};
          hold = new Promise((resolve) => { release = resolve; });
          const running = await pass(request.clone(), peer);
          const answer = await pass(request, peer);
          release();
          hold = null;
          void running.text().catch(() => {});
          return answer;
        }
        case 'already-processed':
          await (await pass(request.clone(), peer)).text();
          return pass(request, peer);
        case 'shutting-down':
          await inner.drain(0);
          return pass(request, peer);
        case 'proxy-504': {
          const behind = await pass(request, peer);
          void behind.text().catch(() => {});
          return new Response('<html><body><h1>504 Gateway Time-out</h1></body></html>', { status: 504, headers: { 'content-type': 'text/html' } });
        }
      }
    },
    drain: (timeoutMs) => inner.drain(timeoutMs),
    flushActivity: () => inner.flushActivity(),
  };
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    store.close();
  };
  atExit(close);
  return {
    origin, app, requests, reached, file, close,
    get store() { return store; },
    fetch: async (input, init) => app.fetch(new Request(input, init), '127.0.0.1'),
    front: (path, mode) => { modes.set(path, mode); },
    providerCalls: () => provider.requests.length,
    rotateKey: () => {
      keys++;
      inner = build();
    },
    snapshot: () => {
      const target = join(dir, `snapshot-${++snapshots}.sqlite`);
      backupSqlite(file, target);
      return target;
    },
    restore: (snapshot) => {
      store.close();
      copyFileSync(snapshot, file);
      for (const suffix of ['-wal', '-shm']) rmSync(`${file}${suffix}`, { force: true });
      store = openSqliteStore(file);
      floor = Math.max(floor, Date.now()) + RESTORE_GAP_MS;
      inner = build();
    },
  };
}
function cutAfterFirstChunk(response: Response): Response {
  if (response.body === null) return response;
  const reader = response.body.getReader();
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (sent) {
        controller.close();
        void reader.cancel().catch(() => {});
        return;
      }
      sent = true;
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel: (reason) => reader.cancel(reason),
  }, { highWaterMark: 0 });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export interface ReplicaPrint { highest: Rev; digests: Record<EntityFamily, Digest> }
export function replicaFingerprint(dump: Record<string, Array<{ key: IDBValidKey; value: unknown }>>): { stored: ReplicaPrint | null; recomputed: ReplicaPrint; rows: number } {
  const recomputed: ReplicaPrint = { highest: 0 as Rev, digests: { lookup: 0 as Digest, word: 0 as Digest, dictionary: 0 as Digest, ignore: 0 as Digest } };
  const held = (dump.meta ?? []).find(({ key }) => key === 'replica')?.value as (ReplicaPrint & { gen?: number }) | undefined;
  let rows = 0;
  for (const name of ['lookups', 'words', 'dictionary', 'ignore']) {
    for (const { value } of dump[name] ?? []) {
      const { entity, gen } = value as { entity: Entity; gen: number };
      if (gen !== (held?.gen ?? 0)) continue;
      const ref = refOf(entity);
      recomputed.digests[ref.family] = moveDigest(recomputed.digests[ref.family], null, entityStamp(ref, revOf(entity)));
      if (revOf(entity) > recomputed.highest) recomputed.highest = revOf(entity);
      rows++;
    }
  }
  return { stored: held === undefined ? null : { highest: held.highest, digests: held.digests }, recomputed, rows };
}
