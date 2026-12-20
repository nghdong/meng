import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ChangeNotice } from '@meng/client';
import type { DeviceStore } from '@meng/client/extension';
import type { Capture, Change, LookupId, PageRef, Rev, Timestamp, UsageReport } from '@meng/domain';
import { deriveKeys, lemmaKey, newChangeId, pageKeyOf } from '@meng/domain';
import { dumpIdbStore, openIdbStore } from '@meng/store-idb';
import { PAGE, T0, capture, entry, explained, fresh, plantLocal, rawPut, saved, seedLookup, seedSession, session } from './fixtures.ts';

const erase = (lookupId: LookupId): Extract<Change, { kind: 'lookup.erase' }> => ({ id: newChangeId(T0), at: T0, kind: 'lookup.erase', lookupId });
const REPORT: UsageReport = { provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 } };
const rows = async (factory: IDBFactory, store: string): Promise<unknown[]> => ((await dumpIdbStore(factory))[store] ?? []).map((row) => row.value);
const draftsOn = async (factory: IDBFactory) => (await rows(factory, 'drafts')) as Array<{ draft: { capture: { id: string }; result: { kind: string } }; owner: string; status: string; extra?: string }>;
async function opened(): Promise<{ factory: IDBFactory; store: DeviceStore }> {
  const factory = fresh();
  return { factory, store: await openIdbStore(factory) };
}

