import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Identity } from '@meng/core/accounts';
import type { GrantId, GuestId, MengError, Timestamp, UserId } from '@meng/domain';
import type { ServerConfig } from './config.ts';

export interface IdentityProvider {
  authorizeUrl(request: { state: string; redirectUri: string; loginHint: string | null }): string;
  identify(request: { code: string; redirectUri: string }): Promise<{ identity: Identity; email: string | null }>;
}

export const ACCESS_TOKEN_MS = 15 * 60_000;
export const GRANT_IDLE_MS = 180 * 86_400_000;

export type Claims =
  | { typ: 'access'; sub: UserId; grant: GrantId; iat: number; exp: number }
  | { typ: 'guest'; sub: GuestId; iat: number }
  /** An AI client's token: it works only at `/mcp`, never at `/v1`. `scope` is space-separated `AgentScope` names. */
  | { typ: 'agent'; sub: UserId; grant: GrantId; scope: string; iat: number; exp: number };
const SECRET_PREFIX = 'mgs_';

const base64url = (bytes: Buffer | string): string => Buffer.from(bytes).toString('base64url');
const HEADER = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
const mac = (key: string, input: string): Buffer => createHmac('sha256', key).update(input).digest();

export function signToken(claims: Claims, key: string): string {
  const body = `${HEADER}.${base64url(JSON.stringify(claims))}`;
  return `${body}.${base64url(mac(key, body))}`;
}
export function verifyToken(token: string, key: string, now: Timestamp): Claims | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== HEADER) return null;
  const signature = Buffer.from(parts[2], 'base64url');
  const expected = mac(key, `${parts[0]}.${parts[1]}`);
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;
  let claims: Partial<Claims & { exp: unknown }>;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString()) as typeof claims;
  } catch {
    return null;
  }
  if (typeof claims.sub !== 'string') return null;
  if (claims.typ === 'guest') return claims as Claims;
  if ((claims.typ === 'access' || claims.typ === 'agent') && typeof claims.grant === 'string' && typeof claims.exp === 'number' && claims.exp * 1000 > now) {
    if (claims.typ === 'agent' && typeof claims.scope !== 'string') return null;
    return claims as Claims;
  }
  return null;
}

export const newSecret = (): string => `${SECRET_PREFIX}${base64url(randomBytes(32))}`;
export const isSecret = (text: string): boolean => text.startsWith(SECRET_PREFIX) && !text.includes('.');
export const hashSecret = (secret: string): string => createHash('sha256').update(secret).digest('hex');
export const randomCode = (): string => base64url(randomBytes(32));
export const s256 = (verifier: string): string => base64url(createHash('sha256').update(verifier).digest());

/** Anyone can start a sign-in, and each one waits in memory: this bounds how many, and `AUTHORIZE_QUERY_MAX` how large. */
const ONE_TIME_CODES_MAX = 10_000;
export const AUTHORIZE_QUERY_MAX = 4096;

export class OneTimeCodes<T> {
  readonly #entries = new Map<string, { value: T; expires: number }>();
  readonly #ttlMs: number;
  constructor(ttlMs: number) { this.#ttlMs = ttlMs; }
  issue(code: string, value: T, now: number): void {
    // Oldest first, since each lives equally long. At the cap the oldest goes, not the new one: refusing would let a flood close the sign-in for everyone.
    for (const [key, entry] of this.#entries) {
      if (entry.expires > now && this.#entries.size < ONE_TIME_CODES_MAX) break;
      this.#entries.delete(key);
    }
    this.#entries.set(code, { value, expires: now + this.#ttlMs });
  }
  take(code: string, now: number): T | null {
    const entry = this.#entries.get(code);
    this.#entries.delete(code);
    return entry === undefined || entry.expires <= now ? null : entry.value;
  }
}

const GOOGLE_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
/** `id_token` comes straight from Google's token endpoint over TLS, so the server checks `aud`, `iss` and `exp`
 *  without checking the signature (OpenID Connect Core, section 3.1.3.7). */
export function googleIdp(idp: ServerConfig['idp'], now: () => number = Date.now): IdentityProvider {
  const refused = (message: string): MengError => ({ code: 'forbidden', message: `google: ${message}` });
  return {
    authorizeUrl({ state, redirectUri, loginHint }) {
      // `select_account`: Google always shows its account chooser. Without it, one remembered account that said yes before is passed
      // through in half a second, so the user never sees which account signed in, and the sign-in window flashes by unread.
      const query = new URLSearchParams({ client_id: idp.clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email', prompt: 'select_account', state });
      if (loginHint !== null) query.set('login_hint', loginHint);
      return `${GOOGLE_AUTHORIZE}?${query}`;
    },
    async identify({ code, redirectUri }) {
      const response = await fetch(GOOGLE_TOKEN, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code, client_id: idp.clientId, client_secret: idp.clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
      });
      if (!response.ok) throw refused(`token endpoint answered ${response.status}`);
      const { id_token: idToken } = await response.json() as { id_token?: unknown };
      if (typeof idToken !== 'string') throw refused('no id_token');
      const claims = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString()) as Record<string, unknown>;
      if (claims.aud !== idp.clientId || !GOOGLE_ISSUERS.has(String(claims.iss)) || typeof claims.exp !== 'number' || claims.exp * 1000 <= now()) throw refused('id_token is not for this server');
      if (typeof claims.sub !== 'string' || claims.sub === '') throw refused('id_token has no subject');
      return { identity: { provider: 'google', subject: claims.sub }, email: claims.email_verified === true && typeof claims.email === 'string' ? claims.email : null };
    },
  };
}
