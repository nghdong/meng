import 'fake-indexeddb/auto';
import { parseArgs } from 'node:util';
import type { Meng } from '@meng/client';
import type { DevicePrefs } from '@meng/client/extension';
import { createMeng } from '@meng/client/extension';
import type { Capture, ContractId, DraftResult, Entity, GrantId, PageRef, Rev, Timestamp, UserId } from '@meng/domain';
import { parseAnswer } from '@meng/prompt';
import { newChangeId, newLookupId } from '@meng/domain';
import { dumpIdbStore, openIdbStore, seedReplica } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import { GUEST_PREFS, NO_AUTH, QUOTA_PREFS, collect, fakeDictionary, guestSecrets, inProcessAdapter, inProcessServer, newFactory, prefsDriver } from './steps.ts';

/** Usage: `bun tests/device/perf.ts [flag]`. Times the real `createMeng` and `openIdbStore` on fake-indexeddb, with no step gating,
 *  and exits 1 when a number is over `BUDGET`. With no flag: `createMeng`, guest BYOK lookups (flow D), and `pageMarks` on a page of 500 drafts.
 *  `--quota`: guest quota lookups (flow C) through an in-process server.
 *  `--sign-in`: the `session.signIn` transaction on a store holding 1,000 guest drafts.
 *  `--push`: `Meng.sync` pushing 50 ready drafts to an in-process server.
 *  `--quota-signed-in`: signed-in quota lookups (flow A), then five devices that each pull 10,000 lookups for the first time.
 *  `--sync`: `Meng.sync` rounds with nothing to send that end `equal`, then rounds that send 200 queued changes.
 *  `--sign-out`: the `session.endSignOut` transaction on a replica of 10,000 lookups.
 *  `--discard-expire`: the `drafts.discard` and `session.expire` transactions. */
const { values: args } = parseArgs({ options: { quota: { type: 'boolean', default: false }, 'sign-in': { type: 'boolean', default: false }, push: { type: 'boolean', default: false }, 'quota-signed-in': { type: 'boolean', default: false }, sync: { type: 'boolean', default: false }, 'sign-out': { type: 'boolean', default: false }, 'discard-expire': { type: 'boolean', default: false } } });

const BUDGET = { createMs: 5, lookupP99: 100, pageMarksP99: 50, quotaLookupP99: 200, signInP99: 500, pushP99: 500, firstPullMs: 10_000, idleSyncP99: 100, changesP99: 500, signOutP99: 2000, discardP99: 20, expireP99: 20 };
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/long-story', title: 'Long story' };
const WARM: PageRef = { kind: 'web', url: 'https://example.com/warm-up', title: 'Warm up' };
const T0 = Date.UTC(2026, 10, 22, 10, 0, 0) as Timestamp;
let made = 0;
function capture(text: string, page: PageRef): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page,
    anchor: { exact: text, prefix: 'The dog ', suffix: ' home.' }, capturedAt: T0,
  };
}
function explainedResult(): DraftResult {
  const raw = 'Nghĩa: chạy\nTừ gốc: run\nGiải thích: chạy.';
  return {
    kind: 'explained', raw, contract: 'word@1' as ContractId, answer: parseAnswer(raw, 'word@1' as ContractId),
    receipt: { payer: 'byok', provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: 10 },
  };
}
const quantile = (sorted: number[], q: number): number => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] ?? Number.NaN;
const ms = (value: number): string => `${value.toFixed(3)} ms`;
function timed(samples: number[]): { p50: number; p99: number; max: number } {
  const sorted = [...samples].sort((a, b) => a - b);
  return { p50: quantile(sorted, 0.5), p99: quantile(sorted, 0.99), max: sorted.at(-1) ?? Number.NaN };
}

const factory = newFactory();
const make = (): Meng => createMeng({
  store: () => openIdbStore(factory), auth: NO_AUTH, prefs: prefsDriver(() => GUEST_PREFS, 'sk-ant-perf-device-key'),
  dictionary: fakeDictionary(() => T0), providers: { anthropic: inProcessAdapter() },
});
async function lookUp(meng: Meng, c: Capture): Promise<number> {
  const started = performance.now();
  const events = await collect(meng.lookup(c));
  const took = performance.now() - started;
  const last = events.at(-1);
  if (last?.type !== 'settled' || last.item.id !== c.id || last.recalled !== null || last.item.receipt?.payer !== 'byok') {
    throw new Error(`lookup ${c.text} did not end with an answer of its own from the provider: ${JSON.stringify(last)}`);
  }
  return took;
}

