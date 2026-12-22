import type { AdminAllTime, AdminBucket, AdminOverview, AdminRange, AdminSplit, AdminUser, Page, QuotaConfig, Timestamp } from '@meng/domain';
import { EXTENSION_ACTIVE_DAYS } from '@meng/domain';
import type { ActivityCounts } from './activity.ts';
import { dayPeriod, monthPeriod, weekPeriod } from './activity.ts';
import type { Reads } from './store.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** The time the admin page covers, `[from, to)`, cut into `buckets` of `bucketMs`: the hours of today for `day`, else the UTC days of this ISO
 *  week or this month, the days still to come included, so a week always has its seven bars. `lastDay` is today: no ledger row lies past it. */
export interface AdminWindow { range: AdminRange; from: Timestamp; to: Timestamp; bucketMs: number; buckets: number; firstDay: string; lastDay: string }
export function adminWindow(range: AdminRange, now: Timestamp): AdminWindow {
  const midnight = Math.floor(now / DAY_MS) * DAY_MS;
  const date = new Date(midnight);
  const [from, days] = range === 'day' ? [midnight, 1]
    : range === 'week' ? [midnight - ((date.getUTCDay() + 6) % 7) * DAY_MS, 7]
    : [Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1), new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()];
  const bucketMs = range === 'day' ? HOUR_MS : DAY_MS;
  return { range, from: from as Timestamp, to: (from + days * DAY_MS) as Timestamp, bucketMs, buckets: (days * DAY_MS) / bucketMs, firstDay: dayPeriod(from as Timestamp), lastDay: dayPeriod(now) };
}
/** The period of the active people counts that a range covers. */
export const periodOfRange = (range: AdminRange, now: Timestamp): string => (range === 'day' ? dayPeriod(now) : range === 'week' ? weekPeriod(now) : monthPeriod(now));

/** The ledger in one bucket of a window: `bucket` is its index from 0. */
export interface LedgerBucket { bucket: number; lookups: AdminSplit; people: AdminSplit; units: number; costMicroUsd: number }
export type LedgerTotals = Omit<LedgerBucket, 'bucket'>;
/** What the admin page reads. Each returns aggregates bounded by the window, except `adminUsers`, a page of at most `BATCH.page` accounts. */
export interface AdminReads {
  ledgerBuckets(window: AdminWindow): LedgerBucket[];
  ledgerTotals(window: AdminWindow): LedgerTotals;
  guestsOwnKey(firstDay: string, lastDay: string): Array<{ day: string; lookups: number }>;
  accounts(joinedSince: Timestamp): { total: number; joined: number };
  /** The counts of `AdminAllTime` that the store holds; the guests seen this month come from the active people counts. */
  allTime(opts: { monthStart: Timestamp; extensionsSince: Timestamp }): Omit<AdminAllTime, 'guestsThisMonth'>;
  /** Accounts by their lookups in the window, then by their last use. `cursor` is where the page starts. */
  adminUsers(window: AdminWindow, page: { cursor: string | null; limit: number; liveSince: Timestamp; now: Timestamp }): Page<AdminUser>;
}

/** `pending` gives what the in-memory counter has not written yet for a period, so today's numbers are live. */
export function adminOverview(reads: Reads, window: AdminWindow, opts: { now: Timestamp; quota: QuotaConfig | null; holdsKeys: boolean; pending: (period: string) => ActivityCounts }): AdminOverview {
  const { now, quota, pending } = opts;
  const ledger = new Map(reads.ledgerBuckets(window).map((row) => [row.bucket, row]));
  const ownKey = new Map(reads.guestsOwnKey(window.firstDay, window.lastDay).map((row) => [row.day, row.lookups]));
  const daily = window.bucketMs === DAY_MS;
  const days = daily ? Array.from({ length: window.buckets }, (_, index) => dayPeriod((window.from + index * DAY_MS) as Timestamp)) : [];
  const today = dayPeriod(now);
  const period = periodOfRange(window.range, now);
  const month = monthPeriod(now);
  const seenDays = new Map(reads.activity([...new Set([...days, today, period, month])]).map((row) => [row.period, row]));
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
  const seen = seenOf(period);
  const monthStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1) as Timestamp;
  const stored = reads.allTime({ monthStart, extensionsSince: (now - EXTENSION_ACTIVE_DAYS * DAY_MS) as Timestamp });
  return {
    range: window.range, now, firstDay: window.firstDay, lastDay: window.lastDay,
    accounts: reads.accounts(window.from),
    totals: { lookups: totals.lookups, guestsOwnKey: [...ownKey.values()].reduce((sum, value) => sum + value, 0), people: totals.people, units: totals.units, costMicroUsd: totals.costMicroUsd },
    buckets, seenToday: seenOf(today),
    // The counting started after the ledger, so a period may hold lookups of people it never saw: someone who looked up opened Meng.
    seen: { users: Math.max(seen.users, totals.people.users), guests: Math.max(seen.guests, totals.people.guests), runs: seen.runs },
    allTime: { ...stored, guestsThisMonth: seenOf(month).guests },
    budget: quota === null ? null : reads.budget(quota, now), personalPerDay: quota?.personalPerDay ?? null,
    heldKeys: opts.holdsKeys ? reads.heldKeyCounts(now) : null,
  };
}
