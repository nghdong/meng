import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { ReportDraft, ReportId, Timestamp } from '@meng/domain';
import { REPORT_LIMITS } from '@meng/domain';
import { FEATURES, RATE_LIMITS, run } from '@meng/server';
import { BATCH } from '@meng/wire';
import { T0, codeOf, guestToken, json, openLane, signIn } from './kit.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const png = (size = PNG.length): string => Buffer.concat([PNG, Buffer.alloc(Math.max(0, size - PNG.length), 7)]).toString('base64');
const draft = (extra: Partial<ReportDraft> = {}): ReportDraft => ({
  kind: 'bug', message: 'Bấm M thì popup không hiện', replyTo: 'ban@vidu.com',
  details: [{ key: 'meng', value: '0.2.0 (Chrome Web Store)' }, { key: 'errors', value: '20:02 popup provider_unavailable' }],
  images: [{ type: 'image/png', name: 'anh-1.png', data: png() }], ...extra,
});
const DAY_MS = 86_400_000;

describe('POST /v1/reports', () => {
  test('a guest and a user each file a report, which the operator reads back whole, images included', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const guest = await guestToken(lane);
    const sent = await json(await lane.send('POST', '/v1/reports', { token: guest, body: draft() }));
    assert.equal(sent.status, 200);
    assert.match(String(sent.body.id), /^M-[0-9A-Z]{6}$/);
    assert.equal(sent.body.keptUntil, T0 + REPORT_LIMITS.keepDays * DAY_MS);
    const { access, user } = await signIn(lane, 'alice');
    const idea = await json(await lane.send('POST', '/v1/reports', { token: access, body: draft({ kind: 'idea', message: '', replyTo: null, images: [] }) }));
    assert.equal(idea.status, 200);

    const listed = lane.store.read.reports(null, 10).items;
    assert.deepEqual(listed.map(({ id, kind, images }) => [id, kind, images]).sort(), [[sent.body.id, 'bug', 1], [idea.body.id, 'idea', 0]].sort());
    assert.deepEqual(listed.map((row) => row.sender).sort(), [`u:${user}`, listed.find((row) => row.kind === 'bug')!.sender].sort());
    const held = lane.store.read.report(sent.body.id as ReportId)!;
    assert.deepEqual([held.message, held.replyTo, held.details], [draft().message, draft().replyTo, draft().details]);
    assert.deepEqual(Buffer.from(held.images[0]!.bytes), PNG);
  });

  test('the server says it takes reports in GET /v1/config', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const { body } = await json(await lane.send('GET', '/v1/config'));
    assert.ok((body.api as { features: string[] }).features.includes('reports'));
    assert.ok(FEATURES.includes('reports'));
    assert.equal(body.lookupsKept, 0, 'how many lookups an account keeps, 0 for all');
  });

  test('no token: 401, and nothing is kept', { timeout: 10_000 }, async () => {
    const lane = openLane();
    assert.equal(await codeOf(lane.send('POST', '/v1/reports', { body: draft() })), 'unauthenticated');
    assert.deepEqual(lane.store.read.reports(null, 10).items, []);
  });

  test('the codec refuses a bad kind, an unknown field, a bad address, bad base64 and too many images or details', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    const refused = async (body: unknown) => codeOf(lane.send('POST', '/v1/reports', { token, body }));
    assert.equal(await refused({ ...draft(), kind: 'rant' }), 'invalid_request');
    assert.equal(await refused({ ...draft(), page: 'https://x.test' }), 'invalid_request');
    assert.equal(await refused(draft({ replyTo: 'not an address' })), 'invalid_request');
    assert.equal(await refused(draft({ images: [{ type: 'image/png', name: 'a', data: 'not base64!' }] })), 'invalid_request');
    assert.equal(await refused(draft({ images: Array.from({ length: REPORT_LIMITS.images + 1 }, () => draft().images[0]!) })), 'too_large');
    assert.equal(await refused(draft({ details: Array.from({ length: REPORT_LIMITS.details + 1 }, () => ({ key: 'k', value: 'v' })) })), 'too_large');
    assert.equal(await refused(draft({ message: 'ạ'.repeat(REPORT_LIMITS.message + 1) })), 'too_large');
    assert.deepEqual(lane.store.read.reports(null, 10).items, []);
  });

  test('an image whose bytes are not the type it claims is refused, and one over 5 MB is too large', { timeout: 20_000 }, async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    const fake = Buffer.from('<svg onload=alert(1)>').toString('base64').padEnd(32, 'A');
    assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token, body: draft({ images: [{ type: 'image/png', name: 'x.png', data: fake.slice(0, fake.length - (fake.length % 4)) }] }) })), 'invalid_request');
    assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token, body: draft({ images: [{ type: 'image/png', name: 'big.png', data: png(REPORT_LIMITS.imageBytes + 3) }] }) })), 'too_large');
    const three = Array.from({ length: 3 }, (_, n) => ({ type: 'image/png' as const, name: `${n}.png`, data: png(REPORT_LIMITS.imageBytes) }));
    assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token, body: draft({ images: three }) })), 'ok');
    assert.equal(lane.store.read.reports(null, 10).items.length, 1);
  });

  test('only the report route takes a body over 1 MiB, and even it stops at BATCH.reportBytes', { timeout: 20_000 }, async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    assert.equal(await codeOf(lane.send('POST', '/v1/usage', { token, raw: ' '.repeat(BATCH.bodyBytes + 1) })), 'too_large');
    assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token, raw: ' '.repeat(BATCH.reportBytes + 1) })), 'too_large');
  });

  test(`the report bucket stops an address at ${RATE_LIMITS.report.max} an hour, even when it changes guest tokens`, { timeout: 10_000 }, async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    const small = draft({ images: [] });
    for (let n = 0; n < RATE_LIMITS.report.max; n++) assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token: await guestToken(lane), body: small })), 'ok');
    assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token: await guestToken(lane), body: small })), 'rate_limited');
    assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token, body: small, peer: '203.0.113.9' })), 'ok');
    lane.now += 3_600_000;
    assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token, body: small })), 'ok');
  });

  test('a refused report does not count against the report bucket, but every body spends report_bytes', { timeout: 20_000 }, async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    const fake = draft({ images: [{ type: 'image/png', name: 'a.png', data: Buffer.from('not a png at all').toString('base64') }] });
    for (let n = 0; n < RATE_LIMITS.report.max + 5; n++) assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token, body: fake })), 'invalid_request');
    assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token, body: draft() })), 'ok');
    const big = draft({ images: [0, 1, 2].map((n) => ({ type: 'image/png' as const, name: `${n}.png`, data: png(REPORT_LIMITS.imageBytes - 1) })) });
    const codes: string[] = [];
    for (let n = 0; n < 6; n++) codes.push(await codeOf(lane.send('POST', '/v1/reports', { token, body: big, peer: '203.0.113.7' })));
    assert.deepEqual(codes, ['ok', 'ok', 'ok', 'rate_limited', 'rate_limited', 'rate_limited'], 'three full reports of about 20 MiB fill the 64 MiB of an hour');
  });

  test(`the server reads ${2} report bodies at a time and asks the next to wait`, { timeout: 20_000 }, async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    const codes = await Promise.all([0, 1, 2].map((n) => codeOf(lane.send('POST', '/v1/reports', { token, body: draft(), peer: `198.51.100.${n}` }))));
    assert.deepEqual(codes.sort(), ['capacity_exhausted', 'ok', 'ok']);
    assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token, body: draft() })), 'ok', 'a slot frees once a report is read');
  });

  test('reports older than keepDays are purged before a new one is kept, and a full store lets the oldest go', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    const old = await json(await lane.send('POST', '/v1/reports', { token, body: draft() }));
    lane.now += REPORT_LIMITS.keepDays * DAY_MS + 1;
    await lane.send('POST', '/v1/reports', { token, body: draft() });
    assert.equal(lane.store.read.report(old.body.id as ReportId), null);
    assert.equal(lane.store.read.reports(null, 10).items.length, 1);
    lane.store.write((tx) => tx.reports.add({
      id: 'M-FULL00' as ReportId, at: (lane.now - 2 * DAY_MS) as Timestamp, sender: 'g:x', kind: 'bug', message: '', replyTo: null, details: [], images: [],
    }, REPORT_LIMITS.storeBytes - 10));
    lane.now += 1;
    const kept = await json(await lane.send('POST', '/v1/reports', { token, body: draft() }));
    assert.equal(kept.status, 200);
    assert.equal(lane.store.read.report('M-FULL00' as ReportId), null, 'the oldest report made room');
    assert.ok(lane.store.read.report(kept.body.id as ReportId) !== null);
  });

  test('once the screenshots of a day weigh dayImageBytes, reports with images wait for the next day and reports without still go', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    lane.store.write((tx) => tx.reports.add({
      id: 'M-DAY000' as ReportId, at: lane.now as Timestamp, sender: 'g:x', kind: 'bug', message: '', replyTo: null, details: [], images: [],
    }, REPORT_LIMITS.dayImageBytes));
    assert.equal(await codeOf(lane.send('POST', '/v1/reports', { token, body: draft() })), 'capacity_exhausted');
    assert.equal((await lane.send('POST', '/v1/reports', { token, body: draft({ images: [] }) })).status, 200);
    lane.now += DAY_MS;
    assert.equal((await lane.send('POST', '/v1/reports', { token, body: draft() })).status, 200);
  });
});

