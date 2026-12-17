import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { ActivityRow } from '@meng/core/activity';
import { ACTIVITY_CAP, ActivityCounter, daysOf, periodsOf, weekPeriod } from '@meng/core/activity';
import type { Timestamp } from '@meng/domain';
import { printStats, run } from '@meng/server';
import { openSqliteStore } from '@meng/store-sqlite';
import { T0, capture, env, events, guestToken, openLane, signIn } from './kit.ts';

const DAY_MS = 86_400_000;
const at = (iso: string): Timestamp => Date.parse(iso) as Timestamp;
const row = (period: string, seenUsers: number, seenGuests: number, lookupUsers: number, lookupGuests: number, runs = 1): ActivityRow =>
  ({ period, seenUsers, seenGuests, lookupUsers, lookupGuests, runs });
const usage = { entries: [{ provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }] };

function printed(work: () => unknown): string[] {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...parts: unknown[]) => { lines.push(parts.join(' ')); };
  try {
    work();
  } finally {
    console.log = log;
  }
  return lines;
}

describe('Test 35: counting active people', () => {
  test('ISO weeks, the day and the month of a time, and the days of a period', () => {
    assert.deepEqual(periodsOf(T0 as Timestamp), ['2026-11-22', '2026-W47', '2026-11']);
    assert.equal(weekPeriod(at('2026-11-23T00:00:00Z')), '2026-W48');
    assert.equal(weekPeriod(at('2027-01-01T12:00:00Z')), '2026-W53');
    assert.equal(weekPeriod(at('2027-01-04T00:00:00Z')), '2027-W01');
    assert.equal(weekPeriod(at('2024-12-30T00:00:00Z')), '2025-W01');
    assert.equal(weekPeriod(at('2026-01-01T00:00:00Z')), '2026-W01');
    assert.deepEqual(daysOf('2026-W53'), ['2026-12-28', '2027-01-03']);
    assert.deepEqual(daysOf('2025-W01'), ['2024-12-30', '2025-01-05']);
    assert.deepEqual(daysOf('2026-W47'), ['2026-11-16', '2026-11-22']);
    assert.deepEqual(daysOf('2028-02'), ['2028-02-01', '2028-02-29']);
    assert.deepEqual(daysOf('2026-11-22'), ['2026-11-22', '2026-11-22']);
  });

  test('the counter hands out only growth, counts a person once a period, and forgets a period once it is over', () => {
    const counter = new ActivityCounter();
    const now = T0 as Timestamp;
    counter.see('g:a', 'seen', now);
    counter.see('g:a', 'seen', now);
    counter.see('g:b', 'lookup', now);
    counter.see('u:x', 'lookup', now);
    assert.deepEqual(counter.flush(now).rows, [row('2026-11-22', 1, 2, 1, 1), row('2026-W47', 1, 2, 1, 1), row('2026-11', 1, 2, 1, 1)]);
    assert.deepEqual(counter.flush(now).rows, []);
    counter.see('g:a', 'lookup', now);
    assert.deepEqual(counter.flush(now).rows, [row('2026-11-22', 0, 0, 0, 1, 0), row('2026-W47', 0, 0, 0, 1, 0), row('2026-11', 0, 0, 0, 1, 0)]);
    const tomorrow = (now + DAY_MS) as Timestamp;
    counter.see('g:a', 'seen', tomorrow);
    assert.deepEqual(counter.flush(tomorrow).rows, [row('2026-11-23', 0, 1, 0, 0), row('2026-W48', 0, 1, 0, 0)]);
    counter.see('g:a', 'seen', tomorrow);
    assert.deepEqual(counter.flush(tomorrow).rows, [], 'the same person tomorrow adds nothing to the month');
  });

  test('a failed write is handed out again on the next flush, also for a period that ended in between', () => {
    const counter = new ActivityCounter();
    const now = T0 as Timestamp;
    counter.see('u:x', 'seen', now);
    const flushed = counter.flush(now);
    counter.unflush(flushed);
    assert.deepEqual(counter.flush(now), flushed);

    const late = new ActivityCounter();
    late.see('u:x', 'lookup', now);
    const before = late.flush(now);
    const tomorrow = (now + DAY_MS) as Timestamp;
    late.unflush(before);
    const after = late.flush(tomorrow);
    assert.deepEqual(after, before, 'the day and the week are over, and still handed out whole');
    assert.deepEqual(late.flush(tomorrow), { rows: [], keys: [] });
  });

  test(`past ${ACTIVITY_CAP} people a count stops growing`, () => {
    const counter = new ActivityCounter();
    const now = T0 as Timestamp;
    for (let i = 0; i <= ACTIVITY_CAP; i++) counter.see(`g:${i}`, 'seen', now);
    assert.equal(counter.flush(now).rows[0]?.seenGuests, ACTIVITY_CAP);
  });

  test('the server counts signed calls, counts a lookup only once it went through, and writes only numbers', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const first = await guestToken(lane);
    const second = await guestToken(lane);
    await lane.send('GET', '/v1/me', { token: first });
    await lane.send('GET', '/v1/me', { token: first });
    assert.equal((await lane.send('POST', '/v1/usage', { token: first, body: { entries: [{ lookupId: 'x' }] } })).status, 422);
    assert.equal((await lane.send('POST', '/v1/lookups', { token: first, body: { capture: { text: '' }, force: false } })).status, 422);
    lane.script = async function* () { yield* []; throw new Error('provider down'); };
    const failed = await lane.send('POST', '/v1/lookups', { token: first, body: { capture: capture(), force: false } });
    assert.equal(failed.status, 200);
    assert.equal(((await events(failed)).last.outcome as { kind: string }).kind, 'unanswered');
    assert.equal((await lane.send('POST', '/v1/usage', { token: second, body: usage })).status, 204);
    const { access } = await signIn(lane, 'alice');
    await lane.send('GET', '/v1/me', { token: access });
    await lane.send('GET', '/v1/config');
    lane.app.flushActivity();
    const periods = periodsOf(T0 as Timestamp);
    assert.deepEqual(lane.store.read.activity(periods), periods.map((period) => row(period, 1, 2, 0, 1)));

    lane.app.flushActivity();
    assert.deepEqual(lane.store.read.activity(periods), periods.map((period) => row(period, 1, 2, 0, 1)), 'a flush with nothing new writes nothing');

    lane.now = T0 + DAY_MS;
    await lane.send('GET', '/v1/me', { token: first });
    lane.app.flushActivity();
    assert.deepEqual(lane.store.read.activity(periodsOf(lane.now as Timestamp)), [row('2026-11-23', 0, 1, 0, 0), row('2026-W48', 0, 1, 0, 0), row('2026-11', 1, 2, 0, 1)],
      'the next day and week start at zero, and the month already knows this guest');
  });

  test('a restart takes back the fingerprints of the current periods and counts nobody twice, while the ledger columns stay exact', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const { access, user } = await signIn(lane, 'alice');
    const { names } = await events(await lane.send('POST', '/v1/lookups', { token: access, body: { capture: capture(), force: false } }));
    assert.equal(names.at(-1), 'done');
    const guest = await guestToken(lane);
    await lane.send('GET', '/v1/me', { token: guest });
    lane.app.flushActivity();
    const periods = periodsOf(T0 as Timestamp);
    assert.deepEqual(lane.store.read.activity(periods), periods.map((period) => row(period, 1, 1, 1, 0)));
    const kept = lane.store.read.activityKeys('2026-11-22', 'seen', null);
    assert.equal(kept.length, 2);
    assert.ok(kept.every((key) => /^[ug]:[A-Za-z0-9_-]{22}$/.test(key)), 'only a prefix and a digest are kept');
    assert.ok(!kept.some((key) => key.includes(user)), 'no user id is kept');
    assert.notDeepEqual(lane.store.read.activityKeys('2026-W47', 'seen', null), kept, 'a fingerprint differs from one period to the next');

    const later = openLane({ MENG_DB: lane.file });
    later.now = T0 + 60_000;
    await later.send('GET', '/v1/me', { token: access });
    await later.send('GET', '/v1/me', { token: guest });
    const second = await guestToken(later);
    await later.send('GET', '/v1/me', { token: second });
    later.app.flushActivity();
    assert.deepEqual(later.store.read.activity(periods), periods.map((period) => row(period, 1, 2, 1, 0)), 'alice and the first guest are not counted again, and runs stays 1');
    for (const period of periods) assert.deepEqual(later.store.read.ledgerPeople(...daysOf(period)), { users: 1, guests: 0 });
    assert.deepEqual(later.store.read.ledgerPeople('2026-11-23', '2026-11-30'), { users: 0, guests: 0 });

    const lines = printed(() => printStats(later.now as Timestamp, later.store.read));
    assert.ok(lines.includes('2026-11-22\t1\t2\t1\t0\t1\t1\t0'));
    assert.ok(lines.includes('2026-W47\t1\t2\t1\t0\t1\t1\t0'));
    assert.ok(lines.includes('2026-11\t1\t2\t1\t0\t1\t1\t0'));

    later.now = T0 + DAY_MS;
    later.app.flushActivity();
    assert.deepEqual(later.store.read.activityKeys('2026-11-22', 'seen', null), [], 'a flush on a new day deletes what ended, even with nobody new');
    await later.send('GET', '/v1/me', { token: guest });
    later.app.flushActivity();
    assert.deepEqual(later.store.read.activityKeys('2026-11-22', 'seen', null), [], 'the fingerprints of a period that ended are deleted');
    assert.equal(later.store.read.activityKeys('2026-11-23', 'seen', null).length, 1);
    assert.equal(later.store.read.activityKeys('2026-11', 'seen', null).length, 3);
  });

  test('a period that an older run counted, with no fingerprint kept, says in runs that its counts are upper bounds', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const { access } = await signIn(lane, 'alice');
    lane.store.write((tx) => tx.activity.add('2026-11', { seenUsers: 1, seenGuests: 0, lookupUsers: 0, lookupGuests: 0, runs: 1 }));
    await lane.send('GET', '/v1/me', { token: access });
    lane.app.flushActivity();
    assert.deepEqual(lane.store.read.activity(['2026-11']), [row('2026-11', 2, 0, 0, 0, 2)]);
  });

  test('the counter restores fingerprints as written, hands out the new ones, and gives them back on a failed write', () => {
    const counter = new ActivityCounter();
    const now = T0 as Timestamp;
    counter.restore('2026-11-22', 'seen', ['u:a', 'g:b']);
    counter.restore('2026-11-22', 'lookup', ['u:a']);
    counter.see('u:a', 'lookup', now);
    assert.deepEqual(counter.pending('2026-11-22'), { seenUsers: 0, seenGuests: 0, lookupUsers: 0, lookupGuests: 0, runs: 0 }, 'a restored person adds nothing');
    counter.see('g:c', 'seen', now);
    assert.deepEqual(counter.pending('2026-11-22'), { seenUsers: 0, seenGuests: 1, lookupUsers: 0, lookupGuests: 0, runs: 0 });
    const flushed = counter.flush(now);
    assert.deepEqual(flushed.rows, [row('2026-11-22', 0, 1, 0, 0, 0), row('2026-W47', 1, 1, 1, 0), row('2026-11', 1, 1, 1, 0)]);
    assert.deepEqual(flushed.keys.filter((keys) => keys.period === '2026-11-22'), [{ period: '2026-11-22', kind: 'seen', keys: ['g:c'] }]);
    counter.unflush(flushed);
    assert.deepEqual(counter.flush(now), flushed);
    assert.deepEqual(counter.flush(now), { rows: [], keys: [] });
  });
  test('meng stats prints a table per kind of period, with zeros where nothing was counted', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'meng-stats-')), 'meng.sqlite');
    openSqliteStore(file).close();
    const lines: string[] = [];
    const log = console.log;
    console.log = (...parts: unknown[]) => { lines.push(parts.join(' ')); };
    try {
      assert.equal(await run(['stats'], env({ MENG_DB: file })), 0);
    } finally {
      console.log = log;
    }
    assert.ok(lines.includes('week\tseen_users\tseen_guests\tlookup_users\tlookup_guests\truns\tledger_users\tledger_guests'));
    assert.equal(lines.filter((line) => /^\d{4}-\d{2}-\d{2}\t0\t0\t0\t0\t0\t0\t0$/.test(line)).length, 30);

    const store = openSqliteStore(file);
    const months = printed(() => printStats(at('2026-03-31T10:00:00Z'), store.read)).filter((line) => /^\d{4}-\d{2}\t/.test(line)).map((line) => line.slice(0, 7));
    store.close();
    assert.deepEqual(months.slice(0, 3), ['2026-03', '2026-02', '2026-01']);
    assert.equal(new Set(months).size, 12);
  });
});