const verdict = (ok: boolean): string => (ok ? 'PASS' : 'FAIL');

if (args.quota) {
  const PLENTY = '1000000000';
  const server = inProcessServer({ limits: false, env: { MENG_GUEST_UNITS_LIFETIME: PLENTY, MENG_GUEST_POOL_UNITS_PER_DAY: PLENTY, MENG_PROJECT_UNITS_PER_MONTH: PLENTY } });
  const meng = createMeng({
    store: () => openIdbStore(newFactory()), auth: guestSecrets(), prefs: prefsDriver(() => ({ ...QUOTA_PREFS, backendUrl: server.origin }), null),
    dictionary: fakeDictionary(() => T0), providers: { anthropic: inProcessAdapter() }, fetch: server.fetch, now: () => T0,
  });
  const quotaLookUp = async (c: Capture): Promise<number> => {
    const started = performance.now();
    const events = await collect(meng.lookup(c));
    const took = performance.now() - started;
    const last = events.at(-1);
    if (last?.type !== 'settled' || last.item.id !== c.id || last.error !== null || last.item.receipt?.payer !== 'anonymous_pool') {
      throw new Error(`quota lookup ${c.text} did not end with an answer of its own on the guest pool: ${JSON.stringify(last)}`);
    }
    return took;
  };
  for (let n = 0; n < 30; n++) await quotaLookUp(capture(`warm${n}`, WARM));
  const samples: number[] = [];
  for (let n = 0; n < 300; n++) samples.push(await quotaLookUp(capture(`word${n}`, PAGE)));
  const lookup = timed(samples);
  const asked = server.reached.filter((line) => line === 'POST /v1/lookups').length;
  const ok = lookup.p99 <= BUDGET.quotaLookupP99 && asked === 330;
  console.log(`${verdict(ok)}  lookup: 300 guest quota lookups after 30 warm-up, ${asked} lookup requests, p50 ${ms(lookup.p50)}, p99 ${ms(lookup.p99)}, max ${ms(lookup.max)} (budget: p99 under ${BUDGET.quotaLookupP99} ms)`);
  server.close();
  process.exit(ok ? 0 : 1);
}

if (args['sign-in']) {
  const samples: number[] = [];
  for (let run = 0; run < 50; run++) {
    const factory = newFactory();
    const store = await openIdbStore(factory);
    for (let n = 0; n < 1000; n++) {
      const c = capture(`word${n}`, PAGE);
      await store.drafts.open(c);
      await store.drafts.finish(c.id, { kind: 'none', aiError: null });
    }
    const user = `perf-user-${run}` as UserId;
    const started = performance.now();
    const signed = await store.session.signIn(user, 'http://127.0.0.1:9', `perf-grant-${run}` as GrantId);
    samples.push(performance.now() - started);
    const owned = ((await dumpIdbStore(factory)).drafts ?? []).filter(({ value }) => (value as { owner: string }).owner === user).length;
    if (!signed || owned !== 1000) throw new Error(`run ${run}: signIn ${signed}, ${owned} of 1000 drafts under the account`);
    store.close();
  }
  const signIn = timed(samples);
  const ok = signIn.p99 <= BUDGET.signInP99;
  console.log(`${verdict(ok)}  session.signIn: 50 runs, each on a fresh store with 1000 guest drafts, all relabelled, p50 ${ms(signIn.p50)}, p99 ${ms(signIn.p99)}, max ${ms(signIn.max)} (budget: p99 under ${BUDGET.signInP99} ms)`);
  process.exit(ok ? 0 : 1);
}

if (args['sign-out']) {
  const ROWS = 10_000;
  const replica: Entity[] = Array.from({ length: ROWS }, (_, n) => {
    const { id, text, context, page, anchor, capturedAt } = capture(`word${n}`, PAGE);
    return {
      type: 'lookup', value: {
        id, mode: 'passage', capturedAt, committedAt: T0, text, context, page, anchor, answer: null, aiError: null, receipt: null, reusedFrom: null,
        rev: (n + 1) as Rev, hidden: false, lemma: null,
      },
    };
  });
  const samples: number[] = [];
  for (let run = 0; run < 20; run++) {
    const factory = newFactory();
    const store = await openIdbStore(factory);
    const user = `perf-user-${run}` as UserId;
    if (!(await store.session.signIn(user, 'http://127.0.0.1:9', `perf-grant-${run}` as GrantId))) throw new Error(`run ${run}: signIn refused`);
    await seedReplica(replica, factory);
    if ((await store.session.beginSignOut())?.user !== user) throw new Error(`run ${run}: beginSignOut`);
    const started = performance.now();
    const ended = await store.session.endSignOut(user, 'discard');
    samples.push(performance.now() - started);
    const left = (await dumpIdbStore(factory)).lookups?.length ?? 0;
    if (!ended.done || left !== 0 || (await store.session.current()) !== null) throw new Error(`run ${run}: endSignOut ${JSON.stringify(ended)}, ${left} replica rows left`);
    store.close();
  }
  const signOut = timed(samples);
  const ok = signOut.p99 <= BUDGET.signOutP99;
  console.log(`${verdict(ok)}  session.endSignOut: 20 runs, each on a fresh store whose replica holds ${ROWS} lookups, all removed, p50 ${ms(signOut.p50)}, p99 ${ms(signOut.p99)}, max ${ms(signOut.max)} (budget: p99 under ${BUDGET.signOutP99} ms)`);
  process.exit(ok ? 0 : 1);
}