describe('DELETE /v1/reports/{id}', () => {
  test('the sender deletes its report; another sender, a second delete and a made-up code all get not_found', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const mine = await guestToken(lane);
    const other = await guestToken(lane);
    const { body } = await json(await lane.send('POST', '/v1/reports', { token: mine, body: draft() }));
    const path = `/v1/reports/${String(body.id)}`;
    assert.equal(await codeOf(lane.send('DELETE', path, { token: other })), 'not_found');
    assert.equal((await lane.send('DELETE', path, { token: mine })).status, 204);
    assert.equal(lane.store.read.report(body.id as ReportId), null);
    assert.equal(await codeOf(lane.send('DELETE', path, { token: mine })), 'not_found');
    assert.equal(await codeOf(lane.send('DELETE', '/v1/reports/M-ZZZZZZ', { token: mine })), 'not_found');
    assert.equal(await codeOf(lane.send('DELETE', '/v1/reports/1%20OR%201', { token: mine })), 'invalid_request');
  });

  test("deleting an account deletes the account's reports and leaves a guest's", { timeout: 10_000 }, async () => {
    const lane = openLane();
    const { access } = await signIn(lane, 'bob');
    const guest = await guestToken(lane);
    await lane.send('POST', '/v1/reports', { token: access, body: draft() });
    const kept = await json(await lane.send('POST', '/v1/reports', { token: guest, body: draft() }));
    assert.equal((await lane.send('POST', '/v1/me/delete', { token: access, body: { confirm: 'delete' } })).status, 204);
    assert.deepEqual(lane.store.read.reports(null, 10).items.map((row) => row.id), [kept.body.id]);
  });
});

