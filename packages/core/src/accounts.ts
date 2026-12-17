import { createHmac } from 'node:crypto';
import type { AgentScope, ClientId, GrantId, QuotaKey, Timestamp, UserId } from '@meng/domain';

export interface Identity { provider: 'google'; subject: string }
export interface Account { user: UserId; quota: QuotaKey; email: string | null }
export interface Grant { id: GrantId; user: UserId; client: ClientId; agent: AgentGrant | null; createdAt: Timestamp; lastUsedAt: Timestamp; revokedAt: Timestamp | null }
/** Set on an 'mcp' grant only. `client` is the OAuth `client_id` the AI registered with; a refresh must come with the same one. */
export interface AgentGrant { name: string; host: string; client: string; scopes: AgentScope[] }

export function quotaKeyOf(quotaSalt: string, identity: Identity): QuotaKey {
  return hmac(quotaSalt, `${identity.provider}:${identity.subject}`).toString('base64url') as QuotaKey;
}

export function userIdOf(quotaSalt: string, identity: Identity, closed: number): UserId {
  return hmac(quotaSalt, `user:${identity.provider}:${identity.subject}:${closed}`).subarray(0, 16).toString('base64url') as UserId;
}
const hmac = (key: string, message: string): Buffer => createHmac('sha256', key).update(message).digest();

export interface AccountsTx {
  /** Not derived from `signingKey`: rotating the signing key must not reset used quota. */
  quotaSalt(): string;
  closedAccounts(quota: QuotaKey): number;
  findOrCreateUser(identity: Identity, quota: QuotaKey, email: string | null): Account;
  account(user: UserId): Account | null;
  deleteUser(user: UserId): void;
  createGrant(grant: Grant, secretHash: string): void;
  grant(id: GrantId): Grant | null;
  touchGrant(id: GrantId, at: Timestamp): void;
  /** An 'mcp' grant's refresh token works once: each refresh stores the hash of the next one. */
  rotateGrant(id: GrantId, secretHash: string): void;
  revokeGrant(id: GrantId, at: Timestamp): void;
}
