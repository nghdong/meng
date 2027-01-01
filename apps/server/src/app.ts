import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import type { Clock, ExplainPort, LookupDeps, Store } from '@meng/core';
import { createVault, pullPage, runLookup, translateSentence } from '@meng/core';
import { closeStale, recordGuestUsage } from '@meng/core/billing';
import { quotaKeyOf } from '@meng/core/accounts';
import { adminReportDetailOf, adminReportOf, fileReport, keptSince, senderOf, withdrawReport } from '@meng/core/reports';
import type { ReportSummary, StoredReport } from '@meng/core/reports';
import type { ActivityReads } from '@meng/core/activity';
import { ActivityCounter, dayPeriod, daysOf, monthPeriod, periodsOf, weekPeriod } from '@meng/core/activity';
import { adminOverview, adminWindow } from '@meng/core/admin';
import type { Grant } from '@meng/core/accounts';
import { resumeGroup, stopGroup } from '@meng/core/group';
import type { GrantId, GroupId, GuestId, Json, LookupEvent, MengError, ProviderId, Receipt, RemoteConfig, ReportId, Session, Timestamp, UserId } from '@meng/domain';
import { GROUP_FEATURE, HELD_KEY_FEATURE, SAY_FEATURE, TRANSLATION_FEATURE } from '@meng/domain';
import { CURRENT } from '@meng/prompt';
import type { ProviderAdapter } from '@meng/providers';
import { ANTHROPIC_API_URL, anthropicAdapter, anthropicAt, explain, googleAdapter } from '@meng/providers';
import { backupSqlite, openSqliteStore } from '@meng/store-sqlite';
import type { RouteName, Routes, TokenResponse } from '@meng/wire';
import { BATCH, encodeEvent, parseRequest, writeError, writeResponse } from '@meng/wire';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { OutageTeller } from './alarm.ts';
import { LookupAlarm, cloudLogTeller } from './alarm.ts';
import type { ServerConfig } from './config.ts';
import { ENV, parseConfig } from './config.ts';
import type { GroupRoutes } from './group.ts';
import { groupRoutes } from './group.ts';
import { guestNetworks } from './guests.ts';
import type { HeldParts, HeldRoutes } from './held.ts';
import { checkSealer, heldLane, heldRoutes } from './held.ts';
import { kmsSealer } from './kms.ts';
import { listen } from './node.ts';
import type { AgentLogin } from './agent.ts';
import { agentRoutes } from './agent.ts';
import type { IdentityProvider } from './oauth.ts';
import { ACCESS_TOKEN_MS, AUTHORIZE_QUERY_MAX, GRANT_IDLE_MS, OneTimeCodes, googleIdp, hashSecret, isSecret, newSecret, randomCode, s256, signToken, verifyToken } from './oauth.ts';
import { OAUTH_PAGE_CSP, bridgePage, farewellPage, pageLocaleOf } from './oauth-pages.ts';
import type { PageLocale } from './oauth-pages.ts';
import type { WebFiles } from './web.ts';
import { loadWebFiles } from './web.ts';

export type { IdentityProvider } from './oauth.ts';
export { googleIdp } from './oauth.ts';
export { listen } from './node.ts';
export type { WebFiles } from './web.ts';
export { loadWebFiles } from './web.ts';
export type { LookupOutage, LookupProblem, OutageTeller } from './alarm.ts';
export { LookupAlarm, cloudLogTeller } from './alarm.ts';
export type { HeldParts } from './held.ts';
export { checkSealer } from './held.ts';
export { kmsSealer, sealedForBytes } from './kms.ts';

export interface ServerDeps {
  config: ServerConfig; store: Store; providers: Partial<Record<ProviderId, ProviderAdapter>>; clock: Clock; rateLimiter: RateLimiter; idp: IdentityProvider;
  web?: WebFiles;
  /** Required when `config.held` is set. */
  held?: HeldParts;
  alarm?: LookupAlarm;
}

export const RATE_LIMITS = {
  /** By address, which a whole class shares when its students open an invite in the same minute, each with about ten requests until they are signed in. */
  anonymous: { per: 'minute', max: 600 },
  /** By address, for the two authorize steps, which keep each sign-in in memory until it ends. A class signs in within the same minute. */
  sign_in: { per: 'minute', max: 120 },
  guest_grant: { per: 'hour', max: 60 },
  /** By address, for the calls an AI's own servers make before they hold a token: many users share a few of those addresses. */
  agent: { per: 'minute', max: 600 },
  lookup: { per: 'minute', max: 20 },
  write: { per: 'minute', max: 60 },
  read: { per: 'minute', max: 120 },
  search: { per: 'minute', max: 20 },
  usage: { per: 'minute', max: 30 },
  report: { per: 'hour', max: 20 },
  report_bytes: { per: 'hour', max: 64 * 1024 * 1024 },
  /** Sending a key asks its vendor whether it works, so nobody may use Meng to try out keys they found. */
  held_key: { per: 'hour', max: 5 },
  held_key_address: { per: 'day', max: 20 },
} as const;
export type RateBucket = keyof typeof RATE_LIMITS;
/** `check` spends `amount` (1 by default) and says whether the bucket still holds; `allows` only looks. */
export interface RateLimiter { check(bucket: RateBucket, key: string, amount?: number): boolean; allows(bucket: RateBucket, key: string): boolean }
const PERIOD_MS = { minute: 60_000, hour: 3_600_000, day: 86_400_000 } as const;
const windowEnd = (bucket: RateBucket, now: number): Timestamp => {
  const period = PERIOD_MS[RATE_LIMITS[bucket].per];
  return ((Math.floor(now / period) + 1) * period) as Timestamp;
};
export function memoryRateLimiter(clock: Clock): RateLimiter {
  const counts = new Map<RateBucket, { window: number; keys: Map<string, number> }>();
  const keysOf = (bucket: RateBucket): Map<string, number> => {
    const window = windowEnd(bucket, clock.now());
    let current = counts.get(bucket);
    if (current === undefined || current.window !== window) counts.set(bucket, current = { window, keys: new Map() });
    return current.keys;
  };
  return {
    check(bucket, key, amount = 1) {
      const keys = keysOf(bucket);
      const used = (keys.get(key) ?? 0) + amount;
      keys.set(key, used);
      return used <= RATE_LIMITS[bucket].max;
    },
    allows: (bucket, key) => (keysOf(bucket).get(key) ?? 0) < RATE_LIMITS[bucket].max,
  };
}

export interface App {
  fetch(request: Request, peer: string): Promise<Response>;
  drain(timeoutMs: number): Promise<void>;
  /** Writes how many more people were seen since the last call, see `ActivityCounter`. */
  flushActivity(): void;
}

/** `live`: the route also reads the grant, so a session revoked in the webapp cannot use it for what is left of its access token. */
type RouteSpec = { method: 'GET' | 'POST' | 'DELETE'; path: string; bucket: (query: URLSearchParams, body: unknown) => RateBucket } & (
  | { access: 'public'; serve: (call: PublicCall) => Promise<Response> }
  | { access: 'session' | 'session_by_address'; takes: 'user' | 'guest' | 'both'; admin?: true; live?: true; alsoByAddress?: RateBucket; serve: ((call: Call) => Promise<Response>) | null }
);
interface PublicCall { request: Request; query: URLSearchParams; body: unknown }
/** `address`: see `clientAddress`. */
interface Call extends PublicCall { session: Session; address: string }
const read = () => 'read' as const;
const readOrSearch = (query: URLSearchParams): RateBucket => (query.has('search') ? 'search' : 'read');

