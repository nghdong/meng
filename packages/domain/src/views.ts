import type {
  Capture, ChangeResult, ClientId, ContractId, DictionaryEntry, DictionarySourceId, Digest, DraftResult, Entity, EntityFamily, ErrorCode, GrantId, IgnoreRule,
  ImportEntity, LemmaKey, Lookup, LookupId, MengError, Open, PayerSource, ProviderId, QuotaConfig, Rev, Timestamp, TokenUsage, UserId, Word, WordKey, WordStatus,
} from './model.ts';
import type { HeldKeyCounts } from './held.ts';
import type { ReportDetail, ReportId, ReportImageType, ReportKind } from './report.ts';

type Brand<T, B extends string> = T & { readonly __brand: B };
export type SyncCursor = Brand<string, 'SyncCursor'>;
export interface Page<T> { items: T[]; next: string | null }

export interface VaultHead { rev: Rev; digests: Partial<Record<EntityFamily, Digest>> }
export interface SyncPage { entities: Entity[]; cursor: SyncCursor; more: boolean; head: VaultHead | null }

/** A word's candidates are its live word-mode lookups that are not hidden. There is one row per lemma with at least one candidate.
 *  `search`: JS `toLowerCase` (not locale-aware), then a substring of the lemma or of a candidate's `text`. Never SQL LIKE or LOWER.
 *  No `statuses` means every status; an empty array keeps no row. `sort`: 'alpha' by lemma ascending, 'recent' by `lastLookupAt` descending,
 *  'most_looked' by `spots` descending, ties by lemma ascending. Strings compare by code point (`compareCodePoints`).
 *  The cursor is `JSON.stringify` of the last row's sort key: `[lemma]`, `[lastLookupAt, lemma]` or `[spots, lemma]`. A cursor of another sort → `invalid_request`. */
export interface WordQuery { cursor: string | null; limit: number; statuses?: WordStatus[]; search?: string; sort: 'most_looked' | 'recent' | 'alpha' }
/** Computed over the candidates. `word`: the lemma's `words` row, or else `{ lemma, rev: 0, status: 'learning' }`.
 *  `spots`: distinct spotKeys, that is, distinct sentences. `lookups`: the candidate count. `lastLookupAt`: the largest `capturedAt`.
 *  `meaning`: `answer.meaning` of the largest-id candidate with a 'word' answer, or null. */
export interface WordSummary { word: Word; spots: number; lookups: number; lastLookupAt: Timestamp; meaning: string | null }
/** `word(lemma)` returns null when the lemma has no candidate. `forms`: distinct wordKeys of every live word-mode lookup of the lemma, hidden ones included,
 *  in order of first sight by descending id, at most `LIMITS.forms`. `dictionary`: the entries of those forms in `forms` order, skipping forms without one. */
export interface WordDetail { summary: WordSummary; forms: WordKey[]; dictionary: DictionaryEntry[] }
/** Live lookups by descending id. This is how passage lookups and hidden lookups are read.
 *  `hidden`: 'exclude' only visible ones, 'only' only hidden ones, 'include' both.
 *  `search`: as in `WordQuery`, over `text`, its sentence, and the meaning ('word') or translation ('passage').
 *  `page`: only one page's lookups, given as a URL or `pdf:` plus the fingerprint. Both sides compare `pageKeyOf` through `pageKeyOfQuery`.
 *  `lemma`: only one lemma's lookups. The cursor is the last row's id. */
export interface LookupQuery {
  cursor: string | null; limit: number; mode?: 'word' | 'passage'; hidden: 'exclude' | 'include' | 'only'; search?: string; page?: string; lemma?: LemmaKey;
}

/** Read queries for the UI. Implemented by `store-sqlite` (server), `store-idb` (the device replica) and the webapp's HTTP client.
 *  The first two pass one contract suite on the same data with the same results, `next` strings included.
 *  One owner: on the server the vault of `owner`; on the device only the four replica stores, never drafts or `local`, and with no session an empty page or null.
 *  Each method clamps `limit` to 1 through `BATCH.page` of `@meng/wire`.
 *  `ignoreRules`: every rule, `ignored: false` included, by (scope, value) ascending. The cursor is `JSON.stringify([scope, value])` of the last row. */
export interface LibraryReads {
  words(query: WordQuery): Promise<Page<WordSummary>>;
  word(lemma: LemmaKey): Promise<WordDetail | null>;
  lookups(query: LookupQuery): Promise<Page<Lookup>>;
  ignoreRules(query: { cursor: string | null; limit: number }): Promise<Page<IgnoreRule>>;
}

/** `entities`: what the 'applied' changes just wrote. The client copies them into its replica without a pull. */
export interface AppendResult { results: ChangeResult[]; entities: Entity[] }

