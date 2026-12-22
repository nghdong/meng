import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AdminOverview, AdminReport, AdminReportDetail, AdminReportImage, AdminUser, Page, ReportDraft, Timestamp } from '@meng/domain';
import { ADMIN_EXCERPT, REPORT_LIMITS } from '@meng/domain';
import { adminOverview, adminWindow, periodOfRange } from '@meng/core/admin';
import { parseConfig } from '@meng/server';
import type { Lane } from './kit.ts';
import { T0, capture, env, events, guestToken, json, openLane, signIn, webSignIn } from './kit.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const usage = { entries: [{ provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }] };
const look = async (lane: Lane, token: string, text: string) => {
  const { last } = await events(await lane.send('POST', '/v1/lookups', { token, body: { capture: capture(text), force: false } }));
  assert.equal((last.outcome as { kind: string }).kind, 'answered');
};
const overview = async (lane: Lane, cookie: string, range: string) => (await json(await lane.send('GET', `/v1/admin/overview?range=${range}`, { cookie }))).body as unknown as AdminOverview;
const users = async (lane: Lane, cookie: string, query: string) => (await json(await lane.send('GET', `/v1/admin/users?${query}`, { cookie }))).body as unknown as Page<AdminUser>;

async function seeded(): Promise<{ lane: Lane; admin: string; bob: string }> {
  const lane = openLane({ MENG_ADMIN_EMAILS: ' Alice@Example.com ' });
  const alice = await signIn(lane, 'alice');
  await look(lane, alice.access, 'dog');
  await look(lane, alice.access, 'home');
  const guest = await guestToken(lane);
  await look(lane, guest, 'ran');
  assert.equal((await lane.send('POST', '/v1/usage', { token: await guestToken(lane), body: usage })).status, 204);
  lane.now = T0 + HOUR_MS;
  const bob = await webSignIn(lane, 'bob');
  const admin = await webSignIn(lane, 'alice');
  return { lane, admin, bob };
}