export function createApp(deps: ServerDeps): App {
  const { config, store, clock } = deps;
  const lookups = lookupDepsOf(deps);
  const networkOf = guestNetworks(clock, config.project?.guestNetworkPercent ?? 100);
  const held = config.held === null || deps.held === undefined ? null : heldRoutes(config.held, deps.held, store, clock, config.signingKey);
  const heldKeys = (): HeldRoutes => {
    if (held === null) throw error('not_found', 'this server holds no keys');
    return held;
  };
  const grouping = config.held === null || held === null ? null : groupRoutes(config.held, store, clock);
  const groups = (): GroupRoutes => {
    if (grouping === null) throw error('not_found', 'this server has no groups');
    return grouping;
  };
  const web: WebFiles = deps.web ?? new Map();
  const running = new Set<Promise<void>>();
  let draining = false;
  let counter: ActivityCounter | null = null;
  let forgotOn = '';
  const activity = (): ActivityCounter => (counter ??= countingFrom(store, config.signingKey, clock.now()));
  const logins = new OneTimeCodes<
    { client: 'extension'; redirectUri: string; challenge: string; state: string | null; ui: PageLocale | null } | { client: 'web' } | { client: 'mcp'; agent: AgentLogin }
  >(LOGIN_MS);
  const codes = new OneTimeCodes<{ user: UserId; challenge: string }>(60_000);
  const callbackUrl = `${config.publicUrl}/oauth/idp/google/callback`;
  const publicHost = new URL(config.publicUrl).host;

  /** Holds `drain` back until the returned function is called. */
  const busy = (): (() => void) => {
    let finish = () => {};
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    running.add(finished);
    void finished.then(() => running.delete(finished));
    return finish;
  };
  async function streamLookup({ session, request, body, address }: Call): Promise<Response> {
    if (draining) throw error('shutting_down', 'the server is stopping');
    const { capture, force, save } = body as Routes['POST /v1/lookups']['request'];
    let opened = () => {};
    const gateOpen = new Promise<void>((resolve) => { opened = resolve; });
    const { explain: port, held: lane } = lookups;
    const deps: LookupDeps = {
      ...lookups, network: networkOf(address), explain: port === null ? null : (call) => { opened(); return port(call); },
      held: lane === null || lane === undefined ? null : { ...lane, explain: (call) => { opened(); return lane.explain(call); } },
    };
    const finish = busy();
    const events = runLookup(deps, session, capture, { force, save, signal: request.signal })[Symbol.asyncIterator]();
    const first = events.next();
    try {
      await Promise.race([first, gateOpen]);
    } catch (thrown) {
      finish();
      throw thrown;
    }
    const encoder = new TextEncoder();
    let open = true;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (text: string) => { if (open) controller.enqueue(encoder.encode(text)); };
        send(': ping\n\n');
        const ping = setInterval(() => send(': ping\n\n'), 15_000);
        void (async () => {
          try {
            for (let next = await first; !next.done; next = await events.next()) {
              send(encodeEvent(next.value));
              if (next.value.type === 'done' && next.value.outcome.kind !== 'unanswered') activity().see(principalKey(session), 'lookup', clock.now());
            }
          } catch (thrown) {
            console.error(`lookup stream failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
          } finally {
            clearInterval(ping);
            if (open) controller.close();
            open = false;
            finish();
          }
        })();
      },
      cancel() { open = false; },
    });
    return new Response(stream, {
      status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' },
    });
  }

  /** The admin routes answer only a webapp session of an account whose verified email `MENG_ADMIN_EMAILS` lists; any other session gets `not_found`
   *  before its input is read, so a malformed query tells it nothing more. */
  const isAdmin = (session: Session): boolean => {
    const email = session.principal.kind === 'user' && session.client === 'web' ? store.read.account(session.principal.user)?.email?.toLowerCase() ?? null : null;
    return email !== null && config.admins.includes(email);
  };
  const asAdmin = (session: Session): void => {
    if (!isAdmin(session)) throw error('not_found', 'no such route');
  };

  const stillLive = ({ grant: id }: Session): void => {
    const grant = id === null ? null : store.read.grant(id);
    if (grant === null || !isLive(grant, clock.now())) throw error('session_expired', 'this sign-in is no longer valid: sign in again');
  };

  const ROUTES: Record<RouteName, RouteSpec> = {
    'POST /v1/lookups': { method: 'POST', path: '/v1/lookups', access: 'session', takes: 'both', bucket: () => 'lookup', serve: streamLookup },
    'POST /v1/translations': {
      method: 'POST', path: '/v1/translations', access: 'session', takes: 'both', bucket: () => 'lookup',
      async serve({ session, request, body, address }) {
        if (draining) throw error('shutting_down', 'the server is stopping');
        const finish = busy();
        try {
          return json('POST /v1/translations', await translateSentence({ ...lookups, network: networkOf(address) }, session, body as Routes['POST /v1/translations']['request'], request.signal));
        } finally {
          finish();
        }
      },
    },
    'POST /v1/drafts': {
      method: 'POST', path: '/v1/drafts', access: 'session', takes: 'user', bucket: () => 'write',
      async serve({ session, body }) {
        const { drafts } = body as Routes['POST /v1/drafts']['request'];
        return json('POST /v1/drafts', createVault(store, { owner: userOf(session), actor: session.actor }, clock, lookups).commitDrafts(drafts));
      },
    },
    'POST /v1/usage': {
      method: 'POST', path: '/v1/usage', access: 'session_by_address', takes: 'guest', bucket: () => 'usage',
      serve: async ({ body }) => {
        const { entries } = body as Routes['POST /v1/usage']['request'];
        store.write((tx) => recordGuestUsage(tx.ledger, entries, lookups.knownModels, clock.now()));
        return empty();
      },
    },
    'POST /v1/changes': {
      method: 'POST', path: '/v1/changes', access: 'session', takes: 'user', bucket: () => 'write',
      async serve({ session, body }) {
        const { changes } = body as Routes['POST /v1/changes']['request'];
        return json('POST /v1/changes', createVault(store, { owner: userOf(session), actor: session.actor }, clock, lookups).append(changes));
      },
    },
    'GET /v1/sync': {
      method: 'GET', path: '/v1/sync', access: 'session', takes: 'user', bucket: read,
      async serve({ session, body }) {
        const { cursor, limit } = body as Routes['GET /v1/sync']['request'];
        return json('GET /v1/sync', pullPage(store.read, userOf(session), cursor, limit));
      },
    },
    'GET /v1/words': {
      method: 'GET', path: '/v1/words', access: 'session', takes: 'user', bucket: readOrSearch,
      serve: async ({ session, body }) => json('GET /v1/words', await store.read.library(userOf(session)).words(body as Routes['GET /v1/words']['request'])),
    },
    'GET /v1/words/{lemma}': {
      method: 'GET', path: '/v1/words/:lemma', access: 'session', takes: 'user', bucket: read,
      async serve({ session, body }) {
        const { lemma } = body as Routes['GET /v1/words/{lemma}']['request'];
        const detail = await store.read.library(userOf(session)).word(lemma);
        if (detail === null) throw error('not_found', 'no lookup of this word');
        return json('GET /v1/words/{lemma}', detail);
      },
    },
    'GET /v1/lookups': {
      method: 'GET', path: '/v1/lookups', access: 'session', takes: 'user', bucket: readOrSearch,
      serve: async ({ session, body }) => json('GET /v1/lookups', await store.read.library(userOf(session)).lookups(body as Routes['GET /v1/lookups']['request'])),
    },
    'GET /v1/ignore-rules': {
      method: 'GET', path: '/v1/ignore-rules', access: 'session', takes: 'user', bucket: read,
      serve: async ({ session, body }) => json('GET /v1/ignore-rules', await store.read.library(userOf(session)).ignoreRules(body as Routes['GET /v1/ignore-rules']['request'])),
    },
    'GET /v1/vault/export': {
      method: 'GET', path: '/v1/vault/export', access: 'session', takes: 'user', bucket: read,
      async serve({ session, body }) {
        const { cursor } = body as Routes['GET /v1/vault/export']['request'];
        return json('GET /v1/vault/export', store.read.exportPage(userOf(session), cursor, BATCH.page));
      },
    },
    'POST /v1/vault/import': {
      method: 'POST', path: '/v1/vault/import', access: 'session', takes: 'user', bucket: () => 'write',
      async serve({ session, body }) {
        const { entities } = body as Routes['POST /v1/vault/import']['request'];
        return json('POST /v1/vault/import', createVault(store, { owner: userOf(session), actor: session.actor }, clock, lookups).importEntities(entities));
      },
    },
    'GET /v1/me': {
      method: 'GET', path: '/v1/me', access: 'session', takes: 'both', bucket: read,
      async serve({ session }) {
        const { principal } = session;
        const quota = config.project?.quota ?? null;
        const funds = quota === null ? [] : store.read.funds(principal.kind === 'guest' ? principal : { kind: 'user', quota: principal.quota }, quota, clock.now());
        const email = principal.kind === 'user' ? store.read.account(principal.user)?.email ?? null : null;
        return json('GET /v1/me', { principal: principal.kind === 'guest' ? { kind: 'guest' } : { kind: 'user', email, ...(isAdmin(session) ? { admin: true } : {}) }, funds });
      },
    },
    'POST /v1/me/delete': {
      method: 'POST', path: '/v1/me/delete', access: 'session', takes: 'user', bucket: () => 'write',
      async serve({ session }) {
        const user = userOf(session);
        store.write((tx) => tx.accounts.deleteUser(user));
        return empty();
      },
    },
    'GET /v1/grants': {
      method: 'GET', path: '/v1/grants', access: 'session', takes: 'user', bucket: read,
      async serve({ session }) {
        const now = clock.now();
        const live = store.read.grants(userOf(session)).filter((grant) => isLive(grant, now));
        return json('GET /v1/grants', live.map(({ id, client, agent, createdAt, lastUsedAt }) => ({
          id, client, agent: agent === null ? null : { name: agent.name, host: agent.host }, createdAt, lastUsedAt, current: id === session.grant,
        })));
      },
    },
    'DELETE /v1/grants/{id}': {
      method: 'DELETE', path: '/v1/grants/:id', access: 'session', takes: 'user', bucket: () => 'write',
      async serve({ session, body }) {
        const user = userOf(session);
        const { id } = body as Routes['DELETE /v1/grants/{id}']['request'];
        store.write((tx) => {
          if (tx.accounts.grant(id)?.user !== user) throw error('not_found', 'no such sign-in on this account');
          tx.accounts.revokeGrant(id, clock.now());
        });
        return empty();
      },
    },
    'GET /v1/held-key': {
      method: 'GET', path: '/v1/held-key', access: 'session', takes: 'user', live: true, bucket: read,
      serve: async ({ session }) => json('GET /v1/held-key', heldKeys().status(userOf(session))),
    },
    'POST /v1/held-key': {
      method: 'POST', path: '/v1/held-key', access: 'session', takes: 'user', live: true, bucket: () => 'held_key', alsoByAddress: 'held_key_address',
      serve: async ({ session, body }) => json('POST /v1/held-key', await heldKeys().deposit(userOf(session), body as Routes['POST /v1/held-key']['request'], () => stillLive(session))),
    },
    'POST /v1/held-key/change': {
      method: 'POST', path: '/v1/held-key/change', access: 'session', takes: 'user', live: true, bucket: () => 'write',
      serve: async ({ session, body }) => json('POST /v1/held-key/change', heldKeys().change(userOf(session), body as Routes['POST /v1/held-key/change']['request'])),
    },
    'DELETE /v1/held-key': {
      method: 'DELETE', path: '/v1/held-key', access: 'session', takes: 'user', live: true, bucket: () => 'write',
      serve: async ({ session }) => json('DELETE /v1/held-key', heldKeys().delete(userOf(session))),
    },
    'GET /v1/group': {
      method: 'GET', path: '/v1/group', access: 'session', takes: 'user', live: true, bucket: read,
      serve: async ({ session }) => json('GET /v1/group', groups().status(userOf(session))),
    },
    'POST /v1/group': {
      method: 'POST', path: '/v1/group', access: 'session', takes: 'user', live: true, bucket: () => 'write',
      serve: async ({ session, body }) => json('POST /v1/group', groups().create(userOf(session), body as Routes['POST /v1/group']['request'])),
    },
    'DELETE /v1/group': {
      method: 'DELETE', path: '/v1/group', access: 'session', takes: 'user', live: true, bucket: () => 'write',
      serve: async ({ session }) => json('DELETE /v1/group', groups().delete(userOf(session))),
    },
    'POST /v1/group/change': {
      method: 'POST', path: '/v1/group/change', access: 'session', takes: 'user', live: true, bucket: () => 'write',
      serve: async ({ session, body }) => json('POST /v1/group/change', groups().change(userOf(session), body as Routes['POST /v1/group/change']['request'])),
    },
    'POST /v1/group/invite': {
      method: 'POST', path: '/v1/group/invite', access: 'session', takes: 'user', live: true, bucket: () => 'write',
      serve: async ({ session }) => json('POST /v1/group/invite', groups().renew(userOf(session))),
    },
    'POST /v1/group/remove': {
      method: 'POST', path: '/v1/group/remove', access: 'session', takes: 'user', live: true, bucket: () => 'write',
      serve: async ({ session, body }) => json('POST /v1/group/remove', groups().remove(userOf(session), (body as Routes['POST /v1/group/remove']['request']).member)),
    },
    'POST /v1/group/join': {
      method: 'POST', path: '/v1/group/join', access: 'session', takes: 'user', live: true, bucket: () => 'write',
      serve: async ({ session, body }) => json('POST /v1/group/join', groups().join(userOf(session), body as Routes['POST /v1/group/join']['request'])),
    },
    'POST /v1/group/leave': {
      method: 'POST', path: '/v1/group/leave', access: 'session', takes: 'user', live: true, bucket: () => 'write',
      serve: async ({ session }) => json('POST /v1/group/leave', groups().leave(userOf(session))),
    },
    'POST /v1/group/use': {
      method: 'POST', path: '/v1/group/use', access: 'session', takes: 'user', live: true, bucket: () => 'write',
      serve: async ({ session, body }) => json('POST /v1/group/use', groups().use(userOf(session), (body as Routes['POST /v1/group/use']['request']).uses)),
    },
    'GET /v1/invites/{code}': {
      method: 'GET', path: '/v1/invites/:code', access: 'public', bucket: () => 'anonymous',
      serve: async ({ body }) => json('GET /v1/invites/{code}', groups().invite((body as Routes['GET /v1/invites/{code}']['request']).code)),
    },
    'GET /v1/budget': {
      method: 'GET', path: '/v1/budget', access: 'public', bucket: () => 'anonymous',
      async serve() {
        const quota = config.project?.quota ?? null;
        const now = clock.now();
        return json('GET /v1/budget', quota === null ? { period: new Date(now).toISOString().slice(0, 7), used: 0, limit: 0 } : store.read.budget(quota, now));
      },
    },
    'POST /v1/reports': {
      method: 'POST', path: '/v1/reports', access: 'session_by_address', takes: 'both', bucket: () => 'report',
      async serve({ session, body }) {
        const draft = body as Routes['POST /v1/reports']['request'];
        return json('POST /v1/reports', store.write((tx) => fileReport(tx.reports, draft, senderOf(session.principal), clock.now())));
      },
    },
    'DELETE /v1/reports/{id}': {
      method: 'DELETE', path: '/v1/reports/:id', access: 'session', takes: 'both', bucket: () => 'write',
      async serve({ session, body }) {
        const { id } = body as Routes['DELETE /v1/reports/{id}']['request'];
        store.write((tx) => withdrawReport(tx.reports, id, senderOf(session.principal)));
        return empty();
      },
    },
    'GET /v1/config': {
      method: 'GET', path: '/v1/config', access: 'public', bucket: () => 'anonymous',
      async serve() {
        const remote: RemoteConfig = {
          api: { version: 1, features: held === null ? FEATURES : [...FEATURES, HELD_KEY_FEATURE, GROUP_FEATURE] }, server: { version: config.version }, minClient: { extension: config.minExtension },
          payers: { project: config.project !== null }, dictionary: config.dictionary, contracts: CURRENT, quota: config.project?.quota ?? null,
          lookupsKept: config.lookupsKept,
        };
        return json('GET /v1/config', remote);
      },
    },
    'GET /v1/admin/overview': {
      method: 'GET', path: '/v1/admin/overview', access: 'session', takes: 'user', admin: true, bucket: read,
      async serve({ body }) {
        const { range } = body as Routes['GET /v1/admin/overview']['request'];
        const now = clock.now();
        return json('GET /v1/admin/overview', adminOverview(store.read, adminWindow(range, now), { now, quota: config.project?.quota ?? null, holdsKeys: held !== null, pending: (period) => activity().pending(period) }));
      },
    },
    'GET /v1/admin/users': {
      method: 'GET', path: '/v1/admin/users', access: 'session', takes: 'user', admin: true, bucket: read,
      async serve({ body }) {
        const { range, cursor, limit } = body as Routes['GET /v1/admin/users']['request'];
        const now = clock.now();
        return json('GET /v1/admin/users', store.read.adminUsers(adminWindow(range, now), { cursor, limit, liveSince: (now - GRANT_IDLE_MS) as Timestamp, now }));
      },
    },
    'GET /v1/admin/reports': {
      method: 'GET', path: '/v1/admin/reports', access: 'session', takes: 'user', admin: true, bucket: read,
      async serve({ body }) {
        const { cursor, limit } = body as Routes['GET /v1/admin/reports']['request'];
        const { items, next } = store.read.reports(cursor, limit);
        return json('GET /v1/admin/reports', { items: items.map(adminReportOf), next });
      },
    },
    'GET /v1/admin/reports/{id}': {
      method: 'GET', path: '/v1/admin/reports/:id', access: 'session', takes: 'user', admin: true, bucket: read,
      async serve({ body }) {
        const { id } = body as Routes['GET /v1/admin/reports/{id}']['request'];
        const report = store.read.reportOutline(id);
        if (report === null) throw error('not_found', 'no such report: it may have been deleted or have expired');
        return json('GET /v1/admin/reports/{id}', adminReportDetailOf(report));
      },
    },
    'GET /v1/admin/reports/{id}/images/{index}': {
      method: 'GET', path: '/v1/admin/reports/:id/images/:index', access: 'session', takes: 'user', admin: true, bucket: read,
      async serve({ body }) {
        const { id, index } = body as Routes['GET /v1/admin/reports/{id}/images/{index}']['request'];
        const image = store.read.reportImage(id, index);
        if (image === null) throw error('not_found', 'no such image');
        return json('GET /v1/admin/reports/{id}/images/{index}', { type: image.type, name: image.name, data: Buffer.from(image.bytes).toString('base64') });
      },
    },
    'POST /oauth/token': {
      method: 'POST', path: '/oauth/token', access: 'public',
      bucket: (_query, body) => ((body as Routes['POST /oauth/token']['request'] | null)?.grant_type === 'urn:meng:grant:guest' ? 'guest_grant' : 'anonymous'),
      async serve({ body }) {
        const grant = body as Routes['POST /oauth/token']['request'];
        const now = clock.now();
        switch (grant.grant_type) {
          case 'urn:meng:grant:guest':
            return json('POST /oauth/token', {
              access_token: signToken({ typ: 'guest', sub: randomUUID() as GuestId, iat: Math.floor(now / 1000) }, config.signingKey),
              expires_in: null, refresh_token: null, user: null, grant: null,
            });
          case 'authorization_code': {
            const code = codes.take(grant.code, now);
            if (code === null || s256(grant.code_verifier) !== code.challenge) throw error('invalid_request', 'the authorization code or its verifier is not valid');
            const secret = newSecret();
            const id = randomUUID() as GrantId;
            store.write((tx) => {
              if (tx.accounts.account(code.user) === null) throw error('unauthenticated', 'this account no longer exists');
              tx.accounts.createGrant({ id, user: code.user, client: 'extension', agent: null, createdAt: now, lastUsedAt: now, revokedAt: null }, hashSecret(secret));
            });
            return json('POST /oauth/token', { ...accessToken(code.user, id, now), refresh_token: secret });
          }
          case 'refresh_token': {
            const found = isSecret(grant.refresh_token) ? store.read.grantBySecret(hashSecret(grant.refresh_token)) : null;
            if (found === null || found.client !== 'extension' || !isLive(found, now) || store.read.account(found.user) === null) {
              throw error('session_expired', 'this sign-in is no longer valid: sign in again');
            }
            store.write((tx) => tx.accounts.touchGrant(found.id, now));
            return json('POST /oauth/token', { ...accessToken(found.user, found.id, now), refresh_token: null });
          }
        }
      },
    },
    'POST /oauth/revoke': {
      method: 'POST', path: '/oauth/revoke', access: 'session', takes: 'user', bucket: () => 'write',
      async serve({ session }) {
        const { grant } = session;
        if (grant !== null) store.write((tx) => tx.accounts.revokeGrant(grant, clock.now()));
        return session.client === 'web' ? withCookies(empty(), [cookie(SESSION_COOKIE, '', 0)]) : empty();
      },
    },
  };
  const accessToken = (user: UserId, grant: GrantId, now: number): Omit<TokenResponse, 'refresh_token'> => ({
    access_token: signToken({ typ: 'access', sub: user, grant, iat: Math.floor(now / 1000), exp: Math.floor((now + ACCESS_TOKEN_MS) / 1000) }, config.signingKey),
    expires_in: ACCESS_TOKEN_MS / 1000, user, grant,
  });

  const hono = new Hono<Env>();
  const address = (c: Ctx) => clientAddress(c.req.raw, c.env.peer, config.trustedProxyHops);
  let reportsTaking = 0;
  const metered = (handler: (c: Ctx, limit: (bucket: RateBucket, key: string, amount?: number) => void) => Promise<Response>) => guarded(async (c) => {
    let charged = false;
    const limit = (bucket: RateBucket, key: string, amount = 1) => {
      charged = true;
      if (!deps.rateLimiter.check(bucket, key, amount)) throw { ...error('rate_limited', `too many requests in the ${bucket} bucket`), retryAt: windowEnd(bucket, clock.now()) };
    };
    try {
      return await handler(c, limit);
    } catch (thrown) {
      if (!charged) limit('anonymous', address(c));
      throw thrown;
    }
  });
  /** A report body may weigh `BATCH.reportBytes`, and reading one takes a few times that in memory, so the server reads `REPORTS_AT_ONCE` of them at a time
   *  and answers the next 'capacity_exhausted'. An address spends `report_bytes` on every body it sends, and the `report` bucket only on a report the
   *  server kept, so a send that failed does not cost a school behind one address one of its reports. */
  const takeReport = async (request: Request, session: Session, key: string, limit: (bucket: RateBucket, key: string, amount?: number) => void, spec: RouteSpec) => {
    if (!deps.rateLimiter.allows('report', key)) limit('report', key);
    if (reportsTaking >= REPORTS_AT_ONCE) throw error('capacity_exhausted', 'the server is taking other reports: try again in a minute');
    reportsTaking++;
    try {
      const declared = Number(request.headers.get('content-length') ?? '');
      const known = Number.isFinite(declared) && declared > 0;
      if (known) limit('report_bytes', key, Math.min(declared, BATCH.reportBytes));
      let size = 0;
      const read = await readBody(request, BATCH.reportBytes, (bytes) => { size = bytes; });
      if (!known) limit('report_bytes', key, size);
      const body = parseRequest('POST /v1/reports', { params: {}, query: new URLSearchParams(), body: read });
      if (spec.access === 'public' || spec.serve === null) throw error('not_found', 'POST /v1/reports is not served');
      const response = await spec.serve({ session, request, query: new URLSearchParams(), body, address: key });
      deps.rateLimiter.check('report', key);
      return response;
    } finally {
      reportsTaking--;
    }
  };
  for (const [name, spec] of Object.entries(ROUTES) as Array<[RouteName, RouteSpec]>) {
    hono.on(spec.method, spec.path, metered(async (c, limit) => {
      const request = c.req.raw;
      const query = new URL(request.url).searchParams;
      tooOld(request, config.minExtension);
      if (spec.access === 'public') {
        const parsed = parseRequest(name, { params: c.req.param() as Record<string, string>, query, body: spec.method === 'GET' ? null : await readBody(request, BATCH.bodyBytes) });
        limit(spec.bucket(query, parsed), address(c));
        return spec.serve({ request, query, body: parsed });
      }
      const session = authenticate(request, deps);
      if (spec.admin === true) asAdmin(session);
      if (spec.takes !== 'both' && spec.takes !== session.principal.kind) {
        throw session.principal.kind === 'guest' ? error('unauthenticated', 'sign in first') : error('forbidden', 'this route takes a guest token only');
      }
      if (spec.live === true) stillLive(session);
      activity().see(principalKey(session), 'seen', clock.now());
      if (name === 'POST /v1/reports') return takeReport(request, session, address(c), limit, spec);
      limit(spec.bucket(query, null), spec.access === 'session_by_address' ? address(c) : principalKey(session));
      if (spec.alsoByAddress !== undefined) limit(spec.alsoByAddress, address(c));
      const body = spec.method === 'GET' ? null : await readBody(request, BATCH.bodyBytes);
      // Again, because a caller may take minutes to send the body. The first check keeps a revoked session out of the buckets of the account.
      if (spec.live === true) stillLive(session);
      const parsed = parseRequest(name, { params: c.req.param() as Record<string, string>, query, body });
      if (spec.serve === null) throw error('not_found', `${name} is not served yet`);
      const response = await spec.serve({ session, request, query, body: parsed, address: address(c) });
      if (spec.admin === true) response.headers.set('cache-control', 'no-store');
      if (response.ok && LOOKUP_ROUTES.has(name)) activity().see(principalKey(session), 'lookup', clock.now());
      const secret = session.client === 'web' ? cookieOf(request, SESSION_COOKIE) : null;
      return secret === null || response.headers.has('set-cookie') ? response : withCookies(response, [cookie(SESSION_COOKIE, secret, GRANT_IDLE_MS / 1000)]);
    }));
  }
  const agent = agentRoutes({
    deps,
    route: (method, path, handler) => { hono.on(method, path, metered(handler)); },
    address,
    signIn(login, loginHint) {
      const nonce = randomCode();
      logins.issue(nonce, { client: 'mcp', agent: login }, clock.now());
      return { google: deps.idp.authorizeUrl({ state: nonce, redirectUri: callbackUrl, loginHint }), cookie: cookie(LOGIN_COOKIE, nonce, LOGIN_MS / 1000) };
    },
    seen: (user) => activity().see(`u:${user}`, 'seen', clock.now()),
  });
  /** A cookie belongs only to the host that set it, and Google always returns to `publicUrl`, so a webapp opened at another host
   *  moves to `publicUrl` before the login cookie is set. It moves once (`moved`), because a proxy may rewrite `Host`. */
  hono.get('/oauth/authorize', metered(async (c, limit) => {
    limit('sign_in', address(c));
    const { search, searchParams: query } = new URL(c.req.url);
    if (search.length > AUTHORIZE_QUERY_MAX) throw error('invalid_request', `the query is over ${AUTHORIZE_QUERY_MAX} characters`);
    const nonce = randomCode();
    const google = () => deps.idp.authorizeUrl({ state: nonce, redirectUri: callbackUrl, loginHint: query.get('login_hint') });
    if (query.get('client') === 'web') {
      const host = c.req.header('host')?.toLowerCase();
      if (host !== undefined && host !== publicHost && !query.has('moved')) {
        query.set('moved', '1');
        return c.redirect(`${config.publicUrl}/oauth/authorize?${query}`, 302);
      }
      logins.issue(nonce, { client: 'web' }, clock.now());
      return withCookies(c.redirect(google(), 302), [cookie(LOGIN_COOKIE, nonce, LOGIN_MS / 1000)]);
    }
    const redirectUri = query.get('redirect_uri') ?? '';
    const challenge = query.get('code_challenge') ?? '';
    if (query.get('client') !== 'extension') throw error('invalid_request', 'client must be extension or web');
    if (!allowedRedirect(redirectUri, config.extensionIds)) {
      const back = extensionRedirect(redirectUri);
      if (back === null) throw error('invalid_request', 'redirect_uri is not an allowed extension');
      back.searchParams.set('error', EXTENSION_NOT_ALLOWED);
      const state = query.get('state');
      if (state !== null) back.searchParams.set('state', state);
      return c.redirect(back.toString(), 302);
    }
    if (query.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) throw error('invalid_request', 'PKCE with S256 is required');
    const ui = pageLocaleOf(query.get('ui'));
    logins.issue(nonce, { client: 'extension', redirectUri, challenge, state: query.get('state'), ui }, clock.now());
    return ui === null ? c.redirect(google(), 302) : oauthPage(bridgePage(ui, google()));
  }));
  hono.get('/oauth/idp/google/callback', metered(async (c, limit) => {
    limit('anonymous', address(c));
    const query = new URL(c.req.url).searchParams;
    const state = query.get('state') ?? '';
    const login = logins.take(state, clock.now());
    if (login === null) throw error('invalid_request', 'this sign-in has expired: start again');
    const code = query.get('code');
    if (login.client === 'mcp') {
      if (cookieOf(c.req.raw, LOGIN_COOKIE) !== state) throw error('invalid_request', 'this sign-in did not start in this browser: start again from the AI');
      const clearLogin = cookie(LOGIN_COOKIE, '', 0);
      if (code === null) return withCookies(agent.refused(login.agent), [clearLogin]);
      const { identity, email } = await deps.idp.identify({ code, redirectUri: callbackUrl });
      const account = store.write((tx) => tx.accounts.findOrCreateUser(identity, quotaKeyOf(tx.accounts.quotaSalt(), identity), email));
      return withCookies(agent.consent(login.agent, account), [clearLogin]);
    }
    if (login.client === 'web') {
      if (cookieOf(c.req.raw, LOGIN_COOKIE) !== state) throw error('invalid_request', 'this sign-in did not start in this browser: start again');
      const home = `${config.publicUrl}/`;
      const clearLogin = cookie(LOGIN_COOKIE, '', 0);
      if (code === null) return withCookies(c.redirect(home, 302), [clearLogin]);
      const { identity, email } = await deps.idp.identify({ code, redirectUri: callbackUrl });
      const secret = newSecret();
      const now = clock.now();
      store.write((tx) => {
        const account = tx.accounts.findOrCreateUser(identity, quotaKeyOf(tx.accounts.quotaSalt(), identity), email);
        tx.accounts.createGrant({ id: randomUUID() as GrantId, user: account.user, client: 'web', agent: null, createdAt: now, lastUsedAt: now, revokedAt: null }, hashSecret(secret));
      });
      return withCookies(c.redirect(home, 302), [cookie(SESSION_COOKIE, secret, GRANT_IDLE_MS / 1000), clearLogin]);
    }
    const back = new URL(login.redirectUri);
    if (login.state !== null) back.searchParams.set('state', login.state);
    if (code === null) {
      back.searchParams.set('error', 'access_denied');
      return c.redirect(back.toString(), 302);
    }
    const { identity, email } = await deps.idp.identify({ code, redirectUri: callbackUrl });
    const account = store.write((tx) => tx.accounts.findOrCreateUser(identity, quotaKeyOf(tx.accounts.quotaSalt(), identity), email));
    const issued = randomCode();
    codes.issue(issued, { user: account.user, challenge: login.challenge }, clock.now());
    back.searchParams.set('code', issued);
    return login.ui === null ? c.redirect(back.toString(), 302) : oauthPage(farewellPage(login.ui, back.toString()));
  }));
  hono.get('/healthz', metered(async (c, limit) => {
    limit('anonymous', address(c));
    store.read.account('' as UserId);
    return c.text('ok', 200);
  }));
  hono.notFound(metered(async (c, limit) => {
    const { pathname } = new URL(c.req.url);
    const file = c.req.method === 'GET' ? web.get(pathname) : undefined;
    if (file === undefined) throw error('not_found', 'no such route');
    limit('anonymous', address(c));
    // A name under `/assets/` carries a hash of its content. The other files keep theirs from one release to the next.
    const cache = pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    return new Response(file.body, { status: 200, headers: { 'content-type': file.type, 'content-security-policy': WEB_CSP, 'x-content-type-options': 'nosniff', 'cache-control': cache } });
  }));

  return {
    fetch: async (request, peer) => hono.fetch(request, { peer }),
    async drain(timeoutMs) {
      draining = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.allSettled([...running]), new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); })]);
      clearTimeout(timer);
    },
    flushActivity() {
      const now = clock.now();
      const flushed = activity().flush(now);
      const today = dayPeriod(now);
      if (flushed.rows.length === 0 && flushed.keys.length === 0 && forgotOn === today) return;
      try {
        store.write((tx) => {
          for (const { period, ...counts } of flushed.rows) tx.activity.add(period, counts);
          for (const keys of flushed.keys) tx.activity.remember(keys);
          tx.activity.forget(periodsOf(now));
        });
        forgotOn = today;
      } catch (thrown) {
        activity().unflush(flushed);
        throw thrown;
      }
    },
  };
}
/** A run takes back the fingerprints that earlier runs kept for the current periods, so it does not count those people again. A fingerprint is
 *  keyed with the signing key, which the data file does not hold, and differs from one period to the next, so a copy of the file alone tells
 *  nobody who was seen. */
function countingFrom(store: Store, signingKey: string, now: Timestamp): ActivityCounter {
  const counter = new ActivityCounter((period, key) => `${key.slice(0, 2)}${createHmac('sha256', signingKey).update(`activity:${period}:${key}`).digest('base64url').slice(0, 22)}`);
  for (const period of periodsOf(now)) {
    for (const kind of ['seen', 'lookup'] as const) {
      for (let after: string | null = null; ;) {
        const keys = store.read.activityKeys(period, kind, after);
        counter.restore(period, kind, keys);
        if (keys.length < BATCH.page) break;
        after = keys[keys.length - 1];
      }
    }
  }
  return counter;
}
/** `POST /v1/lookups` answers 200 before it knows, so `streamLookup` counts it once the AI or the vault answered. */
const LOOKUP_ROUTES: ReadonlySet<RouteName> = new Set<RouteName>(['POST /v1/translations', 'POST /v1/drafts', 'POST /v1/usage']);

type Env = { Bindings: { peer: string } };
export type Ctx = Context<Env>;
/** The names in `RemoteConfig.api.features` that every server of this release has. */
export const FEATURES = ['reports', TRANSLATION_FEATURE, SAY_FEATURE];
function lookupDepsOf({ config, store, clock, providers, held, alarm }: ServerDeps): LookupDeps {
  if (config.held !== null && held === undefined) throw new Error('MENG_KMS_KEY is set, but this server got no way to seal a key');
  const project = config.project;
  const adapter = project === null ? undefined : providers[project.provider];
  if (project !== null && adapter === undefined) throw new Error(`no adapter for the project provider ${project.provider}`);
  const ownExplain: ExplainPort | null = project === null || adapter === undefined ? null
    : (call) => explain({ adapter, apiKey: project.apiKey, model: project.model, ...call });
  const priced = (provider: Receipt['provider']): ProviderAdapter | undefined => (Object.hasOwn(providers, provider) ? providers[provider as ProviderId] : undefined);
  return {
    store, clock, quota: project?.quota ?? null, vaultBytes: config.vaultBytes, lookupsKept: config.lookupsKept,
    price: ({ provider, model, usage }) => priced(provider)?.costMicroUsd(model, usage) ?? null,
    knownModels: new Set(Object.values(providers).flatMap((one) => one?.models ?? [])),
    explain: ownExplain === null || alarm === undefined ? ownExplain : alarm.watch(ownExplain),
    model: { provider: project?.provider ?? 'anthropic', model: project?.model ?? '' },
    held: config.held === null || held === undefined ? null : heldLane(config.held, held),
  };
}

const error = (code: MengError['code'], message: string): MengError => ({ code, message });
const guarded = (handler: (c: Ctx) => Promise<Response>) => async (c: Ctx): Promise<Response> => {
  try {
    return await handler(c);
  } catch (thrown) {
    if (isMengError(thrown)) return failure(thrown);
    console.error(`internal error: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
    return failure(error('internal', 'internal error'));
  }
};
const isMengError = (value: unknown): value is MengError =>
  typeof value === 'object' && value !== null && typeof (value as MengError).code === 'string' && typeof (value as MengError).message === 'string' && !(value instanceof Error);
function failure(thrown: MengError): Response {
  const { status, body } = writeError(thrown);
  return new Response(body, { status, headers: { 'content-type': 'application/json' } });
}
function json<R extends RouteName>(route: R, value: Routes[R]['response']): Response {
  return new Response(writeResponse(route, value), { status: 200, headers: { 'content-type': 'application/json' } });
}
const empty = (): Response => new Response(null, { status: 204 });
const withCookies = (response: Response, cookies: string[]): Response => {
  for (const one of cookies) response.headers.append('set-cookie', one);
  return response;
};
const userOf = ({ principal }: Session): UserId => {
  if (principal.kind !== 'user') throw error('unauthenticated', 'sign in first');
  return principal.user;
};

const SESSION_COOKIE = '__Host-meng';
const LOGIN_COOKIE = '__Host-meng-login';
const LOGIN_MS = 10 * 60_000;
const cookie = (name: string, value: string, maxAgeSeconds: number): string => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
function cookieOf(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}
/** `style-src` lets in inline styles, which the privacy page and the components of the webapp use. `blob:` is for the pictures of a report. */
export const WEB_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:", "connect-src 'self'",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');
const isLive = (grant: Grant, now: number): boolean => grant.revokedAt === null && now - grant.lastUsedAt <= GRANT_IDLE_MS;
const utcDay = (at: number): number => Math.floor(at / 86_400_000);
const principalKey = ({ principal }: Session): string => (principal.kind === 'guest' ? `g:${principal.guest}` : `u:${principal.user}`);

async function readBody(request: Request, limit: number, measured?: (bytes: number) => void): Promise<Json | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > limit) throw error('too_large', `the body is over ${limit} bytes`);
  if (request.body === null) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw error('too_large', `the body is over ${limit} bytes`);
    }
    chunks.push(value);
  }
  measured?.(size);
  if (size === 0) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Json;
  } catch {
    throw error('invalid_request', 'the body is not JSON');
  }
}

