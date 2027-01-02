import { sayOf } from './say.ts';
import { sha256 } from './sha256.ts';

type Brand<T, B extends string> = T & { readonly __brand: B };

export type LookupId = Brand<string, 'LookupId'>;
export type ChangeId = Brand<string, 'ChangeId'>;
export type UserId = Brand<string, 'UserId'>;
export type GuestId = Brand<string, 'GuestId'>;
export type GrantId = Brand<string, 'GrantId'>;
export type QuotaKey = Brand<string, 'QuotaKey'>;
export type GroupId = Brand<string, 'GroupId'>;
export type ClientId = 'extension' | 'web' | 'mcp';
/** What an AI connected over MCP may do: read the vault, nothing more. */
export const AGENT_SCOPES = ['vault.read'] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];
export type Timestamp = Brand<number, 'EpochMs'>;
/** The first moment of the next day on the server, whose day is the UTC day: when the lookups of a day open again. */
export const nextDay = (now: number): Timestamp => ((Math.floor(now / 86_400_000) + 1) * 86_400_000) as Timestamp;
export type Rev = Brand<number, 'Rev'>;
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type Open<T extends string> = T | (string & { readonly __open?: never });

export type ProviderId = 'anthropic' | 'openai' | 'google';
export const DICTIONARY_SOURCES = ['google_gtx', 'google_dict', 'free_dictionary'] as const;
export type DictionarySourceId = (typeof DICTIONARY_SOURCES)[number];

export const LIMITS = {
  text: 3000, sentence: 600, paragraph: 2000, neighbor: 800, title: 300, url: 2000, anchorContext: 32, raw: 20_000, lemma: 64,
  model: 64, tokens: 10_000_000,
  forms: 50,
} as const;

export interface Capture {
  id: LookupId;
  text: string;
  context: { sentence: string; paragraph: string; before: string; after: string };
  page: PageRef;
  anchor: TextQuoteAnchor | null;
  capturedAt: Timestamp;
}
export type PageRef =
  | { kind: 'web'; url: string; title: string }
  | { kind: 'pdf'; fingerprint: string; url: string | null; title: string; pageIndex: number };
export interface TextQuoteAnchor { exact: string; prefix: string; suffix: string }

export type LemmaKey = Brand<string, 'LemmaKey'>;
export type WordKey = Brand<string, 'WordKey'>;
export function lemmaKey(text: string): LemmaKey { return nameOf(normalizeText(text)) as LemmaKey; }
export function wordKey(text: string): WordKey { return nameOf(normalizeText(text)) as WordKey; }
export function isLemmaKey(text: string): text is LemmaKey { return lemmaKey(text) === text && hasLetterOrDigit(text); }
const hasLetterOrDigit = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);
const normalizeText = (text: string): string => text
  .toLowerCase()
  .replace(/[^\P{Cc}\p{White_Space}]/gu, '')
  .normalize('NFC')
  .replace(/\p{White_Space}+/gu, ' ').replace(/^ | $/g, '');
const nameOf = (normalized: string): string =>
  normalized.replace(/[\u2018\u2019]/g, "'").replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');

export type PageKey = Brand<string, 'PageKey'>;
export type PlaceKey = Brand<string, 'PlaceKey'>;
export type SpotKey = Brand<string, 'SpotKey'>;
export type LookupKeys =
  | { mode: 'word'; pageKey: PageKey; placeKey: PlaceKey; spotKey: SpotKey; wordKey: WordKey }
  | { mode: 'passage'; pageKey: PageKey; placeKey: PlaceKey; spotKey: SpotKey };
