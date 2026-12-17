import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Vault } from '@meng/core';
import type { AgentGrant, Grant } from '@meng/core/accounts';
import type { AgentScope, GrantId, Lookup, MengError, PageRef, Timestamp, UserId } from '@meng/domain';
import { lemmaKey, newChangeId } from '@meng/domain';
import type { AgentTokenRequest, OAuthError, RpcId, ToolCall } from '@meng/wire/agent';
import {
  RPC_ERRORS, TOOLS, initializeResult, readAgentTokenRequest, readRegistration, readRpc, readScopes, readToolCall, toolResult, writeAgentToken, writeOAuthError,
  writeRegistration, writeResourceMetadata, writeRpcError, writeRpcResult, writeServerMetadata,
} from '@meng/wire/agent';
import type { Ctx, RateBucket, ServerDeps } from './app.ts';
import { GRANT_IDLE_MS, OneTimeCodes, hashSecret, isSecret, newSecret, randomCode, s256, signToken, verifyToken } from './oauth.ts';
import type { PageLocale } from './oauth-pages.ts';
import { CONSENT_PAGE_CSP, OAUTH_PAGE_CSP, agentDonePage, bridgePage, consentPage } from './oauth-pages.ts';

/** An AI client (Claude, ChatGPT, …) reads the vault over MCP at `/mcp`, with a token from this server's OAuth for AI clients.
 *  The client registers itself (RFC 7591) with no row written: its `client_id` is signed. The user signs in with Google, then says on
 *  Meng's consent page what the AI may do. The grant that follows has client 'mcp' and is listed and revoked like any other session. */
export const AGENT_PATHS = {
  mcp: '/mcp', authorize: '/oauth/agent/authorize', token: '/oauth/agent/token', register: '/oauth/agent/register', consent: '/oauth/agent/consent',
  resource: '/.well-known/oauth-protected-resource', server: '/.well-known/oauth-authorization-server',
} as const;
export const AGENT_TOKEN_MS = 60 * 60_000;
const CONSENT_MS = 10 * 60_000;
const CODE_MS = 60_000;
const BODY_BYTES = 64 * 1024;
const EXAMPLES = 20;

/** What the authorize step learned, carried through Google to the consent page. */
export interface AgentLogin { client: string; name: string; host: string | null; redirectUri: string; challenge: string; state: string | null; scopes: AgentScope[]; locale: PageLocale }
type Limit = (bucket: RateBucket, key: string) => void;
type Handler = (c: Ctx, limit: Limit) => Promise<Response>;
/** The parts of `createApp` that the agent routes share with the others. */
export interface AgentHost {
  deps: ServerDeps;
  route(method: 'GET' | 'POST' | 'DELETE', path: string, handler: Handler): void;
  address(c: Ctx): string;
  /** Starts the Google sign-in in this browser and comes back through `consent`, with the login cookie set. */
  signIn(login: AgentLogin, loginHint: string | null): { google: string; cookie: string };
  vault(user: UserId, client: 'mcp'): Vault;
  seen(user: UserId): void;
}
export interface AgentRoutes {
  /** Called by the Google callback for an 'mcp' sign-in, once the account is found or created. */
  consent(login: AgentLogin, account: { user: UserId; email: string | null }): Response;
  refused(login: AgentLogin): Response;
}