function tooOld(request: Request, minExtension: string): void {
  const client = /^extension\/([0-9]+)\.([0-9]+)\.([0-9]+)$/.exec(request.headers.get('meng-client') ?? '');
  if (client === null) return;
  const floor = minExtension.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const part = Number(client[i + 1]);
    if (part !== floor[i]) {
      if (part < (floor[i] ?? 0)) throw error('client_too_old', `this server needs extension ${minExtension} or newer`);
      return;
    }
  }
}
/** The value of `error` on the redirect back to an extension whose id `MENG_EXTENSION_IDS` lacks. */
export const EXTENSION_NOT_ALLOWED = 'extension_not_allowed';
/** A Chrome extension's own redirect address, `https://<32 letters a-p>.chromiumapp.org/…`. Only Chrome's sign-in window opens it,
 *  so sending such an extension back with an error, and nothing else, leaks nothing and lets it tell its user why. */
function extensionRedirect(uri: string): URL | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  return url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === '' && /^[a-p]{32}\.chromiumapp\.org$/.test(url.hostname) ? url : null;
}
const oauthPage = (html: string): Response =>
  new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': OAUTH_PAGE_CSP, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
function allowedRedirect(uri: string, extensionIds: readonly string[]): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.port === '' && url.username === '' && extensionIds.some((id) => url.hostname === `${id}.chromiumapp.org`);
}