if (args['discard-expire']) {
  const factory = newFactory();
  const store = await openIdbStore(factory);
  const user = 'perf-user' as UserId;
  const origin = 'http://127.0.0.1:9';
  if (!(await store.session.signIn(user, origin, 'perf-grant-0' as GrantId))) throw new Error('signIn refused');
  const drafts = Array.from({ length: 550 }, (_, n) => capture(`word${n}`, PAGE));
  for (const draft of drafts) await store.drafts.open(draft);
  const discards: number[] = [];
  for (const [n, { id }] of drafts.entries()) {
    const at = (T0 + n) as Timestamp;
    const started = performance.now();
    await store.drafts.discard(id, { id: newChangeId(at), at, kind: 'lookup.erase', lookupId: id });
    if (n >= 50) discards.push(performance.now() - started);
  }
  const queued = (await dumpIdbStore(factory)).changes?.length ?? 0;
  if (queued !== drafts.length) throw new Error(`${queued} erases queued after ${drafts.length} discards`);
  const expires: number[] = [];
  for (let run = 1; run <= 500; run++) {
    const started = performance.now();
    await store.session.expire(user, `perf-grant-${run - 1}` as GrantId);
    expires.push(performance.now() - started);
    if ((await store.session.current())?.expired !== true) throw new Error(`run ${run}: expire did not mark the session`);
    if (!(await store.session.signIn(user, origin, `perf-grant-${run}` as GrantId))) throw new Error(`run ${run}: the same account could not sign in again`);
  }
  store.close();
  const discard = timed(discards);
  const expire = timed(expires);
  const ok = discard.p99 <= BUDGET.discardP99 && expire.p99 <= BUDGET.expireP99;
  console.log(`${verdict(discard.p99 <= BUDGET.discardP99)}  drafts.discard: 500 discards after 50 warm-up, each deleting a draft and queueing its erase, p50 ${ms(discard.p50)}, p99 ${ms(discard.p99)}, max ${ms(discard.max)} (budget: p99 under ${BUDGET.discardP99} ms)`);
  console.log(`${verdict(expire.p99 <= BUDGET.expireP99)}  session.expire: 500 calls, each on a session the same account signed into again, p50 ${ms(expire.p50)}, p99 ${ms(expire.p99)}, max ${ms(expire.max)} (budget: p99 under ${BUDGET.expireP99} ms)`);
  process.exit(ok ? 0 : 1);
}