export const KEYS_VERSION = 2;
export function deriveKeys(capture: Capture): LookupKeys {
  const pageKey = pageKeyOf(capture.page);
  const text = normalizeText(capture.text);
  if (modeOf(capture) === 'word') {
    const word = nameOf(text) as WordKey;
    const sentence = normalizeText(capture.context.sentence);
    const spotKey = `${word}\u0001${hash(sentence === '' ? capture.id : sentence)}` as SpotKey;
    return { mode: 'word', pageKey, placeKey: placeKeyOf(pageKey, capture, spotKey), spotKey, wordKey: word };
  }
  const spotKey = `\u0002${hash(text)}` as SpotKey;
  return { mode: 'passage', pageKey, placeKey: placeKeyOf(pageKey, capture, spotKey), spotKey };
}
export function pageKeyOf(page: PageRef): PageKey {
  if (page.kind === 'pdf') return `pdf:${page.fingerprint}` as PageKey;
  const url = page.url.split('#', 1)[0];
  const query = url.indexOf('?');
  if (query === -1) return url as PageKey;
  const kept = url.slice(query + 1).split('&').filter((param) => param !== '' && !isTracking(param.split('=', 1)[0]));
  return (kept.length === 0 ? url.slice(0, query) : `${url.slice(0, query)}?${kept.join('&')}`) as PageKey;
}
export const TRACKING_PARAMS = { prefixes: ['utm_'], names: ['fbclid', 'gclid'] } as const;
const isTracking = (name: string): boolean =>
  TRACKING_PARAMS.prefixes.some((prefix) => name.startsWith(prefix)) || TRACKING_PARAMS.names.some((tracked) => tracked === name);
function modeOf(capture: Capture): 'word' | 'passage' {
  if (sayOf(capture) !== null) return 'passage';
  const normalized = normalizeText(capture.text);
  const isWord = hasLetterOrDigit(normalized) && normalized.split(' ').length <= 3 && [...normalized].length <= 40 && !/[.!?;:]/.test(normalized);
  return isWord ? 'word' : 'passage';
}
/** Whether the word was looked up alone, as one typed in the quick window or the text of a button is: its sentence holds nothing but the word. */
export const isLone = ({ text, context }: Pick<Capture, 'text'> & { context: Pick<Capture['context'], 'sentence'> }): boolean => addsNothing(text, context.sentence);
/** Whether `text` says nothing beside `word`: it is empty, or the word again with other marks or capitals. */
export const addsNothing = (word: string, text: string): boolean => ['', lettersOf(word)].includes(lettersOf(text));
const lettersOf = (text: string): string => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
function placeKeyOf(pageKey: PageKey, { page, anchor }: Capture, spotKey: SpotKey): PlaceKey {
  if (anchor === null) return hash(JSON.stringify([pageKey, spotKey])) as PlaceKey;
  const pageIndex = page.kind === 'pdf' ? [page.pageIndex] : [];
  return hash(JSON.stringify([pageKey, ...pageIndex, anchor.exact, anchor.prefix, anchor.suffix])) as PlaceKey;
}
const utf8 = new TextEncoder();
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function hash(input: string): string {
  const digest = sha256(utf8.encode(input));
  let out = '';
  for (let i = 0; i < 15; i += 3) {
    const n = (digest[i] << 16) | (digest[i + 1] << 8) | digest[i + 2];
    out += BASE64URL[n >> 18] + BASE64URL[(n >> 12) & 63] + BASE64URL[(n >> 6) & 63] + BASE64URL[n & 63];
  }
  return out + BASE64URL[digest[15] >> 2] + BASE64URL[(digest[15] & 3) << 4];
}
export function newLookupId(at: Timestamp): LookupId { return uuidv7(at) as LookupId; }
export function newChangeId(at: Timestamp): ChangeId { return uuidv7(at) as ChangeId; }
function uuidv7(at: Timestamp): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  for (let i = 5, ms: number = at; i >= 0; i--, ms = Math.floor(ms / 256)) bytes[i] = ms % 256;
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type ContractId = `${'word' | 'passage'}@${number}`;
export interface AnswerSection { key: string; label: string; text: string }
export type Answer =
  | { kind: 'word'; contract: ContractId; meaning: string; lemma: LemmaKey | null; sections: AnswerSection[] }
  | { kind: 'passage'; contract: ContractId; translation: string; sections: AnswerSection[] }
  | { kind: 'unparsed'; contract: ContractId; raw: string };

/** 'byok': a key on the person's device, which the server never sees. 'held_key': the person's own key, held at Meng (`HeldKeyView`).
 *  'group_key': the key that the lead of the person's group holds at Meng (`JoinedGroup`). */
