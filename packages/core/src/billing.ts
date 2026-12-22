import type { FundKey, GroupId, LedgerEntry, LedgerPrincipal, LookupId, PayerSource, Principal, ProviderId, QuotaConfig, QuotaKey, Timestamp, TokenUsage, UsageReport } from '@meng/domain';
import { HELD_KEY, LIFETIME } from '@meng/domain';

export interface LedgerTx {
  entry(lookupId: LookupId): LedgerEntry | null;
  insert(entry: LedgerEntry): void;
  close(lookupId: LookupId, final: Pick<LedgerEntry, 'outcome' | 'receipt' | 'units'>): void;
  remove(lookupId: LookupId): void;
  used(key: FundKey): number;
  add(key: FundKey, delta: number): void;
  reserved(olderThan: Timestamp): LedgerEntry[];
  byokRows(principal: LedgerPrincipal, day: string): number;
  addGuestUsage(day: string, provider: ProviderId, model: string, usage: TokenUsage): void;
}

export const STREAM_DEADLINE_MS = 120_000;
export const STALE_AFTER_MS = 2 * STREAM_DEADLINE_MS;
export const BYOK_ROWS_PER_DAY = 2_000;
export const OTHER_MODEL = 'other';
const modelOf = (model: string, knownModels: ReadonlySet<string>): string => (knownModels.has(model) ? model : OTHER_MODEL);

export const dayOf = (at: Timestamp): string => new Date(at).toISOString().slice(0, 10);
export const monthOf = (at: Timestamp): string => new Date(at).toISOString().slice(0, 7);

/** What one ledger row adds to one counter. It follows from the row alone, so a row can be taken back whatever the limits are by then. */
export interface Charge { key: FundKey; amount: number }
export function chargesOf({ principal, receipt, at, units, group }: Pick<LedgerEntry, 'principal' | 'receipt' | 'at' | 'units' | 'group'>): Charge[] {
  const { payer } = receipt;
  if (payer === 'byok') return [];
  if (payer === 'held_key') {
    if (principal.kind !== 'user') return [];
    return keyCharges(principal.quota, receipt.costMicroUsd, at);
  }
  if (payer === 'group_key') {
    if (principal.kind !== 'user' || group === undefined) return [];
    const period = dayOf(at);
    return [
      ...keyCharges(group.lead, receipt.costMicroUsd, at), { key: { owner: groupFund(group.id), period }, amount: 1 },
      { key: { owner: memberFund(group.id, principal.quota), period }, amount: 1 },
    ];
  }
  const charges: Charge[] = [];
  if (payer === 'personal_quota' && principal.kind === 'user') charges.push({ key: { owner: `q_${principal.quota}`, period: dayOf(at) }, amount: units });
  if (payer === 'anonymous_pool') {
    if (principal.kind === 'guest') charges.push({ key: { owner: `g_${principal.guest}`, period: LIFETIME }, amount: units });
    charges.push({ key: { owner: 'pool', period: dayOf(at) }, amount: units });
  }
  charges.push({ key: { owner: 'project', period: monthOf(at) }, amount: units });
  return charges;
}
const keyCharges = (owner: QuotaKey, costMicroUsd: number | null, at: Timestamp): Charge[] => [
  { key: { owner: heldFund(owner), period: dayOf(at) }, amount: 1 }, { key: { owner: heldFund(owner), period: monthOf(at) }, amount: costMicroUsd ?? 0 },
];
export const groupFund = (group: GroupId): `n_${string}` => `n_${group}`;
export const memberFund = (group: GroupId, member: QuotaKey): `n_${string}` => `n_${group}:${member}`;
export const heldFund = (owner: QuotaKey): `h_${string}` => `h_${owner}`;

export type LimitOf = (key: FundKey) => number;
export const poolLimits = (quota: QuotaConfig): LimitOf => ({ owner }) =>
  (owner === 'project' ? quota.projectPerMonth : owner === 'pool' ? quota.anonymousPoolPerDay : owner.startsWith('g_') ? quota.guestLifetime : quota.personalPerDay);
