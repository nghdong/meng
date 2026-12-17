import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Store } from '@meng/core';
import type { Capture, DictionaryEntry, IgnoreRule, Lookup, LookupId, PageRef, Rev, Timestamp, UserId } from '@meng/domain';
import { captureOf, deriveKeys, lemmaKey, newLookupId, wordKey } from '@meng/domain';
import type { ProviderAdapter, ProviderEvent } from '@meng/providers';
import { anthropicAdapter } from '@meng/providers';
import type { App, IdentityProvider, ServerConfig, WebFiles } from '@meng/server';
import { createApp, memoryRateLimiter, parseConfig } from '@meng/server';
import { openSqliteStore } from '@meng/store-sqlite';

export const T0 = Date.UTC(2026, 10, 22, 10, 0, 0);
export const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
export const REDIRECT = `https://${EXTENSION_ID}.chromiumapp.org/cb`;
export const PEER = '198.51.100.7';
export const WORD_TEXT = ['Nghĩa: chạy\n', 'Từ gốc: run\n', 'Giải thích: quá khứ của "run".\n', 'Dịch câu: Con chó chạy về nhà.'];

export function env(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    MENG_PUBLIC_URL: 'https://meng.test', MENG_SIGNING_KEY: 'k'.repeat(40), GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret',
    MENG_TRUSTED_PROXY_HOPS: '0', MENG_EXTENSION_IDS: EXTENSION_ID, ANTHROPIC_API_KEY: 'test-key', MENG_PROJECT_UNITS_PER_MONTH: '100000',
    MENG_GUEST_UNITS_LIFETIME: '1000', MENG_GUEST_POOL_UNITS_PER_DAY: '100000', MENG_PERSONAL_UNITS_PER_DAY: '1000', ...extra,
  };
}

export const fakeGoogle: IdentityProvider = {
  authorizeUrl: ({ state, redirectUri, loginHint }) => `https://idp.test/authorize?${new URLSearchParams({ state, redirect_uri: redirectUri, login_hint: loginHint ?? '' })}`,
  identify: async ({ code }) => ({ identity: { provider: 'google', subject: code }, email: `${code}@example.com` }),
};

export interface Lane {
  app: App; config: ServerConfig; store: Store; now: number; calls: number; file: string;
  script: (signal: AbortSignal) => AsyncIterable<ProviderEvent>;
  send(method: string, path: string, options?: { token?: string; cookie?: string; body?: unknown; raw?: string; headers?: Record<string, string>; peer?: string; signal?: AbortSignal }): Promise<Response>;
}
export async function* answer(): AsyncIterable<ProviderEvent> {
  for (const text of WORD_TEXT) yield { type: 'text', text };
  yield { type: 'end', usage: { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 }, stop: 'complete' };
}

export function openLane(extra: Record<string, string | undefined> = {}, web?: WebFiles): Lane {
  const file = join(mkdtempSync(join(tmpdir(), 'meng-server-')), 'meng.sqlite');
  const config = parseConfig(env({ MENG_DB: file, ...extra }));
  const store = openSqliteStore(config.dbFile);
  const clock = { now: () => lane.now as Timestamp };
  const provider: ProviderAdapter = {
    ...anthropicAdapter,
    stream: (_request, _credentials, signal) => {
      lane.calls++;
      return lane.script(signal);
    },
  };
  const app = createApp({ config, store, providers: { anthropic: provider }, clock, rateLimiter: memoryRateLimiter(clock), idp: fakeGoogle, web });
  const lane: Lane = {
    app, config, store, now: T0, calls: 0, file, script: answer,
    send(method, path, options = {}) {
      const headers = new Headers(options.headers);
      if (options.token !== undefined) headers.set('authorization', `Bearer ${options.token}`);
      if (options.cookie !== undefined) headers.set('cookie', `__Host-meng=${options.cookie}`);
      const body = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
      if (body !== undefined) headers.set('content-type', 'application/json');
      return app.fetch(new Request(`https://meng.test${path}`, { method, headers, body, signal: options.signal }), options.peer ?? PEER);
    },
  };
  return lane;
}

export async function json(response: Response): Promise<{ status: number; body: Record<string, unknown> }> {
  const text = await response.text();
  return { status: response.status, body: text === '' ? {} : JSON.parse(text) as Record<string, unknown> };
}
export async function codeOf(response: Promise<Response>): Promise<string> {
  const { body } = await json(await response);
  return String((body.error as { code?: string } | undefined)?.code ?? 'ok');
}

export async function guestToken(lane: Lane, peer = PEER): Promise<string> {
  const { body } = await json(await lane.send('POST', '/oauth/token', { body: { grant_type: 'urn:meng:grant:guest' }, peer }));
  return String(body.access_token);
}

export async function authorizationCode(lane: Lane, subject: string): Promise<{ code: string; verifier: string }> {
  const verifier = 'v'.repeat(43) + subject;
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authorize = await lane.send('GET', `/oauth/authorize?${new URLSearchParams({ client: 'extension', redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'st' })}`);
  if (authorize.status !== 302) throw new Error(`authorize answered ${authorize.status}: ${await authorize.text()}`);
  const state = new URL(authorize.headers.get('location') ?? '').searchParams.get('state') ?? '';
  const callback = await lane.send('GET', `/oauth/idp/google/callback?${new URLSearchParams({ state, code: subject })}`);
  const back = new URL(callback.headers.get('location') ?? '');
  if (back.searchParams.get('state') !== 'st') throw new Error('the callback lost the client state');
  return { code: back.searchParams.get('code') ?? '', verifier };
}