export const PAYER_SOURCES = ['anonymous_pool', 'personal_quota', 'byok', 'held_key', 'group_key'] as const;
export type PayerSource = (typeof PAYER_SOURCES)[number];
export interface TokenUsage { input: number; output: number; cacheRead: number; cacheWrite: number }
export interface Receipt { payer: Open<PayerSource>; provider: Open<ProviderId>; model: string; usage: TokenUsage; costMicroUsd: number | null }

/** `mode` is how the server answered the lookup when it stored it. */
export interface LookupFacts {
  readonly id: LookupId;
  readonly mode: 'word' | 'passage';
  readonly capturedAt: Timestamp;
  readonly committedAt: Timestamp;
  readonly text: string;
  readonly context: Capture['context'];
  readonly page: PageRef;
  readonly anchor: TextQuoteAnchor | null;
  readonly answer: Answer | null;
  readonly aiError: Open<ErrorCode> | null;
  readonly receipt: Receipt | null;
  readonly reusedFrom: LookupId | null;
}
export type Lookup = LookupFacts & { rev: Rev; hidden: boolean } & ({ mode: 'word'; lemma: LemmaKey } | { mode: 'passage'; lemma: null });
export interface ErasedLookup { id: LookupId; rev: Rev; erasedAt: Timestamp }
export function captureOf({ id, text, context, page, anchor, capturedAt }: LookupFacts): Capture {
  return { id, text, context, page, anchor, capturedAt };
}

export const WORD_STATUSES = ['learning', 'known', 'skipped'] as const;
export type WordStatus = (typeof WORD_STATUSES)[number];
export interface Word { lemma: LemmaKey; rev: Rev; status: Open<WordStatus> }

export interface DictionaryEntry {
  wordKey: WordKey; rev: Rev; sources: Open<DictionarySourceId>[]; translation: string | null; phonetic: string | null;
  senses: { pos: string; terms: string[] }[]; definitions: { pos: string; gloss: string; example: string | null }[]; fetchedAt: Timestamp;
}
/** For scope 'host', `value` is the lowercase host name. `subdomains` applies only to 'host'. */
export interface IgnoreRule { scope: 'page' | 'host'; value: string; subdomains: boolean; ignored: boolean; rev: Rev }

export type Entity =
  | { type: 'lookup'; value: Lookup }
  | { type: 'lookup.erased'; value: ErasedLookup }
  | { type: 'word'; value: Word }
  | { type: 'dictionary'; value: DictionaryEntry }
  | { type: 'ignore'; value: IgnoreRule };
export type EntityFamily = 'lookup' | 'word' | 'dictionary' | 'ignore';
export type EntityRef =
  | { family: 'lookup'; id: LookupId } | { family: 'word'; lemma: LemmaKey }
  | { family: 'dictionary'; wordKey: WordKey } | { family: 'ignore'; scope: 'page' | 'host'; value: string };
export function refOf(entity: Entity): EntityRef {
  switch (entity.type) {
    case 'lookup':
    case 'lookup.erased': return { family: 'lookup', id: entity.value.id };
    case 'word': return { family: 'word', lemma: entity.value.lemma };
    case 'dictionary': return { family: 'dictionary', wordKey: entity.value.wordKey };
    case 'ignore': return { family: 'ignore', scope: entity.value.scope, value: entity.value.value };
  }
}
export function revOf(entity: Entity): Rev { return entity.value.rev; }

export type Digest = Brand<number, 'Digest'>;
export const DIGEST_MODULUS = 2 ** 48;
export function entityStamp(ref: EntityRef, rev: Rev): number {
  const digest = sha256(utf8.encode(`${ref.family}\n${keyOf(ref)}\n${rev}`));
  return digest.subarray(0, 6).reduce((stamp, byte) => stamp * 256 + byte, 0);
}
function keyOf(ref: EntityRef): string {
  switch (ref.family) {
    case 'lookup': return ref.id;
    case 'word': return ref.lemma;
    case 'dictionary': return ref.wordKey;
    case 'ignore': return `${ref.scope}\n${ref.value}`;
  }
}
export function moveDigest(digest: Digest, removed: number | null, added: number | null): Digest {
  return ((digest - (removed ?? 0) + (added ?? 0) + DIGEST_MODULUS) % DIGEST_MODULUS) as Digest;
}

