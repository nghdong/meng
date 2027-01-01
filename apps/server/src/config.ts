import type { DictionarySourceId, ProviderId, QuotaConfig } from '@meng/domain';
import { DICTIONARY_SOURCES } from '@meng/domain';
import { ANTHROPIC_API_URL } from '@meng/providers';
import { ALERT_LOG_NAME } from './alarm.ts';
import { KMS_KEY_NAME } from './kms.ts';

export interface ServerConfig {
  publicUrl: string;
  dbFile: string;
  port: number;
  signingKey: string;
  idp: { kind: 'google'; clientId: string; clientSecret: string };
  /** `guestNetworkPercent`: see `guestNetworks`. It is not in `quota`, which `/v1/config` shows to everyone. */
  project: { provider: ProviderId; apiKey: string; model: string; baseUrl: string; quota: QuotaConfig; guestNetworkPercent: number } | null;
  vaultBytes: number;
  lookupsKept: number;
  trustedProxyHops: number;
  extensionIds: string[];
  dictionary: Record<DictionarySourceId, { enabled: boolean; order: number }>;
  minExtension: string;
  /** The release this server was built as, which `/v1/config` reports. The image sets it from its build argument. */
  version: string;
  /** The verified Google emails, lowercased, whose webapp sessions may open the admin page. Empty: nobody may. */
  admins: string[];
  /** Keys that people send to Meng, sealed with `kmsKey`. Null without `MENG_KMS_KEY`: this instance holds none and offers none.
   *  `mode`: 'closed' takes no new key, and 'paused' also uses none of those it holds. `backupDays`: how long a backup keeps a deleted key. */
  held: { kmsKey: string; mode: HeldMode; max: number; backupDays: number | null } | null;
  /** The log of Google Cloud Logging that hears when lookups on Meng's own key stop working. Null: nobody is told. */
  alertLog: string | null;
}
const HELD_MODES = ['open', 'closed', 'paused'] as const;
export type HeldMode = (typeof HELD_MODES)[number];

export const DEFAULT_EXTENSION_IDS: readonly string[] = [];