describe('meng reports', () => {
  test('lists the newest reports, prints one, and writes its images into a folder', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    const { body } = await json(await lane.send('POST', '/v1/reports', { token, body: draft() }));
    lane.store.close();
    const list = await quietly(['reports'], { MENG_DB: lane.file });
    assert.equal(list.code, 0);
    assert.ok(list.lines.some((line) => line.startsWith(`${String(body.id)}\t`) && line.includes('Bấm M thì popup không hiện')), list.lines.join('\n'));
    const folder = mkdtempSync(join(tmpdir(), 'meng-reports-'));
    const one = await quietly(['reports', String(body.id), folder], { MENG_DB: lane.file });
    assert.equal(one.code, 0);
    assert.ok(one.lines.some((line) => line.includes('provider_unavailable')), one.lines.join('\n'));
    const image = join(folder, `${String(body.id)}-1.png`);
    assert.ok(existsSync(image));
    assert.deepEqual(readFileSync(image), PNG);
    assert.equal((await quietly(['reports', 'nope'], { MENG_DB: lane.file })).code, 2);
    assert.equal((await quietly(['reports', 'M-ZZZZZZ'], { MENG_DB: lane.file })).code, 1);
  });

  test('a control character in a report never reaches the terminal of the operator', { timeout: 10_000 }, async () => {
    const lane = openLane();
    const token = await guestToken(lane);
    const evil = '\u001b]8;;https://x.test\u0007click\u001b[2J';
    const { body } = await json(await lane.send('POST', '/v1/reports', { token, body: { ...draft(), message: evil, details: [{ key: 'errors', value: evil }] } }));
    lane.store.close();
    for (const argv of [['reports'], ['reports', String(body.id)]]) {
      const out = await quietly(argv, { MENG_DB: lane.file });
      assert.equal(out.code, 0);
      assert.doesNotMatch(out.lines.join('\n'), /[\u001b\u0007]/);
      assert.ok(out.lines.some((line) => line.includes('\ufffd]8;;https://x.test\ufffdclick')), out.lines.join('\n'));
    }
  });
});

async function quietly(argv: string[], vars: Record<string, string | undefined>): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const [log, error] = [console.log, console.error];
  console.log = (...parts: unknown[]) => { lines.push(parts.join(' ')); };
  console.error = (...parts: unknown[]) => { lines.push(parts.join(' ')); };
  try {
    return { code: await run(argv, vars), lines };
  } finally {
    [console.log, console.error] = [log, error];
  }
}
