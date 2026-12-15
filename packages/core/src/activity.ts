import type { Timestamp } from '@meng/domain';

/** How many different principals the server saw in one period. `seen` counts any signed call, `lookup` only the lookups that went through
 *  (`POST /v1/lookups` that ended with an answer, `POST /v1/drafts` and `POST /v1/usage` that answered 2xx). Users and guests are counted apart, and a guest is a guest token, that is one
 *  install of the extension, not one person. `runs` is how many runs of the server saw someone in the period: each run counts its people
 *  afresh, so with `runs` above 1 a count is an upper bound. */
export interface ActivityCounts { seenUsers: number; seenGuests: number; lookupUsers: number; lookupGuests: number; runs: number }
export interface ActivityRow extends ActivityCounts { period: string }
/** The different principals of the ledger between two UTC days, both included: exact, and kept across restarts. */
export interface LedgerPeople { users: number; guests: number }

export interface ActivityTx {
  /** Adds `counts` to the row of `period`, creating it at zero first. */
  add(period: string, counts: ActivityCounts): void;
}
export interface ActivityReads {
  /** The rows of the periods asked for that exist, in the order asked. Takes at most `BATCH.page` periods. */
  activity(periods: readonly string[]): ActivityRow[];
  ledgerPeople(firstDay: string, lastDay: string): LedgerPeople;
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

interface Tally { people: Record<ActivityKind, { users: Set<string>; guests: Set<string> }>; written: ActivityCounts }
const ZERO: ActivityCounts = { seenUsers: 0, seenGuests: 0, lookupUsers: 0, lookupGuests: 0, runs: 0 };

/** Keeps in memory who was seen in the current day, ISO week and month, and hands out only the numbers. No key is ever written: `flush`
 *  returns how much each count grew since the last flush, and forgets the periods that are over once their last growth is handed out.
 *  A restart forgets the keys, so a person seen before and after it is counted twice in the periods that span it; the first growth a run hands
 *  out for a period adds 1 to `runs`, so the reader knows how many runs a count spans. */
export class ActivityCounter {
  #tallies = new Map<string, Tally>();

  see(key: string, kind: ActivityKind, at: Timestamp): void {
    const guest = key.startsWith('g:');
    for (const period of periodsOf(at)) {
      const tally = this.#tallyOf(period);
      const kinds: ActivityKind[] = kind === 'lookup' ? ['seen', 'lookup'] : ['seen'];
      for (const each of kinds) {
        const set = guest ? tally.people[each].guests : tally.people[each].users;
        if (set.size < ACTIVITY_CAP) set.add(key);
      }
    }
  }

  flush(now: Timestamp): ActivityRow[] {
    const current = new Set(periodsOf(now));
    const rows: ActivityRow[] = [];
    for (const [period, tally] of this.#tallies) {
      const seenSomeone = tally.people.seen.users.size + tally.people.seen.guests.size > 0;
      const counts: ActivityCounts = {
        seenUsers: tally.people.seen.users.size, seenGuests: tally.people.seen.guests.size,
        lookupUsers: tally.people.lookup.users.size, lookupGuests: tally.people.lookup.guests.size, runs: seenSomeone ? 1 : 0,
      };
      const grown: ActivityCounts = {
        seenUsers: counts.seenUsers - tally.written.seenUsers, seenGuests: counts.seenGuests - tally.written.seenGuests,
        lookupUsers: counts.lookupUsers - tally.written.lookupUsers, lookupGuests: counts.lookupGuests - tally.written.lookupGuests,
        runs: counts.runs - tally.written.runs,
      };
      if (Object.values(grown).some((value) => value > 0)) rows.push({ period, ...grown });
      tally.written = counts;
      if (!current.has(period)) this.#tallies.delete(period);
    }
    return rows;
  }

  /** Puts back what `flush` handed out when writing it failed, so the next flush hands it out again. */
  unflush(rows: readonly ActivityRow[]): void {
    for (const { period, seenUsers, seenGuests, lookupUsers, lookupGuests, runs } of rows) {
      const tally = this.#tallyOf(period);
      tally.written = {
        seenUsers: tally.written.seenUsers - seenUsers, seenGuests: tally.written.seenGuests - seenGuests,
        lookupUsers: tally.written.lookupUsers - lookupUsers, lookupGuests: tally.written.lookupGuests - lookupGuests, runs: tally.written.runs - runs,
      };
    }
  }

  #tallyOf(period: string): Tally {
    let tally = this.#tallies.get(period);
    if (tally === undefined) {
      tally = {
        people: { seen: { users: new Set(), guests: new Set() }, lookup: { users: new Set(), guests: new Set() } },
        written: { ...ZERO },
      };
      this.#tallies.set(period, tally);
    }
    return tally;
  }
}