export function agentRoutes(host: AgentHost): AgentRoutes {
  const { deps, route, address } = host;
  const { config, store, clock } = deps;
  const issuer = config.publicUrl;
  const resource = issuer + AGENT_PATHS.mcp;
  const resourceMetadata = issuer + AGENT_PATHS.resource + AGENT_PATHS.mcp;
  const consents = new OneTimeCodes<{ user: UserId; login: AgentLogin }>(CONSENT_MS);
  const codes = new OneTimeCodes<{ user: UserId; login: AgentLogin }>(CODE_MS);

  const metadata = (body: string): Response => new Response(body, { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600', 'access-control-allow-origin': '*' } });
  for (const path of [AGENT_PATHS.resource, AGENT_PATHS.resource + AGENT_PATHS.mcp]) {
    route('GET', path, async (c, limit) => {
      limit('agent', address(c));
      return metadata(writeResourceMetadata({ resource, issuer, name: 'Meng' }));
    });
  }
  route('GET', AGENT_PATHS.server, async (c, limit) => {
    limit('agent', address(c));
    return metadata(writeServerMetadata(issuer, { authorize: AGENT_PATHS.authorize, token: AGENT_PATHS.token, register: AGENT_PATHS.register }));
  });

  route('POST', AGENT_PATHS.register, async (c, limit) => {
    limit('agent', address(c));
    const asked = readRegistration(parseJson(await readText(c.req.raw)));
    const uris = asked?.redirectUris.map(redirectOf) ?? [];
    if (asked === null || uris.some((uri) => uri === null)) return oauthError(400, { error: 'invalid_request', description: 'redirect_uris must be https addresses or http addresses on localhost' });
    const name = asked.name ?? (uris[0] as URL).hostname;
    const payload = base64url(JSON.stringify({ n: name, r: asked.redirectUris }));
    const clientId = `mcp_${payload}.${base64url(mac(config.signingKey, `agent-client:${payload}`))}`;
    return new Response(writeRegistration({ clientId, issuedAt: Math.floor(clock.now() / 1000), name, redirectUris: asked.redirectUris }), {
      status: 201, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  });

  route('GET', AGENT_PATHS.authorize, async (c, limit) => {
    limit('anonymous', address(c));
    const query = new URL(c.req.url).searchParams;
    const client = clientOf(query.get('client_id') ?? '', config.signingKey);
    const redirectUri = query.get('redirect_uri') ?? '';
    if (client === null) throw error('invalid_request', 'client_id is not a client registered with this server');
    if (!client.redirectUris.some((uri) => sameRedirect(uri, redirectUri))) throw error('invalid_request', 'redirect_uri is not one the client registered');
    /** A fault goes back as JSON, never to the redirect URI: anyone can register one, so a redirect on error would make this server an open redirector. */
    const back = (problem: OAuthError): Response => oauthError(400, problem);
    const challenge = query.get('code_challenge') ?? '';
    if (query.get('response_type') !== 'code') return back({ error: 'invalid_request', description: 'response_type must be code' });
    if (query.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) return back({ error: 'invalid_request', description: 'PKCE with S256 is required' });
    const target = query.get('resource');
    if (target !== null && target.replace(/\/$/, '') !== resource) return back({ error: 'invalid_target', description: `the only resource here is ${resource}` });
    const returnsTo = new URL(redirectUri);
    const login: AgentLogin = {
      client: client.id, name: client.name, host: isLoopback(returnsTo) ? null : returnsTo.hostname, redirectUri, challenge, state: query.get('state'), scopes: readScopes(query.get('scope')),
      locale: localeOf(c.req.header('accept-language')),
    };
    const { google, cookie } = host.signIn(login, query.get('login_hint'));
    const response = page(bridgePage(login.locale, google), OAUTH_PAGE_CSP);
    response.headers.append('set-cookie', cookie);
    return response;
  });

  route('POST', AGENT_PATHS.consent, async (c, limit) => {
    limit('anonymous', address(c));
    if (c.req.header('origin') !== issuer) throw error('forbidden', 'the consent form must come from this server');
    const form = new URLSearchParams(await readText(c.req.raw));
    const id = form.get('consent') ?? '';
    if (cookieOf(c.req.raw, CONSENT_COOKIE) !== id) throw error('invalid_request', 'this consent did not start in this browser: start again from the AI');
    const pending = consents.take(id, clock.now());
    if (pending === null) throw error('invalid_request', 'this consent has expired: start again from the AI');
    const { login, user } = pending;
    const back = new URL(login.redirectUri);
    if (login.state !== null) back.searchParams.set('state', login.state);
    back.searchParams.set('iss', issuer);
    const allowed = form.get('decision') === 'allow';
    if (allowed) {
      const scopes = login.scopes.filter((scope) => scope === 'vault.read' || form.get('status') === 'on');
      const code = randomCode();
      codes.issue(code, { user, login: { ...login, scopes } }, clock.now());
      back.searchParams.set('code', code);
    } else {
      back.searchParams.set('error', 'access_denied');
    }
    const response = page(agentDonePage(login.locale, login.name, allowed, back.toString()), OAUTH_PAGE_CSP);
    response.headers.append('set-cookie', `${CONSENT_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);
    return response;
  });

  route('POST', AGENT_PATHS.token, async (c, limit) => {
    limit('agent', address(c));
    const asked = readAgentTokenRequest(new URLSearchParams(await readText(c.req.raw)));
    if ('error' in asked) return oauthError(asked.error === 'invalid_client' ? 401 : 400, asked);
    try {
      return tokenResponse(exchange(asked));
    } catch (thrown) {
      if (isOAuthError(thrown)) return oauthError(thrown.error === 'invalid_client' ? 401 : 400, thrown);
      throw thrown;
    }
  });

  function exchange(asked: AgentTokenRequest): { grant: Grant; secret: string } {
    const now = clock.now() as Timestamp;
    const secret = newSecret();
    if (asked.grant_type === 'authorization_code') {
      const code = codes.take(asked.code, now);
      if (code === null || code.login.client !== asked.client_id || code.login.redirectUri !== asked.redirect_uri || s256(asked.code_verifier) !== code.login.challenge) {
        throw oauth('invalid_grant', 'the code, its verifier, the client or the redirect_uri does not match');
      }
      const { login } = code;
      const grant: Grant = {
        id: randomUUID() as GrantId, user: code.user, client: 'mcp', createdAt: now, lastUsedAt: now, revokedAt: null,
        agent: { name: login.name, host: login.host ?? 'localhost', client: hashSecret(login.client), scopes: login.scopes },
      };
      store.write((tx) => {
        if (tx.accounts.account(code.user) === null) throw oauth('invalid_grant', 'this account no longer exists');
        tx.accounts.createGrant(grant, hashSecret(secret));
      });
      return { grant, secret };
    }
    const found = isSecret(asked.refresh_token) ? store.read.grantBySecret(hashSecret(asked.refresh_token)) : null;
    if (found === null || found.client !== 'mcp' || found.agent === null || !isLive(found, now) || store.read.account(found.user) === null) {
      throw oauth('invalid_grant', 'this connection is no longer valid: connect Meng again');
    }
    if (found.agent.client !== hashSecret(asked.client_id)) throw oauth('invalid_grant', 'this refresh token belongs to another client');
    store.write((tx) => {
      tx.accounts.rotateGrant(found.id, hashSecret(secret));
      tx.accounts.touchGrant(found.id, now);
    });
    return { grant: found, secret };
  }
  function tokenResponse({ grant, secret }: { grant: Grant; secret: string }): Response {
    const scopes = (grant.agent as AgentGrant).scopes;
    const now = clock.now();
    const accessToken = signToken({
      typ: 'agent', sub: grant.user, grant: grant.id, scope: scopes.join(' '), iat: Math.floor(now / 1000), exp: Math.floor((now + AGENT_TOKEN_MS) / 1000),
    }, config.signingKey);
    return new Response(writeAgentToken({ accessToken, expiresIn: AGENT_TOKEN_MS / 1000, refreshToken: secret, scopes }), {
      status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', pragma: 'no-cache' },
    });
  }

  const unauthorized = (description: string): Response => new Response(JSON.stringify({ error: 'invalid_token', error_description: description }), {
    status: 401,
    headers: { 'content-type': 'application/json', 'www-authenticate': `Bearer resource_metadata="${resourceMetadata}", scope="vault.read vault.status", error="invalid_token"` },
  });
  const notAllowed = async (c: Ctx, limit: Limit): Promise<Response> => {
    limit('anonymous', address(c));
    return new Response(null, { status: 405, headers: { allow: 'POST' } });
  };
  route('GET', AGENT_PATHS.mcp, notAllowed);
  route('DELETE', AGENT_PATHS.mcp, notAllowed);
  route('POST', AGENT_PATHS.mcp, async (c, limit) => {
    const request = c.req.raw;
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== issuer) throw error('forbidden', 'this origin may not call /mcp');
    const now = clock.now() as Timestamp;
    const bearer = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '');
    const claims = bearer === null ? null : verifyToken(bearer[1], config.signingKey, now);
    if (claims === null || claims.typ !== 'agent') {
      limit('agent', address(c));
      return unauthorized('connect Meng to read the notebook');
    }
    const grant = store.read.grant(claims.grant);
    if (grant === null || grant.client !== 'mcp' || grant.user !== claims.sub || !isLive(grant, now) || store.read.account(grant.user) === null) {
      limit('agent', address(c));
      return unauthorized('this connection was revoked or has expired: connect Meng again');
    }
    limit('read', `a:${grant.id}`);
    host.seen(grant.user);
    if (utcDay(grant.lastUsedAt) !== utcDay(now)) store.write((tx) => tx.accounts.touchGrant(grant.id, now));
    const message = readRpc(parseJson(await readText(request)));
    if (message === null) return rpc(400, writeRpcError(null, RPC_ERRORS.invalidRequest, 'expected one JSON-RPC 2.0 message'));
    if (message.kind !== 'request') return new Response(null, { status: 202 });
    const scopes = claims.scope.split(' ');
    const answer = await answerOf(message.id, message.method, message.params, grant, scopes, limit);
    return rpc(200, answer);
  });

  async function answerOf(id: RpcId, method: string, params: Record<string, unknown>, grant: Grant, scopes: string[], limit: Limit): Promise<string> {
    switch (method) {
      case 'initialize': return writeRpcResult(id, initializeResult(params.protocolVersion, { name: 'meng', version: SERVER_NAME_VERSION, instructions: INSTRUCTIONS }));
      case 'ping': return writeRpcResult(id, {});
      case 'tools/list': return writeRpcResult(id, { tools: TOOLS });
      case 'tools/call': {
        const call = readToolCall(params);
        if (typeof call === 'string') return writeRpcResult(id, toolResult({ error: call }, true));
        if (call.tool === 'set_word_status') {
          if (!scopes.includes('vault.status')) return writeRpcResult(id, toolResult({ error: 'The user did not allow this AI to change word status. They can connect Meng again and allow it, or change it in the Meng webapp.' }, true));
          limit('write', `a:${grant.id}`);
        }
        try {
          return writeRpcResult(id, toolResult(await runTool(call, grant.user)));
        } catch (thrown) {
          if (isMengError(thrown)) return writeRpcResult(id, toolResult({ error: thrown.message }, true));
          throw thrown;
        }
      }
      default: return writeRpcError(id, RPC_ERRORS.methodNotFound, `no method ${method}`);
    }
  }

  async function runTool(call: ToolCall, user: UserId): Promise<unknown> {
    const library = store.read.library(user);
    switch (call.tool) {
      case 'list_words': {
        const page = await library.words({
          cursor: call.cursor, limit: call.limit, sort: call.sort, ...(call.status === null ? {} : { statuses: [call.status] }), ...(call.search === null ? {} : { search: call.search }),
        });
        return {
          words: page.items.map(({ word, meaning, spots, lookups, lastLookupAt }) => ({ word: word.lemma, status: word.status, meaning, sentences: spots, lookups, lastLookedUpAt: iso(lastLookupAt) })),
          next: page.next,
        };
      }
      case 'get_word': {
        const lemma = lemmaKey(call.word);
        const detail = await library.word(lemma);
        if (detail === null) throw error('not_found', `"${call.word}" is not in the user's Meng notebook. list_words shows the words it holds.`);
        const examples = await library.lookups({ cursor: null, limit: EXAMPLES, hidden: 'exclude', mode: 'word', lemma });
        const { summary } = detail;
        return {
          word: summary.word.lemma, status: summary.word.status, meaning: summary.meaning, sentences: summary.spots, lookups: summary.lookups, lastLookedUpAt: iso(summary.lastLookupAt),
          forms: detail.forms, dictionary: detail.dictionary.map(({ wordKey, phonetic, translation }) => ({ form: wordKey, phonetic, translation })),
          examples: examples.items.map((lookup) => ({ ...lookupOf(lookup), explanation: explanationOf(lookup) })), moreExamples: examples.next !== null,
        };
      }
      case 'list_lookups': {
        const page = await library.lookups({
          cursor: call.cursor, limit: call.limit, hidden: 'exclude', ...(call.mode === null ? {} : { mode: call.mode }), ...(call.search === null ? {} : { search: call.search }),
        });
        const since = call.since;
        const kept = since === null ? page.items : page.items.filter((lookup) => lookup.capturedAt >= since);
        return { lookups: kept.map(lookupOf), next: kept.length < page.items.length ? null : page.next };
      }
      case 'set_word_status': {
        const lemma = lemmaKey(call.word);
        if (await library.word(lemma) === null) throw error('not_found', `"${call.word}" is not in the user's Meng notebook.`);
        const now = clock.now() as Timestamp;
        const [result] = host.vault(user, 'mcp').append([{ id: newChangeId(now), at: now, kind: 'word.status', lemma, status: call.status }]).results;
        if (result?.status === 'rejected') throw error('invalid_request', `Meng refused the change (${result.code}).`);
        return { word: lemma, status: call.status };
      }
    }
  }

  return {
    consent(login, account) {
      const id = randomCode();
      consents.issue(id, { user: account.user, login }, clock.now());
      const ask = { name: login.name, host: login.host, email: account.email ?? '', consent: id, status: login.scopes.includes('vault.status') };
      const response = page(consentPage(login.locale, ask), CONSENT_PAGE_CSP);
      response.headers.append('set-cookie', `${CONSENT_COOKIE}=${id}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${CONSENT_MS / 1000}`);
      return response;
    },
    refused(login) {
      const back = new URL(login.redirectUri);
      back.searchParams.set('error', 'access_denied');
      if (login.state !== null) back.searchParams.set('state', login.state);
      back.searchParams.set('iss', issuer);
      return redirect(back.toString());
    },
  };
}

const SERVER_NAME_VERSION = '1';
const INSTRUCTIONS = 'Meng is the user\'s English vocabulary notebook. It holds every word and passage they looked up while reading web pages and PDFs, the sentence each came from, '
  + 'and the Vietnamese meaning Meng gave. The user is usually a Vietnamese learner of English: use what they actually read to explain, quiz and give practice, '
  + 'and answer in the language the user writes in.';
const CONSENT_COOKIE = '__Host-meng-consent';

/** The site of a page, never its full address: an address can name a private document. */
function lookupOf(lookup: Lookup): Record<string, unknown> {
  const { answer } = lookup;
  return {
    text: lookup.text, mode: lookup.mode, word: lookup.lemma, sentence: lookup.context.sentence,
    meaning: answer?.kind === 'word' ? answer.meaning : answer?.kind === 'passage' ? answer.translation : null,
    page: pageOf(lookup.page), lookedUpAt: iso(lookup.capturedAt),
  };
}
const explanationOf = ({ answer }: Lookup): unknown =>
  (answer === null || answer.kind === 'unparsed' ? null : answer.sections.map(({ label, text }) => ({ label, text })));
function pageOf(page: PageRef): { title: string; site: string | null } {
  const url = page.url;
  let site: string | null = null;
  if (url !== null) {
    try {
      const parsed = new URL(url);
      site = parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.hostname : null;
    } catch {
      site = null;
    }
  }
  return { title: page.title, site: page.kind === 'pdf' && site === null ? 'PDF' : site };
}
const iso = (at: number): string => new Date(at).toISOString();

function redirectOf(uri: string): URL | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '') return null;
  return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url)) ? url : null;
}
const isLoopback = (url: URL): boolean => url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
/** A loopback redirect matches on any port (RFC 8252, section 7.3): a native client picks a free port each time. */
function sameRedirect(registered: string, asked: string): boolean {
  if (registered === asked) return true;
  const [a, b] = [redirectOf(registered), redirectOf(asked)];
  if (a === null || b === null || !isLoopback(a) || a.protocol !== 'http:' || b.protocol !== 'http:') return false;
  return a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
}
function clientOf(clientId: string, key: string): { id: string; name: string; redirectUris: string[] } | null {
  const match = /^mcp_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(clientId);
  if (match === null) return null;
  const expected = mac(key, `agent-client:${match[1]}`);
  const given = Buffer.from(match[2], 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const value = parseJson(Buffer.from(match[1], 'base64url').toString()) as { n?: unknown; r?: unknown } | undefined;
  if (typeof value?.n !== 'string' || !Array.isArray(value.r) || !value.r.every((uri) => typeof uri === 'string')) return null;
  return { id: clientId, name: value.n, redirectUris: value.r as string[] };
}
const localeOf = (header: string | undefined): PageLocale => (/^\s*vi\b/i.test(header ?? '') ? 'vi' : 'en');
const isLive = (grant: Grant, now: number): boolean => grant.revokedAt === null && now - grant.lastUsedAt <= GRANT_IDLE_MS;
const utcDay = (at: number): number => Math.floor(at / 86_400_000);
const base64url = (value: Buffer | string): string => Buffer.from(value).toString('base64url');
const mac = (key: string, input: string): Buffer => createHmac('sha256', key).update(input).digest();
const error = (code: MengError['code'], message: string): MengError => ({ code, message });
const isMengError = (value: unknown): value is MengError =>
  typeof value === 'object' && value !== null && typeof (value as MengError).code === 'string' && typeof (value as MengError).message === 'string' && !(value instanceof Error);
const oauth = (code: OAuthError['error'], description: string): OAuthError => ({ error: code, description });
const isOAuthError = (value: unknown): value is OAuthError => typeof value === 'object' && value !== null && typeof (value as OAuthError).error === 'string' && typeof (value as OAuthError).description === 'string';
const oauthError = (status: number, problem: OAuthError): Response =>
  new Response(writeOAuthError(problem), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
/** Not `Response.redirect`, whose headers cannot take the cookie that the callback clears. */
const redirect = (location: string): Response => new Response(null, { status: 302, headers: { location } });
const rpc = (status: number, body: string): Response => new Response(body, { status, headers: { 'content-type': 'application/json' } });
const page = (html: string, csp: string): Response =>
  new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
/** Reads at most `BODY_BYTES`, counting as the bytes arrive, so a chunked body with no length cannot make the server buffer it whole. */
async function readText(request: Request): Promise<string> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > BODY_BYTES) throw error('too_large', `the body is over ${BODY_BYTES} bytes`);
  if (request.body === null) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > BODY_BYTES) {
      await reader.cancel().catch(() => {});
      throw error('too_large', `the body is over ${BODY_BYTES} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
function cookieOf(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}