if (args.sync) {
  const server = inProcessServer({ limits: false });
  const factory = newFactory();
  const meng = createMeng({
    store: () => openIdbStore(factory), auth: fakeAuthDriver({ fetch: server.fetch }), prefs: prefsDriver(() => ({ ...GUEST_PREFS, backendUrl: server.origin }), 'sk-ant-perf-device-key'),
    dictionary: null, providers: { anthropic: inProcessAdapter() }, fetch: server.fetch, now: () => T0,
  });
  if ((await meng.account.signIn()).status !== 'signed_in') throw new Error('the perf device did not sign in');
  const store = await openIdbStore(factory);
  const c = capture('synced', PAGE);
  await store.drafts.open(c);
  await store.drafts.finish(c.id, explainedResult());
  if ((await meng.sync()).pushed !== 1) throw new Error('the perf lookup did not reach the server');
  const idle: number[] = [];
  for (let run = 0; run < 210; run++) {
    const started = performance.now();
    const result = await meng.sync();
    const took = performance.now() - started;
    if (result.pushed !== 0 || !result.reachable) throw new Error(`idle sync ${run} was not idle: ${JSON.stringify(result)}`);
    if (run >= 10) idle.push(took);
  }
  const sends: number[] = [];
  for (let run = 0; run < 60; run++) {
    await store.changes.enqueue(Array.from({ length: 200 }, (_, n) => ({ id: newChangeId(T0), at: T0, kind: 'lookup.hidden' as const, lookupId: c.id, hidden: n % 2 === 0 })));
    const started = performance.now();
    const { pushed } = await meng.sync();
    const took = performance.now() - started;
    if (pushed !== 200) throw new Error(`send ${run} applied ${pushed} of 200 changes`);
    if (run >= 10) sends.push(took);
  }
  const left = ((await dumpIdbStore(factory)).changes ?? []).length;
  const a = timed(idle);
  const b = timed(sends);
  const ok = a.p99 <= BUDGET.idleSyncP99 && b.p99 <= BUDGET.changesP99 && left === 0;
  console.log(`${verdict(a.p99 <= BUDGET.idleSyncP99)}  idle sync: 200 syncs that end equal after 10 warm-up, p50 ${ms(a.p50)}, p99 ${ms(a.p99)}, max ${ms(a.max)} (budget: p99 under ${BUDGET.idleSyncP99} ms)`);
  console.log(`${verdict(b.p99 <= BUDGET.changesP99 && left === 0)}  send: 50 syncs of 200 queued changes after 10 warm-up, ${left} changes left, p50 ${ms(b.p50)}, p99 ${ms(b.p99)}, max ${ms(b.max)} (budget: p99 under ${BUDGET.changesP99} ms)`);
  store.close();
  server.close();
  process.exit(ok ? 0 : 1);
}

if (args.push) {
  const server = inProcessServer({ limits: false });
  const factory = newFactory();
  const auth = fakeAuthDriver({ fetch: server.fetch });
  const meng = createMeng({
    store: () => openIdbStore(factory), auth, prefs: prefsDriver(() => ({ ...GUEST_PREFS, backendUrl: server.origin }), 'sk-ant-perf-device-key'),
    dictionary: fakeDictionary(() => T0), providers: { anthropic: inProcessAdapter() }, fetch: server.fetch, now: () => T0,
  });
  if ((await meng.account.signIn()).status !== 'signed_in') throw new Error('the perf device did not sign in');
  const store = await openIdbStore(factory);
  const result = explainedResult();
  const samples: number[] = [];
  for (let run = 0; run < 110; run++) {
    for (let n = 0; n < 50; n++) {
      const c = capture(`push${run}-${n}`, PAGE);
      await store.drafts.open(c);
      await store.drafts.finish(c.id, result);
    }
    const started = performance.now();
    const { pushed } = await meng.sync();
    const took = performance.now() - started;
    if (pushed !== 50) throw new Error(`push ${run} sent ${pushed} of 50 drafts`);
    if (run >= 10) samples.push(took);
  }
  const left = ((await dumpIdbStore(factory)).drafts ?? []).length;
  const push = timed(samples);
  const ok = push.p99 <= BUDGET.pushP99 && left === 0;
  console.log(`${verdict(ok)}  push: 100 pushes of 50 ready drafts after 10 warm-up, ${left} drafts left, p50 ${ms(push.p50)}, p99 ${ms(push.p99)}, max ${ms(push.max)} (budget: p99 under ${BUDGET.pushP99} ms)`);
  store.close();
  server.close();
  process.exit(ok ? 0 : 1);
}