export const ENV = {
  MENG_PUBLIC_URL: { required: true, default: null },
  MENG_SIGNING_KEY: { required: true, default: null },
  GOOGLE_CLIENT_ID: { required: true, default: null },
  GOOGLE_CLIENT_SECRET: { required: true, default: null },
  MENG_DB: { required: false, default: '/data/meng.sqlite' },
  MENG_PORT: { required: false, default: '8787' },
  MENG_TRUSTED_PROXY_HOPS: { required: true, default: null },
  MENG_EXTENSION_IDS: { required: false, default: null },
  MENG_MIN_EXTENSION: { required: false, default: '0.0.0' },
  MENG_DICTIONARY_OFF: { required: false, default: '' },
  ANTHROPIC_API_KEY: { required: false, default: null },
  MENG_MODEL: { required: false, default: 'claude-haiku-5-5' },
  ANTHROPIC_BASE_URL: { required: false, default: ANTHROPIC_API_URL },
  MENG_PROJECT_UNITS_PER_MONTH: { required: 'with_project', default: null },
  MENG_PERSONAL_UNITS_PER_DAY: { required: false, default: '30' },
  MENG_GUEST_UNITS_LIFETIME: { required: false, default: '10' },
  MENG_GUEST_POOL_UNITS_PER_DAY: { required: false, default: '1000' },
  MENG_GUEST_NETWORK_PERCENT: { required: false, default: '20' },
  MENG_UNITS_PER_WORD: { required: false, default: '1' },
  MENG_UNITS_PER_PASSAGE: { required: false, default: '3' },
  MENG_VAULT_BYTES: { required: false, default: '268435456' },
  MENG_LOOKUPS_KEPT: { required: false, default: '0' },
  MENG_ADMIN_EMAILS: { required: false, default: '' },
  MENG_KMS_KEY: { required: false, default: null },
  MENG_HELD_KEYS: { required: false, default: 'open' },
  MENG_HELD_KEYS_MAX: { required: false, default: '100' },
  MENG_BACKUP_DAYS: { required: false, default: null },
  MENG_ALERT_LOG: { required: false, default: null },
  MENG_VERSION: { required: false, default: 'dev' },
} as const satisfies Record<string, { required: boolean | 'with_project'; default: string | null }>;
export function parseConfig(env: Record<string, string | undefined>): ServerConfig {
  const value = (name: keyof typeof ENV): string | null => {
    const raw = env[name];
    if (raw !== undefined && raw !== '') return raw;
    if (ENV[name].required === true) throw new Error(`${name} is required`);
    return ENV[name].default;
  };
  const required = (name: keyof typeof ENV): string => {
    const read = value(name);
    if (read === null) throw new Error(`${name} is required`);
    return read;
  };
  const whole = (name: keyof typeof ENV, min: number, max = Number.MAX_SAFE_INTEGER): number => {
    const read = required(name);
    const number = /^[0-9]+$/.test(read) ? Number(read) : Number.NaN;
    if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${read}`);
    return number;
  };

  const publicUrl = required('MENG_PUBLIC_URL');
  let origin: string;
  try {
    origin = new URL(publicUrl).origin;
  } catch {
    throw new Error(`MENG_PUBLIC_URL must be a URL, got ${publicUrl}`);
  }
  if (origin === 'null' || origin !== publicUrl.replace(/\/+$/, '')) throw new Error(`MENG_PUBLIC_URL must be an origin such as https://meng.example.org, got ${publicUrl}`);
  const signingKey = required('MENG_SIGNING_KEY');
  if (signingKey.length < 32) throw new Error('MENG_SIGNING_KEY must be at least 32 characters');
  const extensionIds = (value('MENG_EXTENSION_IDS')?.split(',').map((id) => id.trim()).filter((id) => id !== '')) ?? [...DEFAULT_EXTENSION_IDS];
  if (extensionIds.length === 0) throw new Error('MENG_EXTENSION_IDS is required: no extension could sign in');
  const off = new Set((value('MENG_DICTIONARY_OFF') ?? '').split(',').map((id) => id.trim()).filter((id) => id !== ''));
  for (const id of off) if (!(DICTIONARY_SOURCES as readonly string[]).includes(id)) throw new Error(`MENG_DICTIONARY_OFF names an unknown source ${id}`);
  const dictionary = Object.fromEntries(DICTIONARY_SOURCES.map((id, order) => [id, { enabled: !off.has(id), order }])) as ServerConfig['dictionary'];

  const admins = [...new Set((value('MENG_ADMIN_EMAILS') ?? '').split(',').map((email) => email.trim().toLowerCase()).filter((email) => email !== ''))];
  for (const email of admins) if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error(`MENG_ADMIN_EMAILS must list email addresses, got ${email}`);

  const apiKey = value('ANTHROPIC_API_KEY');
  let project: ServerConfig['project'] = null;
  if (apiKey !== null) {
    if (value('MENG_PROJECT_UNITS_PER_MONTH') === null) throw new Error('MENG_PROJECT_UNITS_PER_MONTH is required when ANTHROPIC_API_KEY is set: the project spend cap never defaults to unlimited');
    const quota: QuotaConfig = {
      projectPerMonth: whole('MENG_PROJECT_UNITS_PER_MONTH', 0), personalPerDay: whole('MENG_PERSONAL_UNITS_PER_DAY', 0),
      guestLifetime: whole('MENG_GUEST_UNITS_LIFETIME', 0), anonymousPoolPerDay: whole('MENG_GUEST_POOL_UNITS_PER_DAY', 0),
      weights: { word: whole('MENG_UNITS_PER_WORD', 1), passage: whole('MENG_UNITS_PER_PASSAGE', 1) },
    };
    const baseUrl = required('ANTHROPIC_BASE_URL').replace(/\/+$/, '');
    if (!/^https?:\/\/[^/?#]+(\/[^?#]*)?$/.test(baseUrl)) throw new Error(`ANTHROPIC_BASE_URL must be an http or https URL, got ${baseUrl}`);
    project = { provider: 'anthropic', apiKey, model: required('MENG_MODEL'), baseUrl, quota, guestNetworkPercent: whole('MENG_GUEST_NETWORK_PERCENT', 1, 100) };
  }
  const kmsKey = value('MENG_KMS_KEY');
  if (kmsKey !== null && !KMS_KEY_NAME.test(kmsKey)) throw new Error(`MENG_KMS_KEY must be projects/…/locations/…/keyRings/…/cryptoKeys/…, got ${kmsKey}`);
  const asked = required('MENG_HELD_KEYS');
  const mode = HELD_MODES.find((one) => one === asked);
  if (mode === undefined) throw new Error(`MENG_HELD_KEYS must be one of ${HELD_MODES.join(', ')}, got ${asked}`);
  const held = kmsKey === null ? null
    : { kmsKey, mode, max: whole('MENG_HELD_KEYS_MAX', 0), backupDays: value('MENG_BACKUP_DAYS') === null ? null : whole('MENG_BACKUP_DAYS', 1, 3650) };
  const alertLog = value('MENG_ALERT_LOG');
  if (alertLog !== null && !ALERT_LOG_NAME.test(alertLog)) throw new Error(`MENG_ALERT_LOG must be projects/…/logs/…, got ${alertLog}`);
  return {
    publicUrl: origin, dbFile: required('MENG_DB'), port: whole('MENG_PORT', 1, 65_535), signingKey,
    idp: { kind: 'google', clientId: required('GOOGLE_CLIENT_ID'), clientSecret: required('GOOGLE_CLIENT_SECRET') },
    project, vaultBytes: whole('MENG_VAULT_BYTES', 1), lookupsKept: whole('MENG_LOOKUPS_KEPT', 0), trustedProxyHops: whole('MENG_TRUSTED_PROXY_HOPS', 0, 16), extensionIds, dictionary,
    minExtension: version('MENG_MIN_EXTENSION', required('MENG_MIN_EXTENSION')), admins, held, alertLog, version: required('MENG_VERSION'),
  };
}
function version(name: string, read: string): string {
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(read)) throw new Error(`${name} must be a version such as 1.4.2, got ${read}`);
  return read;
}