export function authenticate(request: Request, deps: ServerDeps): Session {
  const header = request.headers.get('authorization');
  const secret = header === null ? cookieOf(request, SESSION_COOKIE) : null;
  if (secret !== null) return cookieSession(request, secret, deps);
  const bearer = /^Bearer (\S+)$/.exec(header ?? '');
  const claims = bearer === null ? null : verifyToken(bearer[1], deps.config.signingKey, deps.clock.now());
  if (claims === null) throw error('unauthenticated', 'a valid access token or guest token is required');
  if (claims.typ === 'agent') throw error('unauthenticated', 'a token of an AI connector works only at /mcp');
  if (claims.typ === 'guest') return { principal: { kind: 'guest', guest: claims.sub }, client: 'extension', actor: { kind: 'user', client: 'extension' }, grant: null };
  const account = deps.store.read.account(claims.sub);
  if (account === null) throw error('unauthenticated', 'this account no longer exists');
  return { principal: { kind: 'user', user: account.user, quota: account.quota }, client: 'extension', actor: { kind: 'user', client: 'extension' }, grant: claims.grant };
}
function cookieSession(request: Request, secret: string, { config, store, clock }: ServerDeps): Session {
  const now = clock.now();
  const grant = isSecret(secret) ? store.read.grantBySecret(hashSecret(secret)) : null;
  const account = grant === null || grant.client !== 'web' || !isLive(grant, now) ? null : store.read.account(grant.user);
  if (grant === null || account === null) throw error('session_expired', 'this sign-in is no longer valid: sign in again');
  if (request.method !== 'GET' && request.headers.get('origin') !== config.publicUrl) throw error('forbidden', 'a request with the session cookie must come from the webapp origin');
  if (utcDay(grant.lastUsedAt) !== utcDay(now)) store.write((tx) => tx.accounts.touchGrant(grant.id, now));
  return { principal: { kind: 'user', user: account.user, quota: account.quota }, client: 'web', actor: { kind: 'user', client: 'web' }, grant: grant.id };
}