describe('drafts', () => {
  test('open writes an open draft labelled guest, and resolves only once a second connection can read it', async () => {
    const { factory, store } = await opened();
    const c = capture('ran');
    assert.equal(await store.drafts.open(c), 'guest');
    const [draft] = await draftsOn(factory);
    assert.deepEqual({ id: draft?.draft.capture.id, owner: draft?.owner, status: draft?.status }, { id: c.id, owner: 'guest', status: 'open' });
  });

  test('open reads the owner from the session in its own transaction: the account, or guest while the account is leaving', async () => {
    const { factory, store } = await opened();
    await seedSession(factory, session('u1'));
    assert.equal(await store.drafts.open(capture('ran')), 'u1');
    await seedSession(factory, session('u1', { leaving: true }));
    assert.equal(await store.drafts.open(capture('walked')), 'guest');
  });

  test('open never overwrites a draft that already has this id', async () => {
    const { factory, store } = await opened();
    const c = capture('ran');
    await store.drafts.open(c);
    await store.drafts.finish(c.id, explained('chạy'));
    await store.drafts.open(c);
    const [draft] = await draftsOn(factory);
    assert.deepEqual({ status: draft?.status, result: draft?.draft.result.kind }, { status: 'ready', result: 'explained' });
  });

  test('finish completes only an open draft: a missing draft is not recreated and a ready draft is not overwritten', async () => {
    const { factory, store } = await opened();
    await store.drafts.finish(capture('ghost').id, explained('ma'));
    assert.equal((await draftsOn(factory)).length, 0, 'a result recreated a missing draft');
    const c = capture('ran');
    await store.drafts.open(c);
    await store.drafts.finish(c.id, explained('chạy'));
    await store.drafts.finish(c.id, { kind: 'none', aiError: 'interrupted' });
    const item = await store.reads.item(c.id);
    assert.equal(item?.answer?.kind === 'word' ? item.answer.meaning : null, 'chạy');
  });

  test('finish keeps fields a newer build wrote on the row', async () => {
    const { factory, store } = await opened();
    const c = capture('ran');
    await store.drafts.open(c);
    const [row] = await draftsOn(factory);
    await rawPut(factory, 'drafts', [{ value: { ...row, extra: 'from a newer build' } }]);
    await store.drafts.finish(c.id, explained('chạy'));
    const [after] = await draftsOn(factory);
    assert.deepEqual({ status: after?.status, extra: after?.extra }, { status: 'ready', extra: 'from a newer build' });
  });

  test('a guest discard deletes the draft and queues nothing; an account discard queues the erase in the same transaction', async () => {
    const { factory, store } = await opened();
    const g = capture('ran');
    await store.drafts.open(g);
    await store.drafts.discard(g.id, erase(g.id));
    assert.deepEqual({ drafts: (await draftsOn(factory)).length, changes: (await rows(factory, 'changes')).length }, { drafts: 0, changes: 0 });
    await seedSession(factory, session('u1'));
    const a = capture('walked');
    await store.drafts.open(a);
    await store.drafts.discard(a.id, erase(a.id));
    const changes = (await rows(factory, 'changes')) as Array<{ seq: number; change: Change; attempts: number; parked: boolean }>;
    assert.deepEqual({ drafts: (await draftsOn(factory)).length, kinds: changes.map((q) => q.change.kind), parked: changes[0]?.parked }, { drafts: 0, kinds: ['lookup.erase'], parked: false });
  });

  test('sweep turns the open drafts captured before the cut-off into ready ones with interrupted, and leaves the rest', { timeout: 10_000 }, async () => {
    const { factory, store } = await opened();
    const dead = capture('ran');
    const young = { ...capture('walked'), capturedAt: (T0 + 20 * 60_000) as Timestamp };
    const done = capture('slept');
    for (const c of [dead, young, done]) await store.drafts.open(c);
    await store.drafts.finish(done.id, explained('ngủ'));
    const notices: ChangeNotice[] = [];
    store.onChange((notice) => notices.push(notice));
    await store.drafts.sweep((T0 + 15 * 60_000) as Timestamp, []);
    await Promise.resolve();
    const byId = new Map((await draftsOn(factory)).map((row) => [row.draft.capture.id, row]));
    assert.deepEqual([byId.get(dead.id)?.status, (byId.get(dead.id)?.draft.result as { aiError?: string }).aiError], ['ready', 'interrupted']);
    assert.equal(byId.get(young.id)?.status, 'open');
    assert.deepEqual([byId.get(done.id)?.status, byId.get(done.id)?.draft.result.kind], ['ready', 'explained']);
    const item = await store.reads.item(dead.id);
    assert.deepEqual(item?.at === 'device' ? [item.draft, item.aiError, item.answer] : null, ['ready', 'interrupted', null]);
    assert.deepEqual(notices, [{ pages: [pageKeyOf(PAGE)] }]);
  });

  test('sweep leaves an open draft of another owner', { timeout: 10_000 }, async () => {
    const { factory, store } = await opened();
    await seedSession(factory, session('u1'));
    const mine = capture('ran');
    await store.drafts.open(mine);
    await seedSession(factory, session('u2'));
    await store.drafts.sweep((T0 + 15 * 60_000) as Timestamp, []);
    assert.equal((await draftsOn(factory))[0]?.status, 'open');
  });

  test('sweep leaves an old open draft whose lookup the caller says still runs', { timeout: 10_000 }, async () => {
    const { factory, store } = await opened();
    const alive = capture('ran');
    const dead = capture('walked');
    for (const c of [alive, dead]) await store.drafts.open(c);
    await store.drafts.sweep((T0 + 15 * 60_000) as Timestamp, [alive.id]);
    const byId = new Map((await draftsOn(factory)).map((row) => [row.draft.capture.id, row.status]));
    assert.deepEqual([byId.get(alive.id), byId.get(dead.id)], ['open', 'ready']);
  });

  test('discard leaves a draft that belongs to another owner', async () => {
    const { factory, store } = await opened();
    const g = capture('ran');
    await store.drafts.open(g);
    await seedSession(factory, session('u1'));
    await store.drafts.discard(g.id, erase(g.id));
    assert.equal((await draftsOn(factory)).length, 1);
  });
});

