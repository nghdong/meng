import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { ActivityRow } from '@meng/core/activity';
import { ACTIVITY_CAP, ActivityCounter, periodsOf, weekPeriod } from '@meng/core/activity';
import type { Timestamp } from '@meng/domain';
import { printStats, run } from '@meng/server';
import { openSqliteStore } from '@meng/store-sqlite';
import { T0, env, guestToken, openLane, signIn } from './kit.ts';

const DAY_MS = 86_400_000;
const at = (iso: string): Timestamp => Date.parse(iso) as Timestamp;
const row = (period: string, seenUsers: number, seenGuests: number, lookupUsers: number, lookupGuests: number): ActivityRow =>
  ({ period, seenUsers, seenGuests, lookupUsers, lookupGuests });
const usage = { entries: [{ provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }] };

describe('Test 35: counting active people', () => {
  test('ISO weeks, the day and the month of a time', () => {
    assert.deepEqual(periodsOf(T0 as Timestamp), ['2026-11-22', '2026-W47', '2026-11']);
    assert.equal(weekPeriod(at('2026-11-23T00:00:00Z')), '2026-W48');
    assert.equal(weekPeriod(at('2027-01-01T12:00:00Z')), '2026-W53');
    assert.equal(weekPeriod(at('2027-01-04T00:00:00Z')), '2027-W01');
    assert.equal(weekPeriod(at('2024-12-30T00:00:00Z')), '2025-W01');
    assert.equal(weekPeriod(at('2026-01-01T00:00:00Z')), '2026-W01');
  });

  test('the counter hands out only growth, counts a person once a period, and forgets a period once it is over', () => {
    const counter = new ActivityCounter();
    const now = T0 as Timestamp;
    counter.see('g:a', 'seen', now);
    counter.see('g:a', 'seen', now);
    counter.see('g:b', 'lookup', now);
    counter.see('u:x', 'lookup', now);
    assert.deepEqual(counter.flush(now), [row('2026-11-22', 1, 2, 1, 1), row('2026-W47', 1, 2, 1, 1), row('2026-11', 1, 2, 1, 1)]);
    assert.deepEqual(counter.flush(now), []);
    counter.see('g:a', 'lookup', now);
    assert.deepEqual(counter.flush(now), [row('2026-11-22', 0, 0, 0, 1), row('2026-W47', 0, 0, 0, 1), row('2026-11', 0, 0, 0, 1)]);
    const tomorrow = (now + DAY_MS) as Timestamp;
    counter.see('g:a', 'seen', tomorrow);
    assert.deepEqual(counter.flush(tomorrow), [row('2026-11-23', 0, 1, 0, 0), row('2026-W48', 0, 1, 0, 0)]);
    counter.see('g:a', 'seen', tomorrow);
    assert.deepEqual(counter.flush(tomorrow), [], 'the same person tomorrow adds nothing to the month');
  });

  test('a failed write is handed out again on the next flush', () => {
    const counter = new ActivityCounter();
    const now = T0 as Timestamp;
    counter.see('u:x', 'seen', now);
    const rows = counter.flush(now);
    counter.unflush(rows);
    assert.deepEqual(counter.flush(now), rows);
  });

  test(`past ${ACTIVITY_CAP} people a count stops growing`, () => {
    const counter = new ActivityCounter();
    const now = T0 as Timestamp;
    for (let i = 0; i <= ACTIVITY_CAP; i++) counter.see(`g:${i}`, 'seen', now);
    assert.equal(counter.flush(now)[0]?.seenGuests, ACTIVITY_CAP);
  });

  test('the server counts signed calls, writes only numbers, and adds to what an earlier run wrote', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const first = await guestToken(lane);
    const second = await guestToken(lane);
    await lane.send('GET', '/v1/me', { token: first });
    await lane.send('GET', '/v1/me', { token: first });
    assert.equal((await lane.send('POST', '/v1/usage', { token: second, body: usage })).status, 204);
    const { access } = await signIn(lane, 'alice');
    await lane.send('GET', '/v1/me', { token: access });
    await lane.send('GET', '/v1/config');
    lane.app.flushActivity();
    const periods = periodsOf(T0 as Timestamp);
    assert.deepEqual(lane.store.read.activity(periods), periods.map((period) => row(period, 1, 2, 0, 1)));

    lane.app.flushActivity();
    assert.deepEqual(lane.store.read.activity(periods), periods.map((period) => row(period, 1, 2, 0, 1)), 'a flush with nothing new writes nothing');

    const later = openLane({ MENG_DB: lane.file });
    later.now = T0 + 60_000;
    await later.send('GET', '/v1/me', { token: access });
    later.app.flushActivity();
    assert.deepEqual(later.store.read.activity(periods), periods.map((period) => row(period, 2, 2, 0, 1)), 'a restart forgets who was seen, and counts them again');
  });

  test('meng stats prints a table per kind of period, with zeros where nothing was counted', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'meng-stats-')), 'meng.sqlite');
    const store = openSqliteStore(file);
    const today = new Date().toISOString().slice(0, 10);
    store.write((tx) => tx.activity.add(today, { seenUsers: 3, seenGuests: 5, lookupUsers: 2, lookupGuests: 4 }));
    store.close();
    const lines: string[] = [];
    const log = console.log;
    console.log = (...parts: unknown[]) => { lines.push(parts.join(' ')); };
    try {
      assert.equal(await run(['stats'], env({ MENG_DB: file })), 0);
    } finally {
      console.log = log;
    }
    assert.ok(lines.includes(`${today}\t3\t5\t2\t4`));
    assert.ok(lines.includes('week\tseen_users\tseen_guests\tlookup_users\tlookup_guests'));
    assert.equal(lines.filter((line) => /^\d{4}-\d{2}-\d{2}\t/.test(line)).length, 30);

    const printed: string[] = [];
    console.log = (...parts: unknown[]) => { printed.push(parts.join(' ')); };
    try {
      printStats(at('2026-03-31T10:00:00Z'), () => []);
    } finally {
      console.log = log;
    }
    const months = printed.filter((line) => /^\d{4}-\d{2}\t/.test(line)).map((line) => line.slice(0, 7));
    assert.deepEqual(months.slice(0, 3), ['2026-03', '2026-02', '2026-01']);
    assert.equal(new Set(months).size, 12);
  });
});