/** Every status but 'in_progress' is final: the draft leaves the queue.
 *  - saved: the vault holds a lookup with this id (just saved, saved before, or a tombstone).
 *  - replayed: the draft has no answer, and the vault already has an answer for that place in lookup `by`. Nothing more is stored.
 *  - in_progress: a quota lookup for this id is still running on the server. Send it again later.
 *  - rejected: the server will reject it the same way next time (`FINAL_ITEM_ERRORS`). */
export type DraftVerdict =
  | { id: LookupId; status: 'saved' }
  | { id: LookupId; status: 'replayed'; by: LookupId }
  | { id: LookupId; status: 'in_progress' }
  | { id: LookupId; status: 'rejected'; code: Open<ErrorCode> };
export interface PushDraftsResult { verdicts: DraftVerdict[]; entities: Entity[] }
/** `entities`: for each accepted entity, the copy the vault now holds under its key (just inserted, or held before). */
export interface ImportResult { added: number; rejected: Array<{ index: number; code: Open<ErrorCode> }>; entities: Entity[] }

/** The stream of `POST /v1/lookups`: zero or more 'section' events, then exactly one 'done'. A stream cut before 'done' leaves the outcome unknown to the client. */
export type LookupEvent =
  | { type: 'section'; key: string; label: string; append: string }
  | { type: 'done'; outcome: LookupOutcome };
/** `entities` is set if and only if the server stored the lookup. It is null for a guest, and for a signed-in caller whose vault is full.
 *  - answered: the AI just answered. `explained` is enough for the device to keep a draft when the server stored nothing.
 *  - unanswered: the AI failed, quota ran out, or the instance has no quota. A signed-in user's lookup is still stored, without an answer.
 *  - reused: the server stored a new lookup that copies the answer of a lookup of the same word in the same sentence.
 *  - replayed: the vault already has an answer for this place in lookup `by`. Nothing is stored under the new lookup's id. */
export type LookupOutcome =
  | { kind: 'answered'; explained: Extract<DraftResult, { kind: 'explained' }>; entities: Entity[] | null }
  | { kind: 'unanswered'; error: MengError; entities: Entity[] | null }
  | { kind: 'reused'; entities: Entity[] }
  | { kind: 'replayed'; by: LookupId; entities: Entity[] };

/** In `api.features` of `GET /v1/config` where the server translates a sentence of a video's subtitles. */
export const TRANSLATION_FEATURE = 'translations';
/** A whole sentence to translate for a reader who asked, as the subtitles of a video say it. It is no lookup: the server saves none of it, and `id` names its
 *  ledger row alone. `before` and `after`: the sentences around it. `title`: the video's. Its address is not sent. */
export interface SentenceDraft { id: LookupId; text: string; before: string; after: string; title: string }
/** What the prompt reads of such a sentence. It is never saved, so it names no page and no place. */
export const captureOfSentence = ({ id, text, before, after, title }: SentenceDraft, at: Timestamp): Capture =>
  ({ id, text, context: { sentence: text, paragraph: text, before, after }, page: { kind: 'web', url: '', title }, anchor: null, capturedAt: at });
export interface SentenceTranslation { translation: string; payer: Open<PayerSource> }

/** `complete` is false when the source is a replica not fully pulled. */
export interface ExportPage { entities: ImportEntity[]; next: string | null; complete: boolean }

export interface UsageReport { provider: ProviderId; model: string; usage: TokenUsage }

export interface FundView { owner: Open<'personal' | 'guest'>; used: number; limit: number; resetsAt: Timestamp | null }
/** `admin` is true only for a webapp session that the admin routes answer; an older server and every other session leave it out. */
export interface Me { principal: { kind: 'guest' } | { kind: 'user'; email: string | null; admin?: boolean }; funds: FundView[] }
/** `agent`: for an 'mcp' grant, the name the AI gave when it registered and the host it returns to, else null. */
export interface GrantView { id: GrantId; client: Open<ClientId>; agent: { name: string; host: string } | null; createdAt: Timestamp; lastUsedAt: Timestamp; current: boolean }
export interface Budget { period: string; used: number; limit: number }

/** The periods of the admin page, in UTC days like every quota: `day` is today, `week` this ISO week (Monday to Sunday) and `month` this calendar
 *  month. They are the periods of the active people counts, so the people seen in a period are counted once. */
export type AdminRange = 'day' | 'week' | 'month';
export interface AdminSplit { users: number; guests: number }
/** One bar of the admin page: an hour of today for `day`, a day otherwise. `lookups` and `people` come from the ledger: signed-in users with any
 *  payer, and guests on Meng's quota. `guestsOwnKey` counts the lookups that guests on their own key reported, known only per day (0 for an hour).
 *  `seen` is the active people count of that day, and null for an hour. `costMicroUsd` is what Meng's key cost; a user's own key costs Meng nothing. */