describe('usage', () => {
  test('a guest report is queued; a report arriving after sign-in is dropped, because the attached draft carries its own usage', async () => {
    const { factory, store } = await opened();
    await store.usage.push(REPORT);
    await seedSession(factory, session('u1'));
    await store.usage.push(REPORT);
    assert.deepEqual(await rows(factory, 'usage'), [REPORT]);
  });

  test('take hands out the oldest reports up to the limit and deletes them in the same transaction', { timeout: 10_000 }, async () => {
    const { factory, store } = await opened();
    const reports = [1, 2, 3].map((input): UsageReport => ({ ...REPORT, usage: { ...REPORT.usage, input } }));
    for (const report of reports) await store.usage.push(report);
    assert.deepEqual(await store.usage.take(2), reports.slice(0, 2));
    assert.deepEqual(await rows(factory, 'usage'), reports.slice(2));
    assert.deepEqual(await store.usage.take(10), reports.slice(2));
    assert.deepEqual(await store.usage.take(10), []);
  });

  test('take with a limit below 1 hands out nothing and leaves the queue', { timeout: 10_000 }, async () => {
    const { factory, store } = await opened();
    await store.usage.push(REPORT);
    assert.deepEqual([await store.usage.take(0), await store.usage.take(-5), await store.usage.take(0.5)], [[], [], []]);
    assert.deepEqual(await rows(factory, 'usage'), [REPORT]);
  });

  test('take returns at most 500 reports, whatever the limit', { timeout: 10_000 }, async () => {
    const { factory, store } = await opened();
    await rawPut(factory, 'usage', Array.from({ length: 501 }, () => ({ value: REPORT })));
    assert.equal((await store.usage.take(10_000)).length, 500);
    assert.equal((await rows(factory, 'usage')).length, 1);
  });

  test('queued says whether a report waits, and takes none out', { timeout: 10_000 }, async () => {
    const { factory, store } = await opened();
    assert.equal(await store.usage.queued(), false);
    await store.usage.push(REPORT);
    assert.equal(await store.usage.queued(), true);
    assert.deepEqual(await rows(factory, 'usage'), [REPORT]);
    await store.usage.take(10);
    assert.equal(await store.usage.queued(), false);
  });

  test('the queue is the guest\'s: under a session take returns nothing, queued says false and clear deletes nothing; with no session clear empties it', { timeout: 10_000 }, async () => {
    const { factory, store } = await opened();
    await store.usage.push(REPORT);
    await seedSession(factory, session('u1'));
    assert.deepEqual(await store.usage.take(10), []);
    assert.equal(await store.usage.queued(), false);
    await store.usage.clear();
    assert.equal((await rows(factory, 'usage')).length, 1);
    await seedSession(factory, session('u1', { leaving: true }));
    await store.usage.clear();
    assert.equal((await rows(factory, 'usage')).length, 0);
  });
});

describe('local dictionary entries', () => {
  test('put writes an entry only when it replaces the one the device has', async () => {
    const { store } = await opened();
    const c = capture('ran');
    await store.drafts.open(c);
    await store.local.put(c.id, [{ type: 'dictionary', value: entry('ran', 100, 'chạy') }]);
    await store.local.put(c.id, [{ type: 'dictionary', value: entry('ran', 200, 'chạy') }]);
    assert.equal((await store.local.dictionary('ran' as never))?.fetchedAt, 100, 'the same content with a later fetchedAt replaced the entry');
    await store.local.put(c.id, [{ type: 'dictionary', value: entry('ran', 300, null, []) }]);
    assert.equal((await store.local.dictionary('ran' as never))?.translation, 'chạy', 'an entry that lost a source replaced one that had it');
    await store.local.put(c.id, [{ type: 'dictionary', value: entry('ran', 400, 'đã chạy') }]);
    assert.equal((await store.local.dictionary('ran' as never))?.translation, 'đã chạy');
  });

  test('with a session, the replica entry wins unless the local one replaces it; without one, the replica is not read', async () => {
    const { factory, store } = await opened();
    await rawPut(factory, 'dictionary', [{ value: { entity: { type: 'dictionary', value: { ...entry('ran', 500, 'chạy (server)'), rev: 7 } }, gen: 1 } }]);
    const c = capture('ran');
    await store.drafts.open(c);
    await store.local.put(c.id, [{ type: 'dictionary', value: entry('ran', 100, 'chạy') }]);
    assert.equal((await store.local.dictionary('ran' as never))?.translation, 'chạy', 'a leftover replica row was read without a session');
    await seedSession(factory, session('u1'));
    assert.equal((await store.local.dictionary('ran' as never))?.translation, 'chạy (server)');
    await store.local.put(c.id, [{ type: 'dictionary', value: entry('ran', 600, 'chạy (mới)') }]);
    assert.equal((await store.local.dictionary('ran' as never))?.translation, 'chạy (mới)');
  });
});

