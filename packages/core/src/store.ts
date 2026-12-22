import type {
  Budget, ChangeId, GrantId, DictionaryEntry, Entity, ErasedLookup, ExportPage, FundView, IgnoreRule, LedgerPrincipal, LemmaKey, LibraryReads, LoggedChange, Lookup,
  LookupId, LookupKeys, PayerSource, QuotaConfig, RecallCandidate, Rev, Timestamp, TokenUsage, UserId, VaultHead, Word, WordKey,
} from '@meng/domain';
import type { Account, AccountsTx, Grant } from './accounts.ts';
import type { LedgerTx } from './billing.ts';
import type { ActivityReads, ActivityTx } from './activity.ts';
import type { ReportReads, ReportsTx } from './reports.ts';
import type { AdminReads } from './admin.ts';
import type { HeldReads, HeldTx } from './held.ts';
import type { GroupReads, GroupsTx } from './group.ts';

type NotPromise<T> = T extends PromiseLike<unknown> ? never : T;

export interface Store {
  write<T>(work: (tx: Tx) => NotPromise<T>): T;
  readonly read: Reads;
  close(): void;
}
export interface Tx { vault(owner: UserId): VaultTx; ledger: LedgerTx; accounts: AccountsTx; reports: ReportsTx; activity: ActivityTx; held: HeldTx; groups: GroupsTx }

export interface VaultTx {
  head(): VaultHead;
  bytes(): number;
  nextRev(now: Timestamp): Rev;
  lookup(id: LookupId): Lookup | ErasedLookup | null;
  word(lemma: LemmaKey): Word | null;
  dictionary(word: WordKey): DictionaryEntry | null;
  ignoreRule(scope: 'page' | 'host', value: string): IgnoreRule | null;
  hasChange(id: ChangeId): boolean;
  related(keys: LookupKeys): RecallCandidate[];
  /** The live lookups past the `kept` newest by `LookupIndex.keptAt` (then by id), oldest first, at most `limit`. */
  lookupsBeyond(kept: number, limit: number): LookupId[];
  putLookup(lookup: Lookup, index: LookupIndex): void;
  assignLookup(id: LookupId, assigned: { lemma: LemmaKey | null; hidden: boolean }, rev: Rev): void;
  eraseLookup(tombstone: ErasedLookup): void;
  putWord(word: Word): void;
  putDictionary(entry: DictionaryEntry): void;
  putIgnoreRule(rule: IgnoreRule): void;
  log(change: LoggedChange): void;
}
/** `keptAt`: when the lookup was made, as the server can vouch for it, which orders the lookups a capped vault keeps. */
export interface LookupIndex { keys: LookupKeys; raw: string | null; keptAt: Timestamp }

export interface Reads extends ReportReads, ActivityReads, AdminReads, HeldReads, GroupReads {
  account(user: UserId): Account | null;
  grantBySecret(secretHash: string): Grant | null;
  grant(id: GrantId): Grant | null;
  grants(user: UserId): Grant[];
  changedSince(owner: UserId, after: Rev, limit: number): { entities: Entity[]; head: VaultHead };
  library(owner: UserId): LibraryReads;
  exportPage(owner: UserId, cursor: string | null, limit: number): ExportPage;
  funds(principal: LedgerPrincipal, quota: QuotaConfig, now: Timestamp): FundView[];
  budget(quota: QuotaConfig, now: Timestamp): Budget;
  usage(day: string): Array<{ payer: PayerSource; model: string; lookups: number; usage: TokenUsage; costMicroUsd: number | null }>;
}