/** explained: `raw` is the AI's text. `answer` is the caller's parse, for display. The server parses `raw` again when it stores it. */
export type DraftResult =
  | { kind: 'explained'; raw: string; contract: ContractId; answer: Answer; receipt: Receipt }
  | { kind: 'reused'; from: LookupId; answer: Answer }
  | { kind: 'none'; aiError: Open<ErrorCode> | null };
export interface LookupDraft { capture: Capture; result: DraftResult }

export type ChangeBody =
  | { kind: 'word.status'; lemma: LemmaKey; status: WordStatus }
  | { kind: 'lookup.lemma'; lookupId: LookupId; lemma: LemmaKey }
  | { kind: 'lookup.hidden'; lookupId: LookupId; hidden: boolean }
  | { kind: 'lookup.erase'; lookupId: LookupId }
  | { kind: 'ignore.rule'; scope: 'page' | 'host'; value: string; subdomains: boolean; ignored: boolean };
export type Change = { id: ChangeId; at: Timestamp } & ChangeBody;
export type Actor = { kind: 'user'; client: ClientId };
export type LoggedChange = Change & { actor: Actor };
export type ChangeResult =
  | { id: ChangeId; status: 'applied' }
  | { id: ChangeId; status: 'duplicate' }
  | { id: ChangeId; status: 'rejected'; code: Open<ErrorCode> };

export type ImportEntity =
  | { type: 'lookup'; value: Omit<LookupFacts, 'committedAt'> & { lemma: LemmaKey | null; hidden: boolean } }
  | { type: 'word'; value: Omit<Word, 'rev'> }
  | { type: 'dictionary'; value: Omit<DictionaryEntry, 'rev'> }
  | { type: 'ignore'; value: Omit<IgnoreRule, 'rev'> };
export function toImportEntity(entity: Entity): ImportEntity | null {
  switch (entity.type) {
    case 'lookup': {
      const { rev, committedAt, ...value } = entity.value;
      return { type: 'lookup', value };
    }
    case 'lookup.erased': return null;
    case 'word': return { type: 'word', value: { lemma: entity.value.lemma, status: entity.value.status } };
    case 'dictionary': {
      const { rev, ...value } = entity.value;
      return { type: 'dictionary', value };
    }
    case 'ignore': {
      const { rev, ...value } = entity.value;
      return { type: 'ignore', value };
    }
  }
}
export function draftToImportEntity({ capture, result }: LookupDraft): ImportEntity {
  const answer = result.kind === 'none' ? null : result.answer;
  const mode = answer === null ? modeOf(capture) : answer.contract.startsWith('passage@') ? 'passage' : 'word';
  return {
    type: 'lookup',
    value: {
      id: capture.id, mode, capturedAt: capture.capturedAt, text: capture.text, context: capture.context, page: capture.page, anchor: capture.anchor,
      answer,
      aiError: result.kind === 'none' ? result.aiError : null,
      receipt: result.kind === 'explained' ? result.receipt : null,
      reusedFrom: result.kind === 'reused' ? result.from : null,
      lemma: null,
      hidden: false,
    },
  };
}