export async function signIn(lane: Lane, subject: string): Promise<{ access: string; secret: string; grant: string; user: string }> {
  const { code, verifier } = await authorizationCode(lane, subject);
  const { body } = await json(await lane.send('POST', '/oauth/token', { body: { grant_type: 'authorization_code', code, code_verifier: verifier } }));
  return { access: String(body.access_token), secret: String(body.refresh_token), grant: String(body.grant), user: String(body.user) };
}

export function setCookie(response: Response, name: string): string | null {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const at = pair.indexOf('=');
    if (pair.slice(0, at) === name) return pair.slice(at + 1);
  }
  return null;
}
export const ORIGIN = 'https://meng.test';
export async function webAuthorize(lane: Lane): Promise<{ state: string; nonce: string }> {
  const authorize = await lane.send('GET', '/oauth/authorize?client=web');
  if (authorize.status !== 302) throw new Error(`authorize answered ${authorize.status}: ${await authorize.text()}`);
  return { state: new URL(authorize.headers.get('location') ?? '').searchParams.get('state') ?? '', nonce: setCookie(authorize, '__Host-meng-login') ?? '' };
}
export const webCallback = (lane: Lane, state: string, nonce: string | null, subject: string | null): Promise<Response> =>
  lane.send('GET', `/oauth/idp/google/callback?${new URLSearchParams({ state, ...(subject === null ? {} : { code: subject }) })}`, { headers: nonce === null ? {} : { cookie: `__Host-meng-login=${nonce}` } });
export async function webSignIn(lane: Lane, subject: string): Promise<string> {
  const { state, nonce } = await webAuthorize(lane);
  const callback = await webCallback(lane, state, nonce, subject);
  const secret = setCookie(callback, '__Host-meng');
  if (callback.status !== 302 || secret === null) throw new Error(`callback answered ${callback.status}: ${await callback.text()}`);
  return secret;
}

let rev = 0;
export function lookupOf(text: string, options: { lemma?: string | null; hidden?: boolean; page?: PageRef; meaning?: string } = {}): Lookup {
  const serial = ++rev;
  const at = (T0 + serial) as Timestamp;
  const base = {
    id: newLookupId(at), capturedAt: at, committedAt: at, text, context: { sentence: `The dog ${text} home.`, paragraph: `The dog ${text} home.`, before: 'The dog ', after: ' home.' },
    page: options.page ?? { kind: 'web', url: 'https://example.com/a', title: 'A' }, anchor: null, aiError: null, receipt: null, reusedFrom: null,
    rev: serial as Rev, hidden: options.hidden ?? false,
  } as const;
  if (options.lemma === null) return { ...base, mode: 'passage', lemma: null, answer: null };
  const lemma = lemmaKey(options.lemma ?? text);
  return { ...base, mode: 'word', lemma, answer: options.meaning === undefined ? null : { kind: 'word', contract: 'word@1', meaning: options.meaning, lemma, sections: [] } };
}
export const ruleOf = (n: number): IgnoreRule => ({ scope: 'host', value: `h${String(n).padStart(7, '0')}.example`, subdomains: false, ignored: n % 2 === 0, rev: ++rev as Rev });
export const dictionaryOf = (form: string, translation: string): DictionaryEntry => ({
  wordKey: wordKey(form), rev: ++rev as Rev, sources: ['google_gtx'], translation, phonetic: null, senses: [], definitions: [], fetchedAt: T0 as Timestamp,
});
export function putEntities(store: Store, user: UserId, entities: Array<Lookup | IgnoreRule | DictionaryEntry>): void {
  for (let start = 0; start < entities.length; start += 1000) {
    store.write((tx) => {
      const vault = tx.vault(user);
      for (const entity of entities.slice(start, start + 1000)) {
        if ('wordKey' in entity) vault.putDictionary(entity);
        else if ('scope' in entity) vault.putIgnoreRule(entity);
        else vault.putLookup(entity, { keys: deriveKeys(captureOf(entity)), raw: null, keptAt: entity.capturedAt });
      }
    });
  }
}

let serial = 0;
export function capture(text = 'ran'): Capture {
  serial++;
  return {
    id: `0190a0b0-0000-7000-8000-${String(serial).padStart(12, '0')}` as LookupId, text,
    context: { sentence: `The dog ${text} home.`, paragraph: `The dog ${text} home.`, before: 'The dog ', after: ' home.' },
    page: { kind: 'web', url: 'https://example.com/a', title: 'A' }, anchor: null, capturedAt: T0 as Timestamp,
  };
}
export async function events(response: Response): Promise<{ names: string[]; last: Record<string, unknown> }> {
  const text = await response.text();
  const blocks = text.split('\n\n').filter((block) => block.startsWith('event:'));
  const names = blocks.map((block) => /^event: (\S+)/.exec(block)?.[1] ?? '');
  const data = /\ndata: (.*)$/m.exec(blocks.at(-1) ?? '')?.[1] ?? '{}';
  return { names, last: JSON.parse(data) as Record<string, unknown> };
}
