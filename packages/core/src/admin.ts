import type { AdminBucket, AdminOverview, AdminRange, AdminSplit, AdminUser, Page, QuotaConfig, Timestamp } from '@meng/domain';
import type { ActivityCounts } from './activity.ts';
import { dayPeriod } from './activity.ts';
import type { Reads } from './store.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const DAYS: Record<AdminRange, number> = { day: 1, week: 7, month: 30 };

/** The time the admin page covers, `[from, to)`, cut into `buckets` of `bucketMs`: hours for `day`, UTC days otherwise. */
export interface AdminWindow { range: AdminRange; from: Timestamp; to: Timestamp; bucketMs: number; buckets: number; firstDay: string; lastDay: string }
export function adminWindow(range: AdminRange, now: Timestamp): AdminWindow {
  const midnight = Math.floor(now / DAY_MS) * DAY_MS;
  const days = DAYS[range];
  const from = (midnight - (days - 1) * DAY_MS) as Timestamp;
  const bucketMs = range === 'day' ? HOUR_MS : DAY_MS;
  return { range, from, to: (midnight + DAY_MS) as Timestamp, bucketMs, buckets: (days * DAY_MS) / bucketMs, firstDay: dayPeriod(from), lastDay: dayPeriod(now) };
}

/** The ledger in one bucket of a window: `bucket` is its index from 0. */
export interface LedgerBucket { bucket: number; lookups: AdminSplit; people: AdminSplit; units: number; costMicroUsd: number }
export type LedgerTotals = Omit<LedgerBucket, 'bucket'>;
/** What the admin page reads. Each returns aggregates bounded by the window, except `adminUsers`, a page of at most `BATCH.page` accounts. */
export interface AdminReads {
  ledgerBuckets(window: AdminWindow): LedgerBucket[];
  ledgerTotals(window: AdminWindow): LedgerTotals;
  guestsOwnKey(firstDay: string, lastDay: string): Array<{ day: string; lookups: number }>;
  accounts(joinedSince: Timestamp): { total: number; joined: number };
  /** Accounts by their lookups in the window, then by their last use. `cursor` is where the page starts. */
  adminUsers(window: AdminWindow, page: { cursor: string | null; limit: number; liveSince: Timestamp; now: Timestamp }): Page<AdminUser>;
}

/** `pending` gives what the in-memory counter has not written yet for a period, so today's numbers are live. */
export function adminOverview(reads: Reads, window: AdminWindow, opts: { now: Timestamp; quota: QuotaConfig | null; pending: (period: string) => ActivityCounts }): AdminOverview {
  const { now, quota, pending } = opts;
  const ledger = new Map(reads.ledgerBuckets(window).map((row) => [row.bucket, row]));
  const ownKey = new Map(reads.guestsOwnKey(window.firstDay, window.lastDay).map((row) => [row.day, row.lookups]));
  const daily = window.bucketMs === DAY_MS;
  const days = daily ? Array.from({ length: window.buckets }, (_, index) => dayPeriod((window.from + index * DAY_MS) as Timestamp)) : [];
  const today = dayPeriod(now);
  const seenDays = new Map(reads.activity([...new Set([...days, today])]).map((row) => [row.period, row]));
  const seenOf = (day: string): AdminSplit & { runs: number } => {
    const row = seenDays.get(day);
    const live = pending(day);
    return { users: (row?.seenUsers ?? 0) + live.seenUsers, guests: (row?.seenGuests ?? 0) + live.seenGuests, runs: (row?.runs ?? 0) + live.runs };
  };
  const buckets = Array.from({ length: window.buckets }, (_, index): AdminBucket => {
    const start = (window.from + index * window.bucketMs) as Timestamp;
    const row = ledger.get(index);
    const day = daily ? days[index] : null;
    const seen = day === null ? null : seenOf(day);
    return {
      start, lookups: row?.lookups ?? { users: 0, guests: 0 }, guestsOwnKey: day === null ? 0 : ownKey.get(day) ?? 0, people: row?.people ?? { users: 0, guests: 0 },
      seen: seen === null ? null : { users: seen.users, guests: seen.guests }, units: row?.units ?? 0, costMicroUsd: row?.costMicroUsd ?? 0,
    };
  });
  const totals = reads.ledgerTotals(window);
  return {
    range: window.range, now, firstDay: window.firstDay, lastDay: window.lastDay,
    accounts: reads.accounts(window.from),
    totals: { lookups: totals.lookups, guestsOwnKey: [...ownKey.values()].reduce((sum, value) => sum + value, 0), people: totals.people, units: totals.units, costMicroUsd: totals.costMicroUsd },
    buckets, seenToday: seenOf(today),
    budget: quota === null ? null : reads.budget(quota, now), personalPerDay: quota?.personalPerDay ?? null,
  };
}
