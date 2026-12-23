import { createHmac } from 'node:crypto';
import type { Store } from '@meng/core';
import type { HeldLane, KeySealer } from '@meng/core/held';
import { changeHeldKey, depositHeldKey, heldErrors, heldKeyView } from '@meng/core/held';
import type { HeldKeyChange, HeldKeyDeposit, HeldKeyStatus, MengError, Open, ProviderId, Timestamp, UserId } from '@meng/domain';
import { HELD_KEY, heldSecretProblem } from '@meng/domain';
import type { ProviderAdapter } from '@meng/providers';
import { explain } from '@meng/providers';
import type { ServerConfig } from './config.ts';

/** `providers`: the vendors a held key may be for, each at its fixed official address. */
export interface HeldParts { sealer: KeySealer; providers: Partial<Record<ProviderId, ProviderAdapter>> }
type HeldConfig = NonNullable<ServerConfig['held']>;
const CHECK_MS = 10_000;

const adapterOf = ({ providers }: HeldParts, provider: Open<ProviderId>): ProviderAdapter | undefined =>
  (Object.hasOwn(providers, provider) ? providers[provider as ProviderId] : undefined);

export function heldLane(config: HeldConfig, parts: HeldParts): HeldLane | null {
  if (config.mode === 'paused') return null;
  return {
    takes: ({ provider, model }) => adapterOf(parts, provider)?.models.includes(model) === true,
    async *explain({ key, capture, keys, signal }) {
      const adapter = adapterOf(parts, key.provider);
      let apiKey: string;
      try {
        if (adapter === undefined) throw new Error(`no adapter for ${key.provider}`);
        apiKey = await parts.sealer.open(key.sealed, key);
      } catch (thrown) {
        console.error(`a held key did not open: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
        yield { type: 'failed', code: 'provider_unavailable', sent: false };
        return;
      }
      yield* explain({ adapter, apiKey, model: key.model, capture, keys, signal });
    },
  };
}

/** Whether the sealer opens what it seals, which a wrong key name, role or scope breaks. */
export async function checkSealer({ sealer }: HeldParts): Promise<string | null> {
  const owner = { user: 'self-check' as UserId, provider: 'anthropic' as ProviderId };
  try {
    return await sealer.open(await sealer.seal('self-check', owner), owner) === 'self-check' ? null : 'a text just sealed did not open as it was';
  } catch (thrown) {
    return thrown instanceof Error ? thrown.message : String(thrown);
  }
}

export interface HeldRoutes {
  status(user: UserId): HeldKeyStatus;
  /** `stillLive` throws once the session is revoked. It runs right before the write, since the vendor and the key service may take seconds. */
  deposit(user: UserId, draft: HeldKeyDeposit, stillLive: () => void): Promise<HeldKeyStatus>;
  change(user: UserId, change: HeldKeyChange): HeldKeyStatus;
  delete(user: UserId): HeldKeyStatus;
}
export function heldRoutes(config: HeldConfig, parts: HeldParts, store: Store, clock: { now(): Timestamp }, signingKey: string): HeldRoutes {
  const fingerprintOf = (secret: string): string => createHmac('sha256', signingKey).update(`held-key:${secret}`).digest('base64url');
  const invalid = (message: string): MengError => ({ code: 'invalid_request', message });
  function status(user: UserId): HeldKeyStatus {
    const now = clock.now();
    const key = store.read.heldKey(user);
    const account = store.read.account(user);
    const full = key === null && store.read.heldKeyCounts(now).total >= config.max;
    return {
      accepting: config.mode !== 'open' ? 'closed' : full ? 'full' : 'open',
      key: key === null || account === null ? null : heldKeyView(key, store.read.heldSpend(account.quota, now), config.mode === 'paused', now),
      offers: Object.values(parts.providers).flatMap((adapter) => (adapter === undefined ? [] : [{ provider: adapter.id, models: [...adapter.models] }])),
      backupDays: config.backupDays,
    };
  }
  return {
    status,
    async deposit(user, { provider, model, secret, capMicroUsd }, stillLive) {
      if (config.mode !== 'open') throw heldErrors.closed;
      const adapter = adapterOf(parts, provider);
      if (adapter?.models.includes(model) !== true) throw invalid('this server holds no key for that vendor and model');
      if (!isCap(capMicroUsd)) throw invalid('capMicroUsd: not one of the caps');
      if (heldSecretProblem(provider, secret) !== null) throw invalid('secret: not an API key of this vendor');
      if (status(user).accepting === 'full') throw heldErrors.full;
      const verdict = await adapter.check({ apiKey: secret }, AbortSignal.timeout(CHECK_MS));
      if (verdict === 'key_rejected') throw heldErrors.rejected;
      if (verdict === 'unreachable') throw { code: 'provider_unavailable', message: 'the vendor did not answer, so the key was not checked' } satisfies MengError;
      const sealed = await parts.sealer.seal(secret, { user, provider });
      if (await parts.sealer.open(sealed, { user, provider }) !== secret) throw new Error('a key just sealed did not open as it was');
      stillLive();
      store.write((tx) => depositHeldKey(tx, { user, provider, model, sealed, fingerprint: fingerprintOf(secret), hint: secret.slice(-HELD_KEY.hintLength), capMicroUsd }, config.max, clock.now()));
      return status(user);
    },
    change(user, change) {
      if (change.capMicroUsd !== undefined && !isCap(change.capMicroUsd)) throw invalid('capMicroUsd: not one of the caps');
      store.write((tx) => changeHeldKey(tx, user, change));
      return status(user);
    },
    delete(user) {
      store.write((tx) => tx.held.delete(user));
      return status(user);
    },
  };
}
const isCap = (amount: number): boolean => (HELD_KEY.caps as readonly number[]).includes(amount);