export const heldLimits = (capMicroUsd: number): LimitOf => ({ period }) => (period.length === MONTH_LENGTH ? capMicroUsd : HELD_KEY.lookupsPerDay);
export const groupLimits = (capMicroUsd: number, { size, perDay }: { size: number; perDay: number }): LimitOf => (key) =>
  (key.owner.startsWith('h_') ? heldLimits(capMicroUsd)(key) : key.owner.includes(':') ? perDay : size * perDay);
const MONTH_LENGTH = 'YYYY-MM'.length;

export function payerOf(principal: Principal, quota: QuotaConfig | null): Extract<PayerSource, 'anonymous_pool' | 'personal_quota'> | null {
  if (quota === null) return null;
  return principal.kind === 'guest' ? 'anonymous_pool' : 'personal_quota';
}

export function reserve(ledger: LedgerTx, hold: LedgerEntry, limitOf: LimitOf): 'reserved' | { exhausted: FundKey } | 'exists' {
  if (ledger.entry(hold.lookupId) !== null) return 'exists';
  const charges = chargesOf(hold);
  const full = charges.find(({ key, amount }) => ledger.used(key) + amount > limitOf(key));
  if (full !== undefined) return { exhausted: full.key };
  ledger.insert({ ...hold, outcome: 'reserved' });
  for (const { key, amount } of charges) ledger.add(key, amount);
  return 'reserved';
}
/** A row whose cost was held as an estimate moves its counters to the real cost. */
export function settle(ledger: LedgerTx, lookupId: LookupId, final: { outcome: 'completed' | 'aborted'; usage: TokenUsage; costMicroUsd: number | null }): 'settled' | 'exists' {
  const entry = ledger.entry(lookupId);
  if (entry?.outcome !== 'reserved') return 'exists';
  const receipt = { ...entry.receipt, usage: final.usage, costMicroUsd: final.costMicroUsd };
  ledger.close(lookupId, { outcome: final.outcome, receipt, units: entry.units });
  const before = chargesOf(entry);
  chargesOf({ ...entry, receipt }).forEach(({ key, amount }, index) => {
    if (amount !== before[index].amount) ledger.add(key, amount - before[index].amount);
  });
  return 'settled';
}
export function release(ledger: LedgerTx, lookupId: LookupId): 'released' | 'exists' {
  const entry = ledger.entry(lookupId);
  if (entry?.outcome !== 'reserved') return 'exists';
  ledger.remove(lookupId);
  for (const { key, amount } of chargesOf(entry)) ledger.add(key, -amount);
  return 'released';
}
export function closeStale(ledger: LedgerTx, olderThan: Timestamp): number {
  let closed = 0;
  for (let page = ledger.reserved(olderThan); page.length > 0; page = ledger.reserved(olderThan)) {
    for (const entry of page) ledger.close(entry.lookupId, { outcome: 'aborted', receipt: entry.receipt, units: entry.units });
    closed += page.length;
  }
  return closed;
}
export function recordByok(ledger: LedgerTx, entry: LedgerEntry, knownModels: ReadonlySet<string>): 'recorded' | 'exists' | 'capped' {
  if (ledger.entry(entry.lookupId) !== null) return 'exists';
  if (ledger.byokRows(entry.principal, entry.day) >= BYOK_ROWS_PER_DAY) return 'capped';
  ledger.insert({ ...entry, receipt: { ...entry.receipt, payer: 'byok', model: modelOf(entry.receipt.model, knownModels) }, outcome: 'completed', units: 0 });
  return 'recorded';
}
export function recordGuestUsage(ledger: LedgerTx, reports: UsageReport[], knownModels: ReadonlySet<string>, now: Timestamp): void {
  for (const report of reports) ledger.addGuestUsage(dayOf(now), report.provider, modelOf(report.model, knownModels), report.usage);
}