if (args['quota-signed-in']) {
  const PLENTY = '1000000000';
  const server = inProcessServer({ limits: false, env: { MENG_PERSONAL_UNITS_PER_DAY: PLENTY, MENG_PROJECT_UNITS_PER_MONTH: PLENTY } });
  const signedIn = async (factory: IDBFactory, prefs: () => DevicePrefs, as: string): Promise<Meng> => {
    const meng = createMeng({
      store: () => openIdbStore(factory), auth: fakeAuthDriver({ fetch: server.fetch, as }), prefs: prefsDriver(prefs, 'sk-ant-perf-device-key'),
      dictionary: fakeDictionary(() => T0), providers: { anthropic: inProcessAdapter() }, fetch: server.fetch, now: () => T0,
    });
    if ((await meng.account.signIn()).status !== 'signed_in') throw new Error('the perf device did not sign in');
    return meng;
  };
  const meng = await signedIn(newFactory(), () => ({ ...QUOTA_PREFS, backendUrl: server.origin }), 'perf-quota');
  const quotaLookUp = async (c: Capture): Promise<number> => {
    const started = performance.now();
    const events = await collect(meng.lookup(c));
    const took = performance.now() - started;
    const last = events.at(-1);
    if (last?.type !== 'settled' || last.item.id !== c.id || last.item.at !== 'server' || last.error !== null || last.item.receipt?.payer !== 'personal_quota') {
      throw new Error(`signed-in quota lookup ${c.text} did not settle on its own saved answer: ${JSON.stringify(last)}`);
    }
    return took;
  };
  for (let n = 0; n < 30; n++) await quotaLookUp(capture(`warm${n}`, WARM));
  const samples: number[] = [];
  for (let n = 0; n < 300; n++) samples.push(await quotaLookUp(capture(`word${n}`, PAGE)));
  const lookup = timed(samples);
  const lookupOk = lookup.p99 <= BUDGET.quotaLookupP99;
  console.log(`${verdict(lookupOk)}  lookup: 300 signed-in quota lookups after 30 warm-up, p50 ${ms(lookup.p50)}, p99 ${ms(lookup.p99)}, max ${ms(lookup.max)} (budget: p99 under ${BUDGET.quotaLookupP99} ms)`);

  const readers: Array<{ meng: Meng; factory: IDBFactory }> = [];
  for (let n = 0; n < 5; n++) {
    const factory = newFactory();
    readers.push({ meng: await signedIn(factory, () => ({ ...QUOTA_PREFS, backendUrl: server.origin }), 'perf-pull'), factory });
  }
  const writerFactory = newFactory();
  const writer = await signedIn(writerFactory, () => ({ ...GUEST_PREFS, backendUrl: server.origin }), 'perf-pull');
  const store = await openIdbStore(writerFactory);
  for (let n = 0; n < 10_000; n++) {
    const c = capture(`pull${n}`, PAGE);
    await store.drafts.open(c);
    await store.drafts.finish(c.id, { kind: 'none', aiError: null });
  }
  for (let pushed = -1; pushed !== 0;) ({ pushed } = await writer.sync());
  store.close();
  const pulls: number[] = [];
  for (const reader of readers) {
    const started = performance.now();
    const { pulled } = await reader.meng.sync();
    pulls.push(performance.now() - started);
    const rows = ((await dumpIdbStore(reader.factory)).lookups ?? []).length;
    if (rows !== 10_000 || pulled < 10_000) throw new Error(`a first pull copied ${rows} lookups from ${pulled} entities`);
  }
  const pull = timed(pulls);
  const pullOk = pull.max <= BUDGET.firstPullMs;
  console.log(`${verdict(pullOk)}  first pull: 5 devices each pull 10000 lookups and their words, p50 ${ms(pull.p50)}, max ${ms(pull.max)} (budget: each under ${BUDGET.firstPullMs} ms)`);
  server.close();
  process.exit(lookupOk && pullOk ? 0 : 1);
}

for (let n = 0; n < 20; n++) make();
const creates: number[] = [];
for (let n = 0; n < 200; n++) {
  const started = performance.now();
  make();
  creates.push(performance.now() - started);
}

const meng = make();
for (let n = 0; n < 20; n++) await lookUp(meng, capture(`warm${n}`, WARM));
const lookups: number[] = [];
for (let n = 0; n < 500; n++) lookups.push(await lookUp(meng, capture(`word${n}`, PAGE)));

let marks = 0;
for (let n = 0; n < 20; n++) marks = (await meng.pageMarks(PAGE)).marks.length;
const reads: number[] = [];
for (let n = 0; n < 200; n++) {
  const started = performance.now();
  marks = (await meng.pageMarks(PAGE)).marks.length;
  reads.push(performance.now() - started);
}

const create = timed(creates);
const lookup = timed(lookups);
const read = timed(reads);
const results = [
  [create.max <= BUDGET.createMs, `createMeng: 200 calls, p50 ${ms(create.p50)}, p99 ${ms(create.p99)}, max ${ms(create.max)} (budget: every call under ${BUDGET.createMs} ms)`],
  [lookup.p99 <= BUDGET.lookupP99, `lookup: 500 guest BYOK lookups, p50 ${ms(lookup.p50)}, p99 ${ms(lookup.p99)}, max ${ms(lookup.max)} (budget: p99 under ${BUDGET.lookupP99} ms)`],
  [read.p99 <= BUDGET.pageMarksP99 && marks === 500, `pageMarks: ${marks} marks from 500 drafts on one page, 200 calls, p50 ${ms(read.p50)}, p99 ${ms(read.p99)}, max ${ms(read.max)} (budget: p99 under ${BUDGET.pageMarksP99} ms)`],
] as const;
for (const [ok, line] of results) console.log(`${verdict(ok)}  ${line}`);
process.exit(results.every(([ok]) => ok) ? 0 : 1);
