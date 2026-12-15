import type { Timestamp } from '@meng/domain';

/** How many different people the server saw in one period. `seen` counts any signed call, `lookup` only the calls that carry a lookup
 *  (`POST /v1/lookups`, `POST /v1/drafts`, `POST /v1/usage`). Users and guests are counted apart. */
export interface ActivityCounts { seenUsers: number; seenGuests: number; lookupUsers: number; lookupGuests: number }
export interface ActivityRow extends ActivityCounts { period: string }

export interface ActivityTx {
  /** Adds `counts` to the row of `period`, creating it at zero first. */
  add(period: string, counts: ActivityCounts): void;
}
export interface ActivityReads {
  /** The rows of the periods asked for that exist, in the order asked. Takes at most `BATCH.page` periods. */
  activity(periods: readonly string[]): ActivityRow[];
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

interface Tally { people: Record<ActivityKind, { users: Set<string>; guests: Set<string> }>; written: ActivityCounts }

/** Keeps in memory who was seen in the current day, ISO week and month, and hands out only the numbers. No key is ever written: `flush`
 *  returns how much each count grew since the last flush, and forgets the periods that are over once their last growth is handed out.
 *  A restart forgets the keys, so a person seen before and after it is counted twice in the periods that span it. */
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
      const counts: ActivityCounts = {
        seenUsers: tally.people.seen.users.size, seenGuests: tally.people.seen.guests.size,
        lookupUsers: tally.people.lookup.users.size, lookupGuests: tally.people.lookup.guests.size,
      };
      const grown: ActivityCounts = {
        seenUsers: counts.seenUsers - tally.written.seenUsers, seenGuests: counts.seenGuests - tally.written.seenGuests,
        lookupUsers: counts.lookupUsers - tally.written.lookupUsers, lookupGuests: counts.lookupGuests - tally.written.lookupGuests,
      };
      if (Object.values(grown).some((value) => value > 0)) rows.push({ period, ...grown });
      tally.written = counts;
      if (!current.has(period)) this.#tallies.delete(period);
    }
    return rows;
  }

  /** Puts back what `flush` handed out when writing it failed, so the next flush hands it out again. */
  unflush(rows: readonly ActivityRow[]): void {
    for (const { period, seenUsers, seenGuests, lookupUsers, lookupGuests } of rows) {
      const tally = this.#tallyOf(period);
      tally.written = {
        seenUsers: tally.written.seenUsers - seenUsers, seenGuests: tally.written.seenGuests - seenGuests,
        lookupUsers: tally.written.lookupUsers - lookupUsers, lookupGuests: tally.written.lookupGuests - lookupGuests,
      };
    }
  }

  #tallyOf(period: string): Tally {
    let tally = this.#tallies.get(period);
    if (tally === undefined) {
      tally = {
        people: { seen: { users: new Set(), guests: new Set() }, lookup: { users: new Set(), guests: new Set() } },
        written: { seenUsers: 0, seenGuests: 0, lookupUsers: 0, lookupGuests: 0 },
      };
      this.#tallies.set(period, tally);
    }
    return tally;
  }
}