export function clientAddress(request: Request, peer: string, trustedProxyHops: number): string {
  let address = peer;
  if (trustedProxyHops > 0) {
    const forwarded = (request.headers.get('x-forwarded-for') ?? '').split(',').map((part) => part.trim()).filter((part) => part !== '');
    if (forwarded.length >= trustedProxyHops) address = forwarded[forwarded.length - trustedProxyHops];
  }
  return groupOf(address);
}
function groupOf(raw: string): string {
  const address = raw.replace(/^\[|\](:[0-9]+)?$/g, '').replace(/%.*$/, '');
  const mapped = /^::ffff:([0-9.]+)$/i.exec(address);
  if (mapped !== null && isIP(mapped[1]) === 4) return mapped[1];
  if (isIP(address) !== 6) return address;
  const [head, tail = ''] = address.toLowerCase().split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === '' ? [] : tail.split(':');
  const groups = address.includes('::') ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

export const COMMANDS = ['serve', 'backup', 'usage', 'reports', 'stats', 'held-keys', 'groups'] as const;
export async function run(argv: string[], env: Record<string, string | undefined>): Promise<number> {
  const [command = 'serve', ...args] = argv;
  const dbFile = env.MENG_DB || ENV.MENG_DB.default;
  try {
    switch (command) {
      case 'backup': {
        const [target] = args;
        if (target === undefined) {
          console.error('usage: meng backup <file>');
          return 2;
        }
        backupSqlite(dbFile, target);
        console.log(`meng: backup written to ${resolve(target)}`);
        return 0;
      }
      case 'usage': {
        const day = args[0] ?? new Date().toISOString().slice(0, 10);
        if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day)) {
          console.error(`usage: meng usage [YYYY-MM-DD], got ${day}`);
          return 2;
        }
        if (!existsSync(dbFile)) throw new Error(`no data file at ${dbFile}`);
        const store = openSqliteStore(dbFile);
        try {
          printUsage(day, store.read.usage(day));
        } finally {
          store.close();
        }
        return 0;
      }
      case 'stats': {
        if (args.length > 0) {
          console.error('usage: meng stats');
          return 2;
        }
        if (!existsSync(dbFile)) throw new Error(`no data file at ${dbFile}`);
        const store = openSqliteStore(dbFile);
        try {
          printStats(Date.now() as Timestamp, store.read);
        } finally {
          store.close();
        }
        return 0;
      }
      case 'reports': {
        const [id, folder] = args;
        if (id !== undefined && !/^M-[0-9A-Z]{6}$/.test(id)) {
          console.error(`usage: meng reports [M-XXXXXX [folder]], got ${id}`);
          return 2;
        }
        if (!existsSync(dbFile)) throw new Error(`no data file at ${dbFile}`);
        const store = openSqliteStore(dbFile);
        try {
          if (id === undefined) {
            printReports(store.read.reports(null, REPORTS_SHOWN).items);
            return 0;
          }
          const report = store.read.report(id as ReportId);
          if (report === null) {
            console.error(`no report ${id}`);
            return 1;
          }
          printReport(report, folder === undefined ? null : resolve(folder));
        } finally {
          store.close();
        }
        return 0;
      }
      case 'held-keys': {
        const [action, email] = args;
        if (!((action === 'owners' || action === 'pause-all') && args.length === 1) && !(action === 'delete' && args.length === 2)) {
          console.error('usage: meng held-keys owners | pause-all | delete <email>');
          return 2;
        }
        if (!existsSync(dbFile)) throw new Error(`no data file at ${dbFile}`);
        const store = openSqliteStore(dbFile);
        try {
          if (email !== undefined) {
            const owner = heldKeyOwnerOf(store.read, email);
            if (owner === null) {
              console.error(`no held key of ${email}`);
              return 1;
            }
            store.write((tx) => tx.held.delete(owner));
            console.log(`deleted the held key of ${email}`);
          } else if (action === 'pause-all') console.log(`paused ${store.write((tx) => tx.held.pauseAll())} held keys: each owner can turn theirs on again in the webapp`);
          else printHeldKeyOwners(store.read);
        } finally {
          store.close();
        }
        return 0;
      }
      case 'groups': {
        const [action, id] = args;
        const listing = action === 'list' && args.length === 1;
        if (!listing && !((action === 'pause' || action === 'resume') && args.length === 2)) {
          console.error('usage: meng groups list | pause <id> | resume <id>');
          return 2;
        }
        if (!existsSync(dbFile)) throw new Error(`no data file at ${dbFile}`);
        const store = openSqliteStore(dbFile);
        try {
          if (listing) {
            printGroups(store.read);
            printBlockedGone(store.read);
            return 0;
          }
          const pause = action === 'pause';
          if (!store.write((tx) => (pause ? stopGroup : resumeGroup)(tx, id as GroupId))) {
            console.error(pause ? `no group ${id}` : `you paused no group ${id}`);
            return 1;
          }
          console.log(pause ? `paused ${id}: its invite does not work, and its lead can neither start it again nor create another` : `resumed ${id}: its lead may lead a group again`);
        } finally {
          store.close();
        }
        return 0;
      }
      case 'serve': {
        let config: ServerConfig;
        try {
          config = parseConfig(env);
        } catch (thrown) {
          console.error(`meng: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
          return 2;
        }
        const webDir = join(import.meta.dirname, '../../web/dist');
        await serve(config, {
          providers: { anthropic: anthropicAt(config.project?.baseUrl ?? ANTHROPIC_API_URL), google: googleAdapter }, idp: googleIdp(config.idp), webDir,
          // Never at `ANTHROPIC_BASE_URL`: a person sent their key for Anthropic, not for whatever stands before it.
          held: config.held === null ? undefined : { sealer: kmsSealer(config.held.kmsKey), providers: { anthropic: anthropicAdapter } },
          tell: config.alertLog === null ? undefined : cloudLogTeller(config.alertLog),
        });
        return 0;
      }
      default:
        console.error(`unknown command ${command}: use one of ${COMMANDS.join(', ')}`);
        return 2;
    }
  } catch (thrown) {
    console.error(`meng: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
    return 1;
  }
}
function printUsage(day: string, rows: ReturnType<Store['read']['usage']>): void {
  console.log(`usage on ${day} (UTC)`);
  console.log(['payer', 'model', 'lookups', 'input', 'output', 'cache_read', 'cache_write', 'cost_usd'].join('\t'));
  for (const { payer, model, lookups, usage, costMicroUsd } of rows) {
    const cost = costMicroUsd === null ? '-' : (costMicroUsd / 1_000_000).toFixed(6);
    console.log([payer, model, lookups, usage.input, usage.output, usage.cacheRead, usage.cacheWrite, cost].join('\t'));
  }
  if (rows.length === 0) console.log('no lookups on this day');
}

function* heldKeyOwners(reads: Store['read']): Generator<ReturnType<Store['read']['heldKeyOwners']>[number]> {
  let after: UserId | null = null;
  for (;;) {
    const owners = reads.heldKeyOwners(after, BATCH.page);
    yield* owners;
    const last = owners.at(-1);
    if (last === undefined || owners.length < BATCH.page) return;
    after = last.user;
  }
}
function heldKeyOwnerOf(reads: Store['read'], email: string): UserId | null {
  for (const owner of heldKeyOwners(reads)) if (owner.email?.toLowerCase() === email.toLowerCase()) return owner.user;
  return null;
}
function printHeldKeyOwners(reads: Store['read']): void {
  console.log(['email', 'key', 'paused_by', 'sent_at_utc'].join('\t'));
  for (const { email, hint, pausedBy, createdAt } of heldKeyOwners(reads)) {
    console.log([email ?? '-', `…${hint}`, pausedBy ?? '-', new Date(createdAt).toISOString().slice(0, 16)].join('\t'));
  }
}

function printGroups(reads: Store['read']): void {
  console.log(['id', 'name', 'lead', 'email', 'members', 'size', 'per_day', 'paused_by', 'created_at_utc'].join('\t'));
  let after: GroupId | null = null;
  for (;;) {
    const groups = reads.groups(after, BATCH.page);
    for (const { id, name, leadName, email, members, size, perDay, pausedBy, createdAt } of groups) {
      console.log([id, name, leadName, email ?? '-', members, size, perDay, pausedBy ?? '-', new Date(createdAt).toISOString().slice(0, 16)].join('\t'));
    }
    const last = groups.at(-1);
    if (last === undefined || groups.length < BATCH.page) return;
    after = last.id;
  }
}
function printBlockedGone(reads: Store['read']): void {
  let after: GroupId | null = null;
  for (;;) {
    const gone = reads.blockedGone(after, BATCH.page);
    for (const id of gone) console.log([id, '(deleted)', '-', '-', 0, '-', '-', 'operator', '-'].join('\t'));
    const last = gone.at(-1);
    if (last === undefined || gone.length < BATCH.page) return;
    after = last;
  }
}

const STATS_DAYS = 30;
const STATS_WEEKS = 12;
const STATS_MONTHS = 12;
/** One table per kind of period, newest first. A period with no row prints zeros: nobody signed was seen, or the server was not counting yet.
 *  The `ledger_` columns come from the ledger, so they stay exact across restarts, but they know only signed-in users and guests on Meng's quota. */
export function printStats(now: Timestamp, reads: ActivityReads): void {
  const back = (count: number, period: (at: Timestamp) => string, step: (index: number) => Timestamp): string[] =>
    [...new Set(Array.from({ length: count }, (_, index) => period(step(index))))];
  const day = 86_400_000;
  const tables: Array<[string, string[]]> = [
    ['day', back(STATS_DAYS, dayPeriod, (index) => (now - index * day) as Timestamp)],
    ['week', back(STATS_WEEKS, weekPeriod, (index) => (now - index * 7 * day) as Timestamp)],
    ['month', back(STATS_MONTHS, monthPeriod, (index) => { const at = new Date(now); return Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - index, 1) as Timestamp; })],
  ];
  console.log('people seen by the server, UTC periods. seen = any signed call, lookup = a lookup that went through. A guest is one install.');
  console.log('runs = server runs in the period: above 1, the seen and lookup counts are upper bounds (a restart counts people again).');
  console.log('ledger_users, ledger_guests = exact, from the ledger: signed-in users who looked up, guests who used Meng\'s quota.');
  for (const [name, periods] of tables) {
    const rows = new Map(reads.activity(periods).map((row) => [row.period, row]));
    console.log('');
    console.log([name, 'seen_users', 'seen_guests', 'lookup_users', 'lookup_guests', 'runs', 'ledger_users', 'ledger_guests'].join('\t'));
    for (const period of periods) {
      const row = rows.get(period);
      const ledger = reads.ledgerPeople(...daysOf(period));
      console.log([period, row?.seenUsers ?? 0, row?.seenGuests ?? 0, row?.lookupUsers ?? 0, row?.lookupGuests ?? 0, row?.runs ?? 0, ledger.users, ledger.guests].join('\t'));
    }
  }
}

const REPORTS_SHOWN = 100;
const REPORTS_AT_ONCE = 2;
/** Report text comes from anyone, so a control character (an escape sequence that rewrites the operator's terminal) is shown as U+FFFD. */
const shown = (text: string): string => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, '\ufffd');
function printReports(rows: ReportSummary[]): void {
  console.log(['id', 'at_utc', 'kind', 'sender', 'reply_to', 'images', 'message'].join('\t'));
  for (const row of rows) {
    const message = shown(row.excerpt.replace(/\s+/g, ' ').slice(0, 80));
    console.log([row.id, new Date(row.at).toISOString().slice(0, 16), row.kind, row.sender.slice(0, 1) === 'u' ? 'user' : 'guest', shown(row.replyTo ?? '-'), row.images, message].join('\t'));
  }
  if (rows.length === 0) console.log('no reports');
  else console.log(`newest ${rows.length}: read one with meng reports <id> [folder for its images]`);
}
function printReport(report: StoredReport, folder: string | null): void {
  console.log(`${report.id}  ${new Date(report.at).toISOString()}  ${report.kind}  ${report.sender}`);
  console.log(`reply to: ${shown(report.replyTo ?? '-')}`);
  console.log(report.message === '' ? '(no message)' : shown(report.message));
  for (const { key, value } of report.details) console.log(`${shown(key).padEnd(14)}${shown(value).replace(/\n/g, `\n${' '.repeat(14)}`)}`);
  if (report.images.length === 0) return;
  if (folder === null) {
    console.log(`${report.images.length} images: give a folder to write them`);
    return;
  }
  mkdirSync(folder, { recursive: true });
  report.images.forEach((image, index) => {
    const file = join(folder, `${report.id}-${index + 1}.${image.type.slice('image/'.length)}`);
    writeFileSync(file, image.bytes);
    console.log(`image ${index + 1} (${shown(image.name)}): ${file}`);
  });
}

export async function serve(config: ServerConfig, parts: Pick<ServerDeps, 'providers' | 'idp' | 'held'> & { host?: string; webDir?: string; tell?: OutageTeller }): Promise<void> {
  const stopping = new Promise<void>((resolve) => { process.once('SIGTERM', resolve); process.once('SIGINT', resolve); });
  const store = openSqliteStore(config.dbFile);
  const clock: Clock = { now: () => Date.now() as Timestamp };
  const closed = store.write((tx) => closeStale(tx.ledger, Number.MAX_SAFE_INTEGER as Timestamp));
  if (closed > 0) console.log(`closed ${closed} reserved ledger rows left by the last run`);
  const purge = () => store.write((tx) => tx.reports.purge(keptSince(clock.now())));
  purge();
  const purging = setInterval(() => { try { purge(); } catch (thrown) { console.error(`report purge failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`); } }, REPORT_PURGE_MS);
  const web = parts.webDir === undefined ? undefined : loadWebFiles(parts.webDir);
  const alarm = parts.tell === undefined ? undefined : new LookupAlarm({ clock, tell: parts.tell, hasKey: config.project !== null });
  const app = createApp({ config, store, providers: parts.providers, clock, rateLimiter: memoryRateLimiter(clock), idp: parts.idp, web, held: parts.held, alarm });
  const host = parts.host ?? '0.0.0.0';
  const flushActivity = () => { try { app.flushActivity(); } catch (thrown) { console.error(`activity flush failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`); } };
  const counting = setInterval(flushActivity, ACTIVITY_FLUSH_MS);
  const { server, port } = await listen(app, config.port, host);
  console.log(`meng listening on ${host}:${port}`);
  console.log(`meng webapp at ${config.publicUrl}`);
  if (config.held !== null && parts.held !== undefined) {
    void checkSealer(parts.held).then((problem) => {
      if (problem === null) console.log('held keys: the KMS key seals and opens');
      else console.error(`held keys: the KMS key does not work, so no key can be sent or used: ${problem}`);
    });
  }
  void alarm?.check();
  const reminding = setInterval(() => { void alarm?.check(); }, ALARM_CHECK_MS);
  await stopping;
  clearInterval(reminding);
  console.log('meng stopping: waiting for running lookups');
  await app.drain(30_000);
  clearInterval(counting);
  flushActivity();
  let grace: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([new Promise<void>((resolve) => server.close(() => resolve())), new Promise<void>((resolve) => { grace = setTimeout(resolve, STOP_GRACE_MS); })]);
  clearTimeout(grace);
  clearInterval(purging);
  server.closeAllConnections();
  store.close();
  console.log('meng stopped');
}
const STOP_GRACE_MS = 1_000;
const REPORT_PURGE_MS = 6 * 3_600_000;
const ACTIVITY_FLUSH_MS = 5 * 60_000;
const ALARM_CHECK_MS = 5 * 60_000;
