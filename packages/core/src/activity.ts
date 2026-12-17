import type { Timestamp } from '@meng/domain';

/** How many different principals the server saw in one period. `seen` counts any signed call, `lookup` only the lookups that went through
 *  (`POST /v1/lookups` that ended with an answer, `POST /v1/drafts` and `POST /v1/usage` that answered 2xx). Users and guests are counted apart, and a guest is a guest token, that is one
 *  install of the extension, not one person. `runs` is how many runs of the server saw someone in the period: each run counts its people
 *  afresh, so with `runs` above 1 a count is an upper bound. */
export interface ActivityCounts { seenUsers: number; seenGuests: number; lookupUsers: number; lookupGuests: number; runs: number }
export interface ActivityRow extends ActivityCounts { period: string }
/** The different principals of the ledger between two UTC days, both included: exact, and kept across restarts. */
export interface LedgerPeople { users: number; guests: number }

/** The fingerprints of the people first seen in one period and kind since the last flush. */
export interface ActivityKeys { period: string; kind: ActivityKind; keys: string[] }

export interface ActivityTx {
  /** Adds `counts` to the row of `period`, creating it at zero first. */
  add(period: string, counts: ActivityCounts): void;
  remember(keys: ActivityKeys): void;
  /** Deletes the fingerprints of every period but `current`. */
  forget(current: readonly string[]): void;
}
export interface ActivityReads {
  /** The rows of the periods asked for that exist, in the order asked. Takes at most `BATCH.page` periods. */
  activity(periods: readonly string[]): ActivityRow[];
  ledgerPeople(firstDay: string, lastDay: string): LedgerPeople;
  /** The fingerprints kept for one period and kind, in order, after `after`: a page of at most `BATCH.page`. */
  activityKeys(period: string, kind: ActivityKind, after: string | null): string[];
}

/** A person is a principal key, `u:<user>` or `g:<guest>`, the same key `senderOf` gives. */
export type ActivityKind = 'seen' | 'lookup';

/** Past this many people in one period and kind, the count stops growing: a flood of guest tokens costs memory, not an unbounded set. */
export const ACTIVITY_CAP = 100_000;

export const dayPeriod = (at: Timestamp): string => new Date(at).toISOString().slice(0, 10);
export const monthPeriod = (at: Timestamp): string => new Date(at).toISOString().slice(0, 7);
/** The ISO 8601 week, `YYYY-Www`: weeks start on Monday, and a week belongs to the year of its Thursday. */
export function weekPeriod(at: Timestamp): string {
  const date = new Date(Math.floor(at / 86_400_000) * 86_400_000);
  const weekday = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - weekday + 3);
  const year = date.getUTCFullYear();
  const week = 1 + Math.floor((date.getTime() - Date.UTC(year, 0, 1)) / (7 * 86_400_000));
  return `${year}-W${String(week).padStart(2, '0')}`;
}
export const periodsOf = (at: Timestamp): string[] => [dayPeriod(at), weekPeriod(at), monthPeriod(at)];
/** The first and the last UTC day of a period that `periodsOf` gives. */
export function daysOf(period: string): [string, string] {
  const day = (at: number): string => new Date(at).toISOString().slice(0, 10);
  const week = /^([0-9]{4})-W([0-9]{2})$/.exec(period);
  if (week !== null) {
    const jan4 = Date.UTC(Number(week[1]), 0, 4);
    const monday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * 86_400_000 + (Number(week[2]) - 1) * 7 * 86_400_000;
    return [day(monday), day(monday + 6 * 86_400_000)];
  }
  const month = /^([0-9]{4})-([0-9]{2})$/.exec(period);
  if (month !== null) return [day(Date.UTC(Number(month[1]), Number(month[2]) - 1, 1)), day(Date.UTC(Number(month[1]), Number(month[2]), 0))];
  return [period, period];
}

/** What `flush` hands out: the growth of each count, and the fingerprints behind it. Both are written in one transaction. */
export interface ActivityFlush { rows: ActivityRow[]; keys: ActivityKeys[] }
/** Turns a principal key into what is kept for one period: the same `u:` or `g:` prefix, then a digest that differs from period to period. */
export type Fingerprint = (period: string, key: string) => string;

interface Tally { people: Record<ActivityKind, { users: Set<string>; guests: Set<string> }>; fresh: Record<ActivityKind, string[]>; written: ActivityCounts }
const ZERO: ActivityCounts = { seenUsers: 0, seenGuests: 0, lookupUsers: 0, lookupGuests: 0, runs: 0 };

/** Keeps who was seen in the current day, ISO week and month, as fingerprints (`Fingerprint`), never as keys. `flush` hands out how much each
 *  count grew since the last flush, with the fingerprints first seen since then, and forgets the periods that are over once their last growth
 *  is handed out. The server keeps those fingerprints until their period ends, and a new run `restore`s them, so a restart counts nobody twice.
 *  A run that finds no fingerprint for a period it counts in adds 1 to `runs` (a server older than the fingerprints ran then), so the reader
 *  knows a count spans runs that each counted people afresh. */