describe('pageMarks', () => {
  test('marks every guest draft of the page once per place, keeps the answered one, and skips other pages', async () => {
    const { store } = await opened();
    const first = capture('ran');
    const retry = { ...capture('ran'), anchor: first.anchor };
    const other = capture('walked');
    const elsewhere = capture('ran', { page: { kind: 'web', url: 'https://example.com/other', title: 'Other' } });
    for (const c of [first, retry, other, elsewhere]) await store.drafts.open(c);
    await store.drafts.finish(first.id, explained('chạy'));
    await store.drafts.finish(retry.id, { kind: 'none', aiError: 'provider_unavailable' });
    const marks = await store.reads.pageMarks({ ...PAGE, url: 'https://example.com/story' });
    assert.equal(marks.pageKey, pageKeyOf(PAGE));
    assert.deepEqual(marks.marks.map((m) => [m.text, m.lookupId, m.pending, m.meaning, m.waiting]).sort(), [['ran', first.id, true, 'chạy', false], ['walked', other.id, true, null, true]],
      'a draft the AI is still answering is waiting; a finished one is not');
    assert.deepEqual(marks.marks.find((m) => m.text === 'ran')?.forms, ['ran']);
  });

  test('a guest ignore rule for the page shows in ignoredBy, and the device dictionary entry fills phonetic and senses', async () => {
    const { factory, store } = await opened();
    await plantLocal(factory, [{ type: 'ignore', value: { scope: 'page', value: 'https://example.com/story', subdomains: false, ignored: true } }]);
    await plantLocal(factory, [{ type: 'dictionary', value: entry('ran', 100, 'chạy') }]);
    await store.drafts.open(capture('ran'));
    const marks = await store.reads.pageMarks(PAGE);
    assert.deepEqual(marks.ignoredBy.map((rule) => [rule.scope, rule.value]), [['page', 'https://example.com/story']]);
    assert.deepEqual({ phonetic: marks.marks[0]?.phonetic, senses: marks.marks[0]?.senses }, { phonetic: '/ran/', senses: [{ pos: 'verb', terms: ['chạy'] }] });
  });

  test('replica rows show only under a session: hidden lookups are left out, a draft with a saved twin is skipped, status and forms come from the replica', async () => {
    const { factory, store } = await opened();
    const shown = capture('ran');
    const hidden = capture('walked');
    await seedLookup(factory, saved(shown, 10, { lemma: 'run' }));
    await seedLookup(factory, saved(hidden, 11, { hidden: true }));
    await rawPut(factory, 'words', [{ value: { entity: { type: 'word', value: { lemma: lemmaKey('run'), rev: 12, status: 'known' } }, gen: 1 } }]);
    await store.drafts.open(shown);
    assert.deepEqual((await store.reads.pageMarks(PAGE)).marks.map((m) => [m.lookupId, m.pending]), [[shown.id, true]], 'a leftover replica was read without a session');
    await seedSession(factory, session('u1'));
    const marks = (await store.reads.pageMarks(PAGE)).marks;
    assert.deepEqual(marks.map((m) => ({ id: m.lookupId, pending: m.pending, waiting: m.waiting, lemma: m.lemma, status: m.status, forms: m.forms })),
      [{ id: shown.id, pending: false, waiting: false, lemma: 'run', status: 'known', forms: ['ran'] }]);
  });

  test('forms list each surface form of the lemma once, from every page, whatever the number of lookups', async () => {
    const { factory, store } = await opened();
    const OTHER: PageRef = { kind: 'web', url: 'https://example.com/other', title: 'Other' };
    const here = capture('ran');
    await seedLookup(factory, saved(here, 1, { lemma: 'run' }));
    let rev = 2;
    for (const text of ['runs', 'ran', 'running', 'runs', 'ran', 'running']) await seedLookup(factory, saved(capture(text, { page: OTHER }), rev++, { lemma: 'run' }));
    await seedLookup(factory, saved(capture('walked', { page: OTHER }), rev++, { lemma: 'walk' }));
    await seedSession(factory, session('u1'));
    const [mark] = (await store.reads.pageMarks(PAGE)).marks;
    assert.deepEqual([...mark!.forms].sort(), ['ran', 'running', 'runs']);
  });

  test('details: false leaves out the forms, the dictionary and the status; formsOf and markDictionary read them on their own', async () => {
    const { factory, store } = await opened();
    const OTHER: PageRef = { kind: 'web', url: 'https://example.com/other', title: 'Other' };
    const here = capture('ran');
    await seedLookup(factory, saved(here, 1, { lemma: 'run' }));
    await seedLookup(factory, saved(capture('runs', { page: OTHER }), 2, { lemma: 'run' }));
    await rawPut(factory, 'words', [{ value: { entity: { type: 'word', value: { lemma: lemmaKey('run'), rev: 3, status: 'known' } }, gen: 1 } }]);
    await plantLocal(factory, [{ type: 'dictionary', value: entry('ran', 100, 'chạy') }]);
    const passage = capture('ran away fast');
    await store.drafts.open(passage);
    assert.deepEqual(await store.reads.formsOf([lemmaKey('run')]), [{ lemma: 'run', forms: [] }], 'no forms are read without a session');
    await seedSession(factory, session('u1'));
    const full = (await store.reads.pageMarks(PAGE)).marks.find((m) => m.lookupId === here.id)!;
    const slim = (await store.reads.pageMarks(PAGE, { details: false })).marks.find((m) => m.lookupId === here.id)!;
    assert.deepEqual({ forms: [...full.forms].sort(), status: full.status, phonetic: full.phonetic }, { forms: ['ran', 'runs'], status: 'known', phonetic: '/ran/' });
    assert.deepEqual(slim, { ...full, forms: [], status: null, phonetic: null, senses: [] }, 'the rest of the mark is the same');
    const forms = await store.reads.formsOf([lemmaKey('run'), lemmaKey('walk'), lemmaKey('run')]);
    assert.deepEqual(forms.map((one) => [one.lemma, [...one.forms].sort()]), [['run', ['ran', 'runs']], ['walk', []]], 'each lemma once');
    assert.deepEqual({ phonetic: (await store.reads.markDictionary(here.id))?.phonetic }, { phonetic: '/ran/' }, 'a saved lookup');
    assert.equal(await store.reads.markDictionary(passage.id), null, 'a passage has no dictionary');
    assert.equal(await store.reads.markDictionary(capture('ran').id), null, 'an unknown lookup');
  });

  test('markDictionary reads the word of a guest draft too', async () => {
    const { factory, store } = await opened();
    await plantLocal(factory, [{ type: 'dictionary', value: entry('ran', 100, 'chạy') }]);
    const draft = capture('ran');
    await store.drafts.open(draft);
    assert.equal((await store.reads.markDictionary(draft.id))?.translation, 'chạy');
  });
});

