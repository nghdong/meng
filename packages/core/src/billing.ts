import type { FundKey, LedgerEntry, LedgerPrincipal, LookupId, Open, PayerSource, Principal, ProviderId, QuotaConfig, Timestamp, TokenUsage, UsageReport } from '@meng/domain';
import { LIFETIME } from '@meng/domain';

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
const monthOf = (at: Timestamp): string => new Date(at).toISOString().slice(0, 7);

export interface Gate { key: FundKey; limit: number }
export function gatesOf(principal: LedgerPrincipal, payer: Open<PayerSource>, at: Timestamp, quota: QuotaConfig): Gate[] {
  if (payer === 'byok') return [];
  const gates: Gate[] = [];
  if (payer === 'personal_quota' && principal.kind === 'user') gates.push({ key: { owner: `q_${principal.quota}`, period: dayOf(at) }, limit: quota.personalPerDay });
  if (payer === 'anonymous_pool') {
    if (principal.kind === 'guest') gates.push({ key: { owner: `g_${principal.guest}`, period: LIFETIME }, limit: quota.guestLifetime });
    gates.push({ key: { owner: 'pool', period: dayOf(at) }, limit: quota.anonymousPoolPerDay });
  }
  gates.push({ key: { owner: 'project', period: monthOf(at) }, limit: quota.projectPerMonth });
  return gates;
}
export function payerOf(principal: Principal, quota: QuotaConfig | null): Extract<PayerSource, 'anonymous_pool' | 'personal_quota'> | null {
  if (quota === null) return null;
  return principal.kind === 'guest' ? 'anonymous_pool' : 'personal_quota';
}

export function reserve(ledger: LedgerTx, hold: LedgerEntry, quota: QuotaConfig): 'reserved' | { exhausted: FundKey } | 'exists' {
  if (ledger.entry(hold.lookupId) !== null) return 'exists';
  const gates = gatesOf(hold.principal, hold.receipt.payer, hold.at, quota);
  const full = gates.find((gate) => ledger.used(gate.key) + hold.units > gate.limit);
  if (full !== undefined) return { exhausted: full.key };
  ledger.insert({ ...hold, outcome: 'reserved' });
  for (const gate of gates) ledger.add(gate.key, hold.units);
  return 'reserved';
}
export function settle(ledger: LedgerTx, lookupId: LookupId, final: { outcome: 'completed' | 'aborted'; usage: TokenUsage; costMicroUsd: number | null }): 'settled' | 'exists' {
  const entry = ledger.entry(lookupId);
  if (entry?.outcome !== 'reserved') return 'exists';
  ledger.close(lookupId, { outcome: final.outcome, receipt: { ...entry.receipt, usage: final.usage, costMicroUsd: final.costMicroUsd }, units: entry.units });
  return 'settled';
}
export function release(ledger: LedgerTx, lookupId: LookupId, quota: QuotaConfig): 'released' | 'exists' {
  const entry = ledger.entry(lookupId);
  if (entry?.outcome !== 'reserved') return 'exists';
  ledger.remove(lookupId);
  for (const gate of gatesOf(entry.principal, entry.receipt.payer, entry.at, quota)) ledger.add(gate.key, -entry.units);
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