export class ActivityCounter {
  #tallies = new Map<string, Tally>();
  readonly #fingerprint: Fingerprint;

  constructor(fingerprint: Fingerprint = (_period, key) => key) {
    this.#fingerprint = fingerprint;
  }

  see(key: string, kind: ActivityKind, at: Timestamp): void {
    for (const period of periodsOf(at)) this.#add(period, kind === 'lookup' ? ['seen', 'lookup'] : ['seen'], this.#fingerprint(period, key), true);
  }

  /** Takes back the fingerprints an earlier run kept for `period`: they count as written, and the period's run is already counted. */
  restore(period: string, kind: ActivityKind, fingerprints: readonly string[]): void {
    if (fingerprints.length === 0) return;
    const tally = this.#tallyOf(period);
    for (const fingerprint of fingerprints) this.#add(period, [kind], fingerprint, false);
    tally.written = { ...this.#countsOf(tally), runs: 1 };
  }

  /** How much each count of `period` grew since the last flush: what the store does not hold yet. */
  pending(period: string): ActivityCounts {
    const tally = this.#tallies.get(period);
    return tally === undefined ? { ...ZERO } : grownOf(this.#countsOf(tally), tally.written);
  }

  flush(now: Timestamp): ActivityFlush {
    const current = new Set(periodsOf(now));
    const rows: ActivityRow[] = [];
    const keys: ActivityKeys[] = [];
    for (const [period, tally] of this.#tallies) {
      const counts = this.#countsOf(tally);
      const grown = grownOf(counts, tally.written);
      if (Object.values(grown).some((value) => value > 0)) rows.push({ period, ...grown });
      for (const kind of KINDS) {
        if (tally.fresh[kind].length > 0) keys.push({ period, kind, keys: tally.fresh[kind] });
        tally.fresh[kind] = [];
      }
      tally.written = counts;
      if (!current.has(period)) this.#tallies.delete(period);
    }
    return { rows, keys };
  }

  /** Puts back what `flush` handed out when writing it failed, so the next flush hands it out again. */
  unflush({ rows, keys }: ActivityFlush): void {
    for (const { period, seenUsers, seenGuests, lookupUsers, lookupGuests, runs } of rows) {
      const tally = this.#tallyOf(period);
      tally.written = {
        seenUsers: tally.written.seenUsers - seenUsers, seenGuests: tally.written.seenGuests - seenGuests,
        lookupUsers: tally.written.lookupUsers - lookupUsers, lookupGuests: tally.written.lookupGuests - lookupGuests, runs: tally.written.runs - runs,
      };
    }
    for (const { period, kind, keys: fresh } of keys) {
      const tally = this.#tallyOf(period);
      tally.fresh[kind] = [...fresh, ...tally.fresh[kind]];
    }
  }

  #add(period: string, kinds: ActivityKind[], fingerprint: string, fresh: boolean): void {
    const tally = this.#tallyOf(period);
    for (const kind of kinds) {
      const set = fingerprint.startsWith('g:') ? tally.people[kind].guests : tally.people[kind].users;
      if (set.size >= ACTIVITY_CAP || set.has(fingerprint)) continue;
      set.add(fingerprint);
      if (fresh) tally.fresh[kind].push(fingerprint);
    }
  }

  #countsOf(tally: Tally): ActivityCounts {
    const seenSomeone = tally.people.seen.users.size + tally.people.seen.guests.size > 0;
    return {
      seenUsers: tally.people.seen.users.size, seenGuests: tally.people.seen.guests.size,
      lookupUsers: tally.people.lookup.users.size, lookupGuests: tally.people.lookup.guests.size, runs: seenSomeone ? 1 : 0,
    };
  }

  #tallyOf(period: string): Tally {
    let tally = this.#tallies.get(period);
    if (tally === undefined) {
      tally = {
        people: { seen: { users: new Set(), guests: new Set() }, lookup: { users: new Set(), guests: new Set() } },
        fresh: { seen: [], lookup: [] },
        written: { ...ZERO },
      };
      this.#tallies.set(period, tally);
    }
    return tally;
  }
}
const KINDS: readonly ActivityKind[] = ['seen', 'lookup'];
const grownOf = (counts: ActivityCounts, written: ActivityCounts): ActivityCounts => ({
  seenUsers: counts.seenUsers - written.seenUsers, seenGuests: counts.seenGuests - written.seenGuests,
  lookupUsers: counts.lookupUsers - written.lookupUsers, lookupGuests: counts.lookupGuests - written.lookupGuests, runs: counts.runs - written.runs,
});