describe('recall', () => {
  test('returns the current owner\'s finished drafts at the same place or spot, and leaves out a draft that is still open', async () => {
    const { factory, store } = await opened();
    const open = capture('ran');
    const done = capture('ran', { anchor: null });
    const failed = capture('ran');
    for (const c of [open, done, failed]) await store.drafts.open(c);
    await store.drafts.finish(done.id, explained('chạy'));
    await store.drafts.finish(failed.id, { kind: 'none', aiError: 'key_rejected' });
    const candidates = await store.reads.recall(deriveKeys(capture('ran')));
    assert.deepEqual(candidates.map((c) => [c.id, c.answer?.kind ?? null, c.hidden, c.lemma]).sort(), [[done.id, 'word', false, null], [failed.id, null, false, null]].sort());
    await seedSession(factory, session('u1'));
    assert.equal((await store.reads.recall(deriveKeys(capture('ran')))).length, 2, 'guest drafts stay visible to the account that holds the device');
  });
});

describe('every list is capped at 500 rows (law 1)', () => {
  test('recall, pageMarks and history return at most 500 rows, the newest first', async () => {
    const { store } = await opened();
    const place = capture('ran');
    const made: Capture[] = [];
    for (let i = 0; i < 600; i++) {
      const c = i % 2 === 0 ? { ...capture('ran'), anchor: place.anchor } : capture(`word${i}`);
      made.push(c);
      await store.drafts.open(c);
      await store.drafts.finish(c.id, { kind: 'none', aiError: 'key_rejected' });
    }
    const candidates = await store.reads.recall(deriveKeys(place));
    assert.equal(candidates.length, 125, 'one place has 300 drafts with the same place and spot keys; each scan keeps the newest 125');
    assert.ok(candidates.some((c) => c.id === made[598]!.id), 'the newest draft at the place was dropped');
    const marks = (await store.reads.pageMarks(PAGE)).marks;
    assert.equal(marks.length, 301, 'one mark per place: 300 words and one shared place');
    const history = await store.reads.history({ cursor: null, limit: 10_000, hidden: 'exclude' });
    assert.deepEqual({ length: history.items.length, first: history.items[0]?.id, next: history.next }, { length: 500, first: made[599]!.id, next: history.items[499]!.id });
  });

  test('pageMarks keeps the 500 newest places of a page with more', async () => {
    const { store } = await opened();
    const made: LookupId[] = [];
    for (let i = 0; i < 520; i++) {
      const c = capture(`word${i}`);
      made.push(c.id);
      await store.drafts.open(c);
    }
    const marks = (await store.reads.pageMarks(PAGE)).marks.map((m) => m.lookupId);
    assert.equal(marks.length, 500);
    assert.deepEqual([marks.includes(made[519]!), marks.includes(made[0]!)], [true, false]);
  });

  test('pageMarks returns at most 500 of the ignore rules that match a page, and the page stays ignored', async () => {
    const { factory, store } = await opened();
    await plantLocal(factory, Array.from({ length: 600 }, (_, i) => ({
      type: 'ignore' as const, value: { scope: 'page' as const, value: `https://example.com/story?utm_source=s${i}`, subdomains: false, ignored: true },
    })));
    const { ignoredBy } = await store.reads.pageMarks(PAGE);
    assert.equal(ignoredBy.length, 500);
  });

  test('the cap counts only the rules that match: the one rule for a page still ignores it when 600 rules for other pages sort before it', async () => {
    const { factory, store } = await opened();
    const rule = (value: string) => ({ type: 'ignore' as const, value: { scope: 'page' as const, value, subdomains: false, ignored: true } });
    await plantLocal(factory, [...Array.from({ length: 600 }, (_, i) => rule(`https://aaa.example.org/other-${i}`)), rule('https://example.com/story')]);
    const { ignoredBy } = await store.reads.pageMarks(PAGE);
    assert.deepEqual(ignoredBy.map((r) => r.value), ['https://example.com/story']);
  });
});