describe('Test 37: the admin page', () => {
  test('only a webapp session of an account that MENG_ADMIN_EMAILS lists gets an answer; anyone else gets not_found', async () => {
    const { lane, admin, bob } = await seeded();
    const alice = await signIn(lane, 'alice');
    for (const options of [{ cookie: bob }, { token: alice.access }, { token: await guestToken(lane) }, {}]) {
      for (const path of ['/v1/admin/overview?range=day', '/v1/admin/users?range=day', '/v1/admin/overview?range=year', '/v1/admin/users']) {
        const { status, body } = await json(await lane.send('GET', path, options));
        const session = 'cookie' in options || 'token' in options;
        assert.equal(status, session ? 404 : 401, `${path} answered ${status}`);
        assert.equal((body.error as { code: string }).code, session ? 'not_found' : 'unauthenticated');
      }
    }
    const answered = await lane.send('GET', '/v1/admin/overview?range=day', { cookie: admin });
    assert.equal(answered.status, 200);
    assert.equal(answered.headers.get('cache-control'), 'no-store', 'the answers name accounts, so no cache keeps them');
    const meOf = async (options: { cookie: string } | { token: string }) => ((await json(await lane.send('GET', '/v1/me', options))).body.principal as Record<string, unknown>);
    assert.equal((await meOf({ cookie: admin })).admin, true, '/v1/me tells the webapp to show the admin link');
    for (const options of [{ cookie: bob }, { token: alice.access }]) assert.equal('admin' in (await meOf(options)), false, 'everyone else gets the same shape as before');
    const off = openLane();
    const offAdmin = await webSignIn(off, 'alice');
    assert.equal((await off.send('GET', '/v1/admin/overview?range=day', { cookie: offAdmin })).status, 404, 'with no MENG_ADMIN_EMAILS nobody is an admin');
    assert.equal((await lane.send('GET', '/v1/admin/overview?range=year', { cookie: admin })).status, 422);
  });

  test('the overview counts lookups, people and cost per hour of today and per day, from the ledger and the guest reports', async () => {
    const { lane, admin } = await seeded();
    const day = await overview(lane, admin, 'day');
    assert.deepEqual([day.firstDay, day.lastDay, day.buckets.length, day.buckets[0].start], ['2026-11-22', '2026-11-22', 24, Date.UTC(2026, 10, 22)]);
    assert.deepEqual(day.totals.lookups, { users: 2, guests: 1 });
    assert.deepEqual(day.totals.people, { users: 1, guests: 1 });
    assert.equal(day.totals.guestsOwnKey, 1);
    assert.ok(day.totals.costMicroUsd > 0);
    assert.equal(day.totals.units, 3);
    assert.deepEqual(day.accounts, { total: 2, joined: 2 });
    assert.deepEqual(day.buckets[10].lookups, { users: 2, guests: 1 });
    assert.equal(day.buckets.filter((bucket) => bucket.lookups.users + bucket.lookups.guests > 0).length, 1);
    assert.ok(day.buckets.every((bucket) => bucket.seen === null && bucket.guestsOwnKey === 0));
    assert.deepEqual(day.seenToday, { users: 1, guests: 2, runs: 1 }, 'live, before any flush: alice (twice) and the two guests');
    assert.deepEqual(day.budget, { period: '2026-11', used: 3, limit: 100000 });
    assert.equal(day.personalPerDay, 1000);

    assert.deepEqual(day.seen, day.seenToday, 'the period of today is today');
    assert.deepEqual(day.allTime, { accounts: 2, joinedThisMonth: 2, extensions: 1, guestsThisMonth: 2, guestsLookedUp: 1, guestLookups: 1 });

    const sunday = await overview(lane, admin, 'week');
    assert.deepEqual([sunday.firstDay, sunday.lastDay, sunday.buckets.length, sunday.buckets[0].start], ['2026-11-16', '2026-11-22', 7, Date.UTC(2026, 10, 16)]);
    assert.deepEqual(sunday.buckets[6].lookups, { users: 2, guests: 1 });
    assert.equal(sunday.buckets[6].guestsOwnKey, 1);
    assert.deepEqual(sunday.buckets[6].seen, { users: 1, guests: 2 });
    assert.deepEqual(sunday.seen, { users: 1, guests: 2, runs: 1 });

    lane.now = T0 + DAY_MS;
    const monday = await overview(lane, admin, 'week');
    assert.deepEqual([monday.firstDay, monday.lastDay, monday.buckets.length], ['2026-11-23', '2026-11-23', 7], 'a new ISO week starts on Monday, its days to come included');
    assert.deepEqual(monday.totals.lookups, { users: 0, guests: 0 });
    assert.deepEqual(monday.seen, { users: 1, guests: 0, runs: 1 }, 'only the admin who asked, this week');
    assert.deepEqual(monday.buckets[0].seen, { users: 1, guests: 0 });
    assert.deepEqual(monday.buckets[6].seen, { users: 0, guests: 0 });

    const month = await overview(lane, admin, 'month');
    assert.deepEqual([month.firstDay, month.lastDay, month.buckets.length, month.buckets[0].start], ['2026-11-01', '2026-11-23', 30, Date.UTC(2026, 10, 1)]);
    assert.deepEqual(month.buckets[21].lookups, { users: 2, guests: 1 });
    assert.deepEqual(month.totals.people, { users: 1, guests: 1 });
    assert.deepEqual(month.seen, { users: 1, guests: 2, runs: 1 }, 'the month counts each person once, on any day');
    assert.equal(month.allTime.guestsThisMonth, 2);
    assert.deepEqual((await overview(lane, admin, 'day')).totals.lookups, { users: 0, guests: 0 });

    lane.now = Date.UTC(2026, 11, 1, 1);
    const december = await overview(lane, admin, 'month');
    assert.deepEqual([december.firstDay, december.buckets.length, december.allTime.guestsThisMonth], ['2026-12-01', 31, 0]);
    assert.deepEqual([december.allTime.guestsLookedUp, december.allTime.guestLookups, december.allTime.accounts], [1, 1, 2], 'the guests who looked up count for ever');
  });

  test('a period never shows fewer people opening Meng than looking up, though the counting started after the ledger', async () => {
    const { lane } = await seeded();
    const now = lane.now as Timestamp;
    const none = { seenUsers: 0, seenGuests: 0, lookupUsers: 0, lookupGuests: 0, runs: 0 };
    const counted = adminOverview(lane.store.read, adminWindow('month', now), { now, quota: null, holdsKeys: false, pending: () => none });
    assert.deepEqual(counted.totals.people, { users: 1, guests: 1 });
    assert.deepEqual(counted.seen, { users: 1, guests: 1, runs: 0 });
    assert.deepEqual(counted.seenToday, { users: 0, guests: 0, runs: 0 }, 'a day keeps what the counter saw');
  });

  test('an extension counts as installed while its session was used in the last 30 days and is not revoked', async () => {
    const { lane, admin } = await seeded();
    await signIn(lane, 'carol');
    assert.equal((await overview(lane, admin, 'day')).allTime.extensions, 2);
    lane.now = T0 + 31 * DAY_MS;
    assert.equal((await overview(lane, admin, 'day')).allTime.extensions, 0);
  });

  test('the users page sorts by lookups, holds counts and never what anyone looked up, and pages', async () => {
    const { lane, admin } = await seeded();
    const response = await lane.send('GET', '/v1/admin/users?range=day', { cookie: admin });
    const text = await response.text();
    assert.ok(!/dog|home|example\.com\/a/.test(text.replace(/alice@example\.com|bob@example\.com/g, '')), 'no looked-up text or page reaches the admin');
    const { items, next } = JSON.parse(text) as Page<AdminUser>;
    assert.equal(next, null);
    assert.deepEqual(items.map((item) => item.email), ['alice@example.com', 'bob@example.com']);
    const [alice, bob] = items;
    assert.deepEqual({ ...alice, user: '', series: alice.series.length, costMicroUsd: alice.costMicroUsd > 0 }, {
      user: '', email: 'alice@example.com', joinedAt: alice.joinedAt, lastActiveAt: T0 + HOUR_MS, devices: { extension: 1, web: 1 },
      lookups: 2, ownKey: 0, units: 2, costMicroUsd: true, usedToday: 2, saved: 2, bytes: alice.bytes, series: 24,
    });
    assert.equal(alice.series[10], 2);
    assert.deepEqual([bob.lookups, bob.saved, bob.devices, bob.series.every((count) => count === 0)], [0, 0, { extension: 0, web: 1 }, true]);

    const first = await users(lane, admin, 'range=week&limit=1');
    assert.deepEqual([first.items.map((item) => item.email), first.next], [['alice@example.com'], '1']);
    assert.equal(first.items[0].series.length, 7);
    const second = await users(lane, admin, `range=week&limit=1&cursor=${first.next}`);
    assert.deepEqual([second.items.map((item) => item.email), second.next], [['bob@example.com'], '2']);
    assert.deepEqual((await users(lane, admin, 'range=week&limit=1&cursor=2')).items, []);
    assert.equal((await lane.send('GET', '/v1/admin/users?range=week&cursor=x', { cookie: admin })).status, 422);
  });

  test('MENG_ADMIN_EMAILS is a list of emails, lowercased, empty by default', () => {
    assert.deepEqual(parseConfig(env()).admins, []);
    assert.deepEqual(parseConfig(env({ MENG_ADMIN_EMAILS: 'A@B.org, c@d.vn,,a@b.org' })).admins, ['a@b.org', 'c@d.vn']);
    assert.throws(() => parseConfig(env({ MENG_ADMIN_EMAILS: 'đông' })), /MENG_ADMIN_EMAILS must list email addresses/);
  });

  test('a window covers whole UTC days: today by the hour, this ISO week or this month by the day', () => {
    const now = (Date.UTC(2026, 11, 17, 13, 27) as Timestamp);
    assert.deepEqual(adminWindow('day', now), { range: 'day', from: Date.UTC(2026, 11, 17), to: Date.UTC(2026, 11, 18), bucketMs: HOUR_MS, buckets: 24, firstDay: '2026-12-17', lastDay: '2026-12-17' });
    assert.deepEqual(adminWindow('week', now), { range: 'week', from: Date.UTC(2026, 11, 14), to: Date.UTC(2026, 11, 21), bucketMs: DAY_MS, buckets: 7, firstDay: '2026-12-14', lastDay: '2026-12-17' });
    assert.deepEqual(adminWindow('month', now), { range: 'month', from: Date.UTC(2026, 11, 1), to: Date.UTC(2027, 0, 1), bucketMs: DAY_MS, buckets: 31, firstDay: '2026-12-01', lastDay: '2026-12-17' });
    const sunday = Date.UTC(2026, 11, 20, 23, 59) as Timestamp;
    assert.deepEqual([adminWindow('week', sunday).firstDay, periodOfRange('week', sunday)], ['2026-12-14', '2026-W51'], 'Sunday ends the ISO week');
    assert.deepEqual([adminWindow('month', Date.UTC(2028, 1, 10) as Timestamp).buckets, periodOfRange('month', Date.UTC(2028, 1, 10) as Timestamp)], [29, '2028-02']);
    assert.equal(adminWindow('week', Date.UTC(2027, 0, 1) as Timestamp).firstDay, '2026-12-28', 'a week across the new year');
  });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
const bug: ReportDraft = {
  kind: 'bug', message: 'Bấm M thì popup không hiện', replyTo: 'ban@vidu.com',
  details: [{ key: 'meng', value: '0.4.0 (Chrome Web Store)' }, { key: 'account', value: 'Khách' }, { key: 'errors', value: '2026-11-22 10:02Z  popup  provider_unavailable' }],
  images: [{ type: 'image/png', name: 'anh-1.png', data: PNG.toString('base64') }, { type: 'image/jpeg', name: 'anh 2.jpg', data: JPEG.toString('base64') }],
};
const idea: ReportDraft = { kind: 'idea', message: '🦆'.repeat(ADMIN_EXCERPT + 60), replyTo: null, details: [], images: [] };

async function withReports(): Promise<{ lane: Lane; admin: string; bob: string; alice: string; guestId: string; bugId: string; ideaId: string }> {
  const { lane, admin, bob } = await seeded();
  const guest = await guestToken(lane);
  const filed = await json(await lane.send('POST', '/v1/reports', { token: guest, body: bug }));
  const alice = await signIn(lane, 'alice');
  lane.now += 60_000;
  const later = await json(await lane.send('POST', '/v1/reports', { token: alice.access, body: idea }));
  const guestId = lane.store.read.reports(null, 10).items.find((row) => row.kind === 'bug')!.sender;
  return { lane, admin, bob, alice: alice.access, guestId, bugId: String(filed.body.id), ideaId: String(later.body.id) };
}

describe('Test 37: the reports on the admin page', () => {
  test('only the admin reads the reports; anyone else gets not_found, even for a malformed path', async () => {
    const { lane, admin, bob, alice, bugId } = await withReports();
    const paths = ['/v1/admin/reports', `/v1/admin/reports/${bugId}`, `/v1/admin/reports/${bugId}/images/0`, '/v1/admin/reports?cursor=x', '/v1/admin/reports/nope', `/v1/admin/reports/${bugId}/images/9`];
    for (const options of [{ cookie: bob }, { token: alice }, { token: await guestToken(lane) }, {}]) {
      for (const path of paths) {
        const { status, body } = await json(await lane.send('GET', path, options));
        const session = 'cookie' in options || 'token' in options;
        assert.equal(status, session ? 404 : 401, `${path} answered ${status}`);
        assert.equal((body.error as { code: string }).code, session ? 'not_found' : 'unauthenticated');
      }
    }
    for (const path of paths.slice(0, 3)) {
      const answered = await lane.send('GET', path, { cookie: admin });
      assert.equal(answered.status, 200, path);
      assert.equal(answered.headers.get('cache-control'), 'no-store', 'a report holds what a person wrote, so no cache keeps it');
    }
  });

  test('the list is newest first, says whether an account or a guest sent each only when the sender said so, cuts the message, and pages', async () => {
    const { lane, admin, guestId, bugId, ideaId } = await withReports();
    const response = await lane.send('GET', '/v1/admin/reports', { cookie: admin });
    const text = await response.text();
    assert.ok(!text.includes(guestId.slice(2)), 'the guest id stays on the server');
    for (const id of lane.store.read.reports(null, 10).items.map((row) => row.sender.slice(2))) assert.ok(!text.includes(id), 'no sender id reaches the admin');
    const { items, next } = JSON.parse(text) as Page<AdminReport>;
    assert.equal(next, null);
    assert.deepEqual(items.map(({ id, kind, from, images, replyTo }) => ({ id, kind, from, images, replyTo })), [
      { id: ideaId, kind: 'idea', from: null, images: 0, replyTo: null },
      { id: bugId, kind: 'bug', from: 'guest', images: 2, replyTo: 'ban@vidu.com' },
    ]);
    assert.equal(Array.from(items[0].excerpt).length, ADMIN_EXCERPT, 'the excerpt counts code points, so a duck is never cut in half');
    assert.equal(items[1].excerpt, bug.message);
    assert.equal(items[1].at, T0 + HOUR_MS);

    const first = (await json(await lane.send('GET', '/v1/admin/reports?limit=1', { cookie: admin }))).body as unknown as Page<AdminReport>;
    assert.deepEqual(first.items.map((item) => item.id), [ideaId]);
    assert.notEqual(first.next, null);
    const second = (await json(await lane.send('GET', `/v1/admin/reports?limit=1&cursor=${encodeURIComponent(first.next!)}`, { cookie: admin }))).body as unknown as Page<AdminReport>;
    assert.deepEqual(second.items.map((item) => item.id), [bugId]);
    assert.equal((await lane.send('GET', '/v1/admin/reports?cursor=x', { cookie: admin })).status, 422);
    const ideaDetail = (await json(await lane.send('GET', `/v1/admin/reports/${ideaId}`, { cookie: admin }))).body as unknown as AdminReportDetail;
    assert.equal(ideaDetail.from, null, 'a sender who attached nothing is neither an account nor a guest to the admin');
  });

  test('a report opens whole with the weight of each image, and each image comes alone as it was sent', async () => {
    const { lane, admin, bugId } = await withReports();
    const detail = (await json(await lane.send('GET', `/v1/admin/reports/${bugId}`, { cookie: admin }))).body as unknown as AdminReportDetail;
    assert.deepEqual(detail, {
      id: bugId, at: T0 + HOUR_MS, keptUntil: T0 + HOUR_MS + REPORT_LIMITS.keepDays * DAY_MS, kind: 'bug', from: 'guest', message: bug.message, replyTo: 'ban@vidu.com',
      details: bug.details, images: [{ type: 'image/png', name: 'anh-1.png', bytes: PNG.length }, { type: 'image/jpeg', name: 'anh 2.jpg', bytes: JPEG.length }],
    });
    const second = (await json(await lane.send('GET', `/v1/admin/reports/${bugId}/images/1`, { cookie: admin }))).body as unknown as AdminReportImage;
    assert.deepEqual([second.type, second.name, Buffer.from(second.data, 'base64')], ['image/jpeg', 'anh 2.jpg', JPEG]);
    assert.equal((await lane.send('GET', `/v1/admin/reports/${bugId}/images/2`, { cookie: admin })).status, 404, 'past the last image');
    assert.equal((await lane.send('GET', `/v1/admin/reports/${bugId}/images/x`, { cookie: admin })).status, 422);
    assert.equal((await lane.send('GET', '/v1/admin/reports/M-ZZZZZZ', { cookie: admin })).status, 404);
    assert.equal((await lane.send('GET', '/v1/admin/reports/nope', { cookie: admin })).status, 422);

    const { status } = await lane.send('DELETE', `/v1/reports/${bugId}`, { token: await guestToken(lane) });
    assert.equal(status, 404, 'another guest cannot delete it');
    lane.now += (REPORT_LIMITS.keepDays + 1) * DAY_MS;
    lane.store.write((tx) => tx.reports.purge((lane.now - REPORT_LIMITS.keepDays * DAY_MS) as Timestamp));
    assert.equal((await lane.send('GET', `/v1/admin/reports/${bugId}`, { cookie: admin })).status, 404, 'an expired report is gone for the admin too');
  });
});

describe('Test 37: what a report holds reaches the admin as data, never as markup', () => {
  test('an HTML file sent as a GIF is refused; a GIF that carries HTML comes back only as base64 inside JSON', async () => {
    const lane = openLane({ MENG_ADMIN_EMAILS: 'alice@example.com' });
    const admin = await webSignIn(lane, 'alice');
    const token = await guestToken(lane);
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    const disguised = { ...bug, images: [{ type: 'image/gif' as const, name: 'cat.gif', data: html.toString('base64') }] };
    assert.equal((await json(await lane.send('POST', '/v1/reports', { token, body: disguised }))).status, 422, 'its first bytes are not a GIF');
    const polyglot = Buffer.concat([Buffer.from('GIF89a'), html]);
    const sent = await json(await lane.send('POST', '/v1/reports', { token, body: { ...bug, images: [{ type: 'image/gif', name: '<img src=x onerror=alert(1)>.gif', data: polyglot.toString('base64') }] } }));
    const response = await lane.send('GET', `/v1/admin/reports/${String(sent.body.id)}/images/0`, { cookie: admin });
    assert.equal(response.headers.get('content-type'), 'application/json');
    const image = (await response.json()) as AdminReportImage;
    assert.deepEqual([image.type, image.name, Buffer.from(image.data, 'base64')], ['image/gif', '<img src=x onerror=alert(1)>.gif', polyglot]);
  });
});