/** Error codes, their HTTP status, and the actions a client may offer, in priority order. `http: 0` marks a client-only code. */
export type ErrorAction = 'sign_in' | 'wait' | 'retry' | 'update_client' | 'update_server' | 'use_own_key' | 'fix_key';
export const ERRORS = {
  unauthenticated: { http: 401, actions: ['sign_in'] },     session_expired: { http: 401, actions: ['sign_in'] },   forbidden: { http: 403, actions: [] },
  invalid_request: { http: 422, actions: [] },              too_large: { http: 413, actions: [] },                  not_found: { http: 404, actions: [] },
  client_too_old: { http: 426, actions: ['update_client'] }, rate_limited: { http: 429, actions: ['wait'] },
  quota_exhausted: { http: 429, actions: ['wait', 'use_own_key'] },
  anonymous_limit_reached: { http: 429, actions: ['sign_in', 'use_own_key'] },
  budget_paused: { http: 503, actions: ['wait', 'use_own_key'] },
  project_quota_off: { http: 403, actions: ['use_own_key'] },
  capacity_exhausted: { http: 503, actions: ['wait'] },     provider_unavailable: { http: 502, actions: ['retry'] }, provider_refused: { http: 502, actions: [] },
  in_progress: { http: 409, actions: ['wait'] },            already_processed: { http: 409, actions: [] },          internal: { http: 500, actions: ['retry'] },
  vault_full: { http: 507, actions: [] },                   shutting_down: { http: 503, actions: ['retry'] },
  offline: { http: 0, actions: ['retry'] },                 interrupted: { http: 0, actions: ['retry'] },           key_rejected: { http: 0, actions: ['fix_key'] },
  held_key_taken: { http: 409, actions: [] },
  held_keys_full: { http: 409, actions: [] },               held_keys_closed: { http: 403, actions: [] },           held_key_rejected: { http: 422, actions: [] },
  no_held_key: { http: 409, actions: [] },                  invite_expired: { http: 410, actions: [] },              group_full: { http: 409, actions: [] },
  leads_group: { http: 409, actions: [] },                  in_other_group: { http: 409, actions: [] },               group_blocked: { http: 403, actions: [] },
  server_too_old: { http: 0, actions: ['update_server'] },
  // The server refused a guest token because too many came from the client's address this hour (`guest_grant`). The device says so instead of "too fast".
  guest_grant_limited: { http: 0, actions: ['wait'] },
} as const satisfies Record<string, { http: number; actions: readonly ErrorAction[] }>;
export type ErrorCode = keyof typeof ERRORS;
export interface MengError { code: Open<ErrorCode>; message: string; retryAt?: Timestamp; detail?: Json }
export function actionsFor(code: Open<ErrorCode>): readonly ErrorAction[] {
  return Object.hasOwn(ERRORS, code) ? ERRORS[code as ErrorCode].actions : ['retry'];
}
/** Codes the server returns for one draft or one imported entity, and returns again unchanged on a resend. Every other code means retry later. */
export const FINAL_ITEM_ERRORS = ['invalid_request', 'too_large', 'forbidden', 'not_found', 'vault_full'] as const satisfies readonly ErrorCode[];
export function entityBytes(row: Entity | LoggedChange, raw: string | null = null): number {
  const json = !('type' in row) ? JSON.stringify(row) : row.type === 'lookup.erased' ? '' : JSON.stringify(row.value);
  return 128 + utf8.encode(json).length + (raw === null ? 0 : utf8.encode(raw).length);
}

export type Principal = { kind: 'guest'; guest: GuestId } | { kind: 'user'; user: UserId; quota: QuotaKey };
/** `grant` is null for a guest. */
export interface Session { principal: Principal; client: ClientId; actor: Actor; grant: GrantId | null }
export type LedgerPrincipal = { kind: 'guest'; guest: GuestId } | { kind: 'user'; quota: QuotaKey };
export const LIFETIME = 'lifetime';
/** `h_` plus the quota key of the owner of a held key: its month counts micro USD, its days count lookups. `n_` plus a group counts the
 *  lookups of the group, and with `:` and a member's quota key those of that member. Every other counter counts units. */
export interface FundKey { owner: `q_${string}` | `g_${string}` | `h_${string}` | `n_${string}` | 'pool' | 'project'; period: string }
/** A 'byok' row is inserted closed, with `units` 0, at most `BYOK_ROWS_PER_DAY` per identity per day.
 *  A 'held_key' or 'group_key' row has `units` 0 too, since it spends nothing of Meng's, and `receipt.costMicroUsd` is `HELD_KEY.holdMicroUsd` until the real cost is known. */
export interface LedgerEntry {
  lookupId: LookupId; at: Timestamp; day: string; principal: LedgerPrincipal; receipt: Receipt;
  contract: ContractId; outcome: 'reserved' | 'completed' | 'aborted'; units: number;
  /** On a 'group_key' row only: the group, and the quota key of its lead, whose held key pays. */
  group?: { id: GroupId; lead: QuotaKey };
}
export interface QuotaConfig {
  guestLifetime: number; anonymousPoolPerDay: number; personalPerDay: number;
  projectPerMonth: number;
  weights: { word: number; passage: number };
}