describe('history and item', () => {
  test('pages drafts newest first, and filters by mode, hidden, search and page', async () => {
    const { store } = await opened();
    const made = [capture('ran'), capture('walked'), capture('The dog ran home after a long day.'), capture('slept')];
    for (const c of made) await store.drafts.open(c);
    await store.drafts.finish(made[1]!.id, explained('đi bộ'));
    const first = await store.reads.history({ cursor: null, limit: 2, hidden: 'exclude' });
    assert.deepEqual(first.items.map((i) => i.id), [made[3]!.id, made[2]!.id]);
    const second = await store.reads.history({ cursor: first.next, limit: 2, hidden: 'exclude' });
    assert.deepEqual({ ids: second.items.map((i) => i.id), next: second.next }, { ids: [made[1]!.id, made[0]!.id], next: null });
    const passage = await store.reads.history({ cursor: null, limit: 10, hidden: 'include', mode: 'passage' });
    assert.deepEqual(passage.items.map((i) => i.mode), ['passage']);
    assert.equal((await store.reads.history({ cursor: null, limit: 10, hidden: 'only' })).items.length, 0, 'a draft is never hidden');
    assert.deepEqual((await store.reads.history({ cursor: null, limit: 10, hidden: 'exclude', search: 'ĐI BỘ' })).items.map((i) => i.id), [made[1]!.id]);
    assert.equal((await store.reads.history({ cursor: null, limit: 10, hidden: 'exclude', page: 'https://example.com/story#top' })).items.length, 4);
    assert.equal((await store.reads.history({ cursor: null, limit: 10, hidden: 'exclude', page: 'https://example.com/other' })).items.length, 0);
  });

  test('item reads a draft as a device item, a replica lookup as a server item under a session, and nothing for an unknown id', async () => {
    const { factory, store } = await opened();
    const draft = capture('ran');
    await store.drafts.open(draft);
    const item = await store.reads.item(draft.id);
    assert.deepEqual(item?.at === 'device' ? [item.at, item.draft, item.answer] : null, ['device', 'open', null]);
    assert.equal(await store.reads.item(capture('nothing').id), null);
    const kept = capture('walked');
    await seedLookup(factory, saved(kept, 20));
    await seedSession(factory, session('u1'));
    const server = await store.reads.item(kept.id);
    assert.deepEqual(server?.at === 'server' ? [server.at, server.lemma, server.hidden] : null, ['server', 'walked', false]);
  });
});