export interface AdminBucket { start: Timestamp; lookups: AdminSplit; guestsOwnKey: number; people: AdminSplit; seen: AdminSplit | null; units: number; costMicroUsd: number }
/** `seenToday` counts today's people with any signed call, the counts not yet written included; `runs` above 1 means it is an upper bound.
 *  `seen` counts the same over the whole period of `range`, and never fewer than `totals.people`, since everyone who looked up was seen.
 *  `budget` and `personalPerDay` are null on an instance with no project key. `heldKeys` is null on one that holds no keys, and absent from an older server. */
export interface AdminOverview {
  range: AdminRange; now: Timestamp; firstDay: string; lastDay: string;
  accounts: { total: number; joined: number };
  totals: { lookups: AdminSplit; guestsOwnKey: number; people: AdminSplit; units: number; costMicroUsd: number };
  buckets: AdminBucket[];
  seenToday: AdminSplit & { runs: number };
  seen: AdminSplit & { runs: number };
  allTime: AdminAllTime;
  budget: Budget | null;
  personalPerDay: number | null;
  heldKeys?: HeldKeyCounts | null;
}
/** The row of the admin page that does not follow the range. `accounts` and `joinedThisMonth` count the accounts there are, deleted ones gone.
 *  `extensions` counts the extension sessions used in the last `EXTENSION_ACTIVE_DAYS` days, and `guestsThisMonth` the guest tokens seen this
 *  month: together an estimate of the installs, since an install never opened calls nobody. `guestsLookedUp` counts the guest tokens with at
 *  least one lookup on Meng's quota, ever, and `guestLookups` those lookups; a guest on their own key has no ledger row. */
export interface AdminAllTime { accounts: number; joinedThisMonth: number; extensions: number; guestsThisMonth: number; guestsLookedUp: number; guestLookups: number }
export const EXTENSION_ACTIVE_DAYS = 30;
export interface AdminUsersQuery { range: AdminRange; cursor: string | null; limit: number }
/** One account on the admin page. It holds counts, never what the person looked up. `lastActiveAt` is the last use of any of its sessions,
 *  `devices` its live sessions per client, `usedToday` the units of today's quota, `saved` the lookups its vault keeps, and `series` its lookups
 *  in each bucket of the overview of the same range. */
export interface AdminUser {
  user: UserId; email: string | null; joinedAt: Timestamp; lastActiveAt: Timestamp | null; devices: { extension: number; web: number };
  lookups: number; ownKey: number; units: number; costMicroUsd: number; usedToday: number; saved: number; bytes: number; series: number[];
}
export interface AdminReportsQuery { cursor: string | null; limit: number }
/** A report on the admin page. `from` says whether an account or a guest sent it, never which account, and is null when the sender left
 *  "Tài khoản" out of the attached information. `excerpt`: the start of the message, at most `ADMIN_EXCERPT` code points; `images`: how many it holds. */
export interface AdminReport { id: ReportId; at: Timestamp; kind: Open<ReportKind>; from: Open<'user' | 'guest'> | null; excerpt: string; replyTo: string | null; images: number }
/** The whole report, with each image's type, name and weight; `GET /v1/admin/reports/{id}/images/{index}` carries the bytes of one. */
export interface AdminReportDetail {
  id: ReportId; at: Timestamp; keptUntil: Timestamp; kind: Open<ReportKind>; from: Open<'user' | 'guest'> | null; message: string; replyTo: string | null;
  details: ReportDetail[]; images: Array<{ type: Open<ReportImageType>; name: string; bytes: number }>;
}
/** `data`: the image's bytes in base64. */
export interface AdminReportImage { type: Open<ReportImageType>; name: string; data: string }
export const ADMIN_EXCERPT = 240;
/** `api.features`: names of parts added to /v1 after its first release. A client calls a new part only when the server lists it here.
 *  `payers.project`: the instance has a project key, so quota lookups exist. When it is false the client offers only BYOK, and `quota` is null. */
export interface RemoteConfig {
  api: { version: 1; features: string[] };
  server: { version: string };
  minClient: { extension: string };
  payers: { project: boolean };
  dictionary: Record<DictionarySourceId, { enabled: boolean; order: number }>;
  contracts: { word: ContractId; passage: ContractId };
  quota: QuotaConfig | null;
  /** How many lookups an account keeps; a newer lookup erases the oldest. 0 keeps all. Absent from a server older than this field. */
  lookupsKept?: number;
}
/** First line of an export file (NDJSON). Each later line is an `ImportEntity`. `complete` is false when the device exported a replica not fully pulled. */
export interface ExportHeader { format: 1; exportedAt: Timestamp; complete: boolean }