describe('pending', () => {
  test('counts the guest drafts by state, and for a session its state and the queued and parked changes', async () => {
    const { factory, store } = await opened();
    const a = capture('ran');
    await store.drafts.open(a);
    await store.drafts.open(capture('walked'));
    await store.drafts.finish(a.id, explained('chạy'));
    assert.deepEqual(await store.reads.pending(), {
      session: 'none', drafts: { open: 1, ready: 1, rejected: 0 }, changes: { queued: 0, parked: 0 }, unreturned: 0, replica: 'none', syncedAt: null,
    });
    await seedSession(factory, session('u1'));
    const hide = (id: string): Change => ({ id: newChangeId(T0), at: T0, kind: 'lookup.hidden', lookupId: id as LookupId, hidden: true });
    await store.changes.enqueue([hide('L1'), hide('L2')]);
    const [first] = await store.changes.next(session('u1').user, false, 10);
    for (let i = 0; i < 5; i++) await store.changes.strike(first!.seq, 'internal');
    assert.deepEqual(await store.reads.pending(), {
      session: 'active', drafts: { open: 1, ready: 1, rejected: 0 }, changes: { queued: 1, parked: 1 }, unreturned: 0, replica: 'partial', syncedAt: null,
    });
    await seedSession(factory, { ...session('u1'), expired: true });
    assert.equal((await store.reads.pending()).session, 'expired');
  });

  test('the end of a whole pull is kept in the store, so a restarted worker still knows when the device last synced', async () => {
    const { factory, store } = await opened();
    await seedSession(factory, session('u1'));
    const before = Date.now();
    assert.equal(await store.replica.compare(session('u1').user, 0 as Rev, { rev: 3 as Rev, digests: {} }, 'v1'), 'equal');
    const synced = await store.reads.pending();
    assert.equal(synced.replica, 'complete');
    assert.ok(synced.syncedAt !== null && synced.syncedAt >= before, `syncedAt ${synced.syncedAt}`);
    store.close();
    const restarted = await openIdbStore(factory);
    assert.deepEqual([(await restarted.reads.pending()).replica, (await restarted.reads.pending()).syncedAt], ['complete', synced.syncedAt]);
    assert.equal(await restarted.replica.compare(session('u1').user, 9 as Rev, { rev: 1 as Rev, digests: {} }, 'v1'), 'again');
    const again = await restarted.reads.pending();
    assert.deepEqual([again.replica, again.syncedAt], ['partial', synced.syncedAt], 'a new pull generation is not whole yet, and the last sync time stays');
    restarted.close();
  });
});

describe('onChange', () => {
  test('fires after the commit with the page of the draft, all for a dictionary entry, and not for a write that changed nothing', async () => {
    const { factory, store } = await opened();
    const seen: Array<{ notice: ChangeNotice; drafts: number }> = [];
    const pending: Array<Promise<void>> = [];
    store.onChange((notice) => { pending.push(draftsOn(factory).then((drafts) => { seen.push({ notice, drafts: drafts.length }); })); });
    const c = capture('ran');
    await store.drafts.open(c);
    await store.drafts.finish(capture('ghost').id, explained('ma'));
    await store.local.put(c.id, [{ type: 'dictionary', value: entry('ran', 100, 'chạy') }]);
    await new Promise((resolve) => setImmediate(resolve));
    await Promise.all(pending);
    assert.deepEqual(seen, [{ notice: { pages: [pageKeyOf(c.page)] }, drafts: 1 }, { notice: { pages: 'all' }, drafts: 1 }]);
  });
});
