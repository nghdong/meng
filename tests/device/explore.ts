import 'fake-indexeddb/auto';
import { rmSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { ClientLookupEvent, Meng } from '@meng/client';
import type { AuthDriver, DevicePrefs, DeviceSession, DeviceStore, QueuedChange, StoredDraft } from '@meng/client/extension';
import { createVault } from '@meng/core';
import type { Capture, ChangeBody, ClientId, Digest, Entity, LookupId, PageRef, PushDraftsResult, Rev, Timestamp, UserId } from '@meng/domain';
import { DIGEST_MODULUS, lemmaKey, moveDigest, newLookupId, toImportEntity } from '@meng/domain';
import { dumpIdbStore, openIdbStore, skewReplicaDigest } from '@meng/store-idb';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import type { Fault, FrontMode, Steps } from './steps.ts';
import {
  GUEST_PREFS, QUOTA_PREFS, collect, device, fakeDictionary, freeRun, gatedStore, inProcessAdapter, inProcessServer, inThread, newFactory, replicaFingerprint, threadNow,
} from './steps.ts';
import { runMutations } from './mutations.ts';

/** A crash drops the `Meng`, closes its connection and reopens the store on the same factory.
 *  fake-indexeddb still commits a transaction in flight when its connection closes, so this crash model holds only while each write method
 *  returns after its commit. packages/store-idb/test/commit.test.ts checks that.
 *  Usage: `bun tests/device/explore.ts [flags]`.
 *    --quick             skip the `heavy` scenarios
 *    --only=<text>       run only the scenarios whose name contains the text; repeatable
 *    --mutations         plant each mutation of tests/device/mutations.ts in a copy at HEAD and run the explorer on it, instead of the scenarios
 *    --mutation=<name>   with --mutations, only that mutation; repeatable
 *    --deadline=<s>      with --mutations, the most seconds each mutation may take (default 600) */
const { values: args } = parseArgs({
  options: {
    quick: { type: 'boolean', default: false }, only: { type: 'string', multiple: true },
    mutations: { type: 'boolean', default: false }, mutation: { type: 'string', multiple: true }, deadline: { type: 'string', default: '600' },
  },
});
if (args.mutations) process.exit(await runMutations(args.mutation, Number(args.deadline)));

class Violation extends Error {}
class HarnessError extends Error {}
const check = (ok: boolean, message: string): void => { if (!ok) throw new Violation(message); };

interface Plan { schedule: number[]; expect: string[][]; crashAt?: number; faults?: Map<number, number> }
interface Choice { choice: number; options: string[]; same: number; preemptions: number; step: number }
interface Waiting {
  label: string; thread: string; op: string; subject: string | undefined; faults: readonly Fault[]; args: readonly unknown[];
  run: () => Promise<unknown>; settle: (outcome: Outcome) => void;
}
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };
interface Hooks { before(step: Waiting): Promise<void>; after(step: Waiting, outcome: Outcome): Promise<void>; idle(): Promise<void> }

const byLabel = (a: Waiting, b: Waiting): number => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0);
const DICTIONARY_BRANCH = new Set(['local.dictionary', 'dictionary.lookup', 'local.put']);
const unitOf = (step: Waiting): string => (DICTIONARY_BRANCH.has(step.op) ? `${step.thread}/dictionary` : step.thread);

class Scheduler implements Steps {
  readonly waiting: Waiting[] = [];
  readonly taken: Choice[] = [];
  readonly faultable: Array<{ index: number; label: string; faults: readonly Fault[] }> = [];
  steps = 0;
  crashed = false;
  private readonly plan: Plan;
  private readonly hooks: Hooks;
  constructor(plan: Plan, hooks: Hooks) {
    this.plan = plan;
    this.hooks = hooks;
  }

  step<T>(op: string, run: () => Promise<T>, detail: { subject?: string; faults?: readonly Fault[]; args?: readonly unknown[] } = {}): Promise<T> {
    const thread = threadNow();
    return new Promise<T>((resolve, reject) => {
      this.waiting.push({
        label: `${thread}:${op}`, thread, op, subject: detail.subject, faults: detail.faults ?? [], args: detail.args ?? [], run,
        settle: (outcome) => (outcome.ok ? resolve(outcome.value as T) : reject(outcome.error)),
      });
    });
  }

  async drive(busy: () => string): Promise<void> {
    let last: string | null = null;
    let preemptions = 0;
    for (;;) {
      await quiesce(() => `${this.waiting.length}|${busy()}`);
      await this.hooks.idle();
      if (this.waiting.length === 0) return;
      const mine = this.waiting.filter((w) => unitOf(w) === last).sort(byLabel);
      const options = [...mine, ...this.waiting.filter((w) => unitOf(w) !== last).sort(byLabel)];
      let pick = 0;
      if (options.length > 1) {
        const at = this.taken.length;
        const labels = options.map((o) => o.label);
        const expected = this.plan.expect[at];
        if (expected !== undefined && expected.join(' ') !== labels.join(' ')) throw new HarnessError(`replay diverged at choice ${at}: [${labels.join(' ')}], expected [${expected.join(' ')}]`);
        pick = this.plan.schedule[at] ?? 0;
        if (pick >= options.length) throw new HarnessError(`choice ${at} has ${options.length} options, the schedule asks for ${pick}`);
        this.taken.push({ choice: pick, options: labels, same: mine.length, preemptions, step: this.steps + 1 });
        if (mine.length > 0 && pick >= mine.length) preemptions++;
      }
      const chosen = options[pick]!;
      this.waiting.splice(this.waiting.indexOf(chosen), 1);
      const index = ++this.steps;
      await this.hooks.before(chosen);
      if (chosen.faults.length > 0) this.faultable.push({ index, label: chosen.label, faults: chosen.faults });
      const fault = this.plan.faults?.get(index);
      const outcome: Outcome = fault !== undefined ? { ok: false, error: chosen.faults[fault]!.error() } : await attempt(chosen);
      await this.hooks.after(chosen, outcome);
      if (index === this.plan.crashAt) {
        this.crashed = true;
        return;
      }
      chosen.settle(outcome);
      last = unitOf(chosen);
    }
  }
}

async function attempt(step: Waiting): Promise<Outcome> {
  let timer: NodeJS.Timeout | undefined;
  const stuck = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new HarnessError(`step ${step.label} did not finish in 5 s`)), 5000); });
  try {
    return { ok: true, value: await Promise.race([step.run(), stuck]) };
  } catch (error) {
    if (error instanceof HarnessError) throw error;
    return { ok: false, error };
  } finally {
    clearTimeout(timer);
  }
}

/** Sign-in hashes the PKCE code with `crypto.subtle.digest` outside any step, on the threadpool, so `quiesce` waits for it. */
let hashing = 0;
const subtle = globalThis.crypto.subtle;
const digest = subtle.digest.bind(subtle);
subtle.digest = (async (...args: Parameters<SubtleCrypto['digest']>) => {
  hashing++;
  try {
    return await digest(...args);
  } finally {
    hashing--;
  }
}) as SubtleCrypto['digest'];

async function quiesce(signature: () => string): Promise<void> {
  let last = signature();
  for (let stable = 0; stable < 3;) {
    await new Promise((resolve) => setImmediate(resolve));
    const now = signature();
    if (now === last && hashing === 0) stable++;
    else {
      last = now;
      stable = 0;
    }
  }
}

const T0 = Date.UTC(2026, 10, 22, 10, 0, 0) as Timestamp;
const LATER = (T0 + 16 * 60_000) as Timestamp;
const KEY = 'sk-ant-explore-not-a-real-key';
const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
type Row = StoredDraft & { keys: unknown };
type Dump = Awaited<ReturnType<typeof dumpIdbStore>>;
type LookupEntity = Extract<Entity, { type: 'lookup' | 'lookup.erased' }>;
interface LookupRun { thread: string; capture: Capture; events: ClientLookupEvent[]; checked: number }
type Auth = ReturnType<typeof fakeAuthDriver>;

const draftsIn = (dump: Dump): Map<string, Row> => new Map((dump.drafts ?? []).map(({ key, value }) => [String(key), value as Row]));
const sessionIn = (dump: Dump): DeviceSession | null => (dump.session?.[0]?.value as DeviceSession | undefined) ?? null;
const ownerOf = (session: DeviceSession | null): string => (session !== null && !session.leaving ? session.user : 'guest');
const queueIn = (dump: Dump): QueuedChange[] => (dump.changes ?? []).map(({ value }) => value as QueuedChange);
interface ReplicaRowFlags { entity: Entity; gen: number; parked?: boolean; requeued?: boolean }
const REPLICA_STORES = ['lookups', 'words', 'dictionary', 'ignore'];
function replicaMeta(dump: Dump): { gen: number; diverged: string | null } | null {
  const held = (dump.meta ?? []).find(({ key }) => key === 'replica')?.value as { gen: number; diverged?: string | null } | undefined;
  return held === undefined ? null : { gen: held.gen, diverged: held.diverged ?? null };
}
const parkedIn = (dump: Dump): LookupId[] => (dump.lookups ?? []).flatMap(({ key, value }) => ((value as ReplicaRowFlags).parked === true ? [String(key) as LookupId] : []));
function owedIn(dump: Dump): number {
  const gen = replicaMeta(dump)?.gen ?? 0;
  let owed = 0;
  for (const name of REPLICA_STORES) {
    for (const { value } of dump[name] ?? []) {
      const row = value as ReplicaRowFlags;
      if (row.gen !== gen && row.parked !== true && !(row.entity.type === 'lookup.erased' && row.requeued === true)) owed++;
    }
  }
  return owed;
}
const replicaIn = (dump: Dump): Map<string, LookupEntity> => new Map((dump.lookups ?? []).map(({ key, value }) => [String(key), (value as { entity: LookupEntity }).entity]));

class World {
  meng!: Meng;
  readonly lookups: LookupRun[] = [];
  readonly opened = new Map<LookupId, string>();
  readonly current = new Map<string, LookupId>();
  readonly discarded = new Set<LookupId>();
  readonly requested = new Set<LookupId>();
  readonly discardedRunning = new Set<LookupId>();
  readonly leftOpen = new Set<LookupId>();
  readonly broken = new Set<LookupId>();
  readonly replaced = new Set<LookupId>();
  readonly reading = new Map<string, string | undefined>();
  readonly syncs = new Map<string, boolean>();
  readonly syncStepped = new Set<string>();
  readonly signIns: string[] = [];
  readonly signOuts: string[] = [];
  signOutBegan = false;
  readonly madeAfterSignOutBegan = new Set<LookupId>();
  readonly ending = new Map<string, Map<string, Row>>();
  readonly users: UserId[] = [];
  readonly base: string;
  pushes = 0;
  fetches = 0;
  events = 0;
  readonly factory: IDBFactory;
  readonly online: boolean;
  prefs: DevicePrefs;
  now: Timestamp = T0;
  readonly auth: Auth;
  seen: Capture | null = null;
  readonly prepared: LookupId[] = [];
  enqueued = 0;
  offline = false;
  readonly poison = new Set<string>();
  readonly poisonImport = new Set<string>();
  skew = false;
  stale: Entity | null = null;
  skewGen: number | null = null;
  readonly verdicts: string[] = [];
  connect!: () => Promise<DeviceStore>;
  exported: LookupId[] | null = null;
  constructor(factory: IDBFactory, online: boolean, prefs: DevicePrefs, auth: Auth) {
    this.factory = factory;
    this.online = online;
    this.prefs = prefs;
    this.auth = auth;
    this.base = auth.as;
  }

  async lookup(capture: Capture, options?: { force?: boolean }): Promise<ClientLookupEvent[]> {
    const run: LookupRun = { thread: threadNow(), capture, events: [], checked: 0 };
    this.lookups.push(run);
    for await (const event of this.meng.lookup(capture, options)) {
      run.events.push(event);
      this.events++;
    }
    return run.events;
  }
  async sync(): Promise<void> {
    const thread = threadNow();
    this.syncs.set(thread, false);
    await this.meng.sync();
    this.syncs.set(thread, true);
  }
  async change(bodies: ChangeBody[]): Promise<void> {
    await this.meng.change(bodies);
    this.events++;
  }
  async signIn(): Promise<void> {
    try {
      this.signIns.push((await this.meng.account.signIn()).status);
    } catch (error) {
      this.signIns.push(`threw: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.events++;
  }
  async signOut(leftover?: 'keep' | 'discard'): Promise<void> {
    this.signOuts.push((await this.meng.account.signOut(leftover === undefined ? {} : { leftover })).status);
    this.events++;
  }
  async signedIn(): Promise<void> {
    const user = sessionIn(await this.dump())?.user;
    if (user !== undefined && !this.users.includes(user)) this.users.push(user);
  }
  async discard(id: LookupId): Promise<void> {
    this.requested.add(id);
    if (this.lookups.some((run) => run.capture.id === id && !run.events.some((event) => event.type === 'settled'))) this.discardedRunning.add(id);
    await this.meng.discard(id);
  }
  markOpened(id: LookupId, thread: string): void {
    this.opened.set(id, thread);
    this.current.set(thread, id);
  }
  dump(): Promise<Dump> {
    return dumpIdbStore(this.factory);
  }
  async drafts(): Promise<Map<string, Row>> {
    return draftsIn(await this.dump());
  }
}

const WRITES = new Set([
  'drafts.open', 'drafts.sweep', 'drafts.finish', 'drafts.discard', 'drafts.settle', 'drafts.strike', 'local.put', 'usage.push',
  'replica.adopt', 'replica.compare', 'replica.unconfirmed', 'replica.confirm', 'replica.strike', 'replica.retry', 'session.signIn', 'session.expire', 'session.recover', 'session.beginSignOut', 'session.endSignOut', 'changes.enqueue', 'changes.settle', 'changes.strike', 'changes.unpark', 'changes.drop', 'local.strike',
]);
const UNKNOWN = new Set(['offline', 'in_progress']);

function hooksOf(world: World): Hooks {
  return {
    async before(step) {
      if (step.op === 'replica.compare' && world.skew) world.skewGen = await skewReplicaDigest(SKEW, null, world.factory);
      if (step.op === 'session.endSignOut') world.ending.set(step.thread, await world.drafts());
      if (world.syncs.get(step.thread) === false) {
        for (const [other, done] of world.syncs) check(other === step.thread || done || !world.syncStepped.has(other), `E10: ${step.label} ran while the sync of ${other} was still running`);
        world.syncStepped.add(step.thread);
      }
      if (step.op === 'fetch') {
        world.fetches++;
        world.reading.set(step.thread, step.subject);
        if (!world.online) throw new Violation(`E3: the guest flow sent a request to ${step.subject ?? '?'}`);
      }
      const send = step.op === 'ai.send' || (step.op === 'fetch' && step.subject === '/v1/lookups');
      if (!send && step.op !== 'usage.push') return;
      const id = world.current.get(step.thread);
      if (id !== undefined && world.discarded.has(id)) return;
      const dump = await world.dump();
      if (!send && ownerOf(sessionIn(dump)) !== 'guest') return;
      const row = id === undefined ? undefined : draftsIn(dump).get(id);
      if (send) check(row?.status === 'open', `E1: ${step.label} ran while the draft of its lookup was ${row?.status ?? 'not on disk'}`);
      else check(row?.status === 'ready', `E2: ${step.label} ran while the draft was ${row?.status ?? 'not on disk'}`);
    },
    async after(step, outcome) {
      if (step.op === 'replica.compare' && outcome.ok) world.verdicts.push(String(outcome.value));
      if (step.op === 'replica.compare' && world.skewGen !== null) {
        await skewReplicaDigest(-SKEW, world.skewGen, world.factory);
        world.skewGen = null;
      }
      if (!outcome.ok && (step.op === 'fetch' || step.op === 'fetch.read') && world.reading.get(step.thread) === '/v1/lookups') {
        const id = world.current.get(step.thread);
        if (id !== undefined) world.broken.add(id);
      }
      if (!outcome.ok || !WRITES.has(step.op)) return;
      if (step.op === 'drafts.open' && step.subject !== undefined) {
        world.markOpened(step.subject as LookupId, step.thread);
        if (world.signOutBegan) world.madeAfterSignOutBegan.add(step.subject as LookupId);
      }
      if (step.op === 'session.beginSignOut' && outcome.value !== null) world.signOutBegan = true;
      if (step.op === 'changes.enqueue') {
        const { owner, drafted } = outcome.value as { owner: string; drafted: string[] };
        if (owner !== 'guest') world.enqueued += (step.args[0] as ChangeBody[]).length - drafted.length;
      }
      if (step.op === 'drafts.discard' && step.subject !== undefined && world.opened.has(step.subject as LookupId)) world.discarded.add(step.subject as LookupId);
      if (step.op === 'drafts.settle') {
        for (const verdict of (step.args[1] as PushDraftsResult).verdicts) if (verdict.status === 'replayed') world.replaced.add(verdict.id);
      }
      const dump = await world.dump();
      if (step.op === 'session.endSignOut') {
        const before = world.ending.get(step.thread) ?? new Map<string, Row>();
        const after = draftsIn(dump);
        for (const [id, row] of before) if (row.owner === step.args[0] && !after.has(id)) world.discarded.add(id as LookupId);
      }
      if (step.op === 'session.signIn' && outcome.value === true) {
        world.pushes = 0;
        await world.signedIn();
      }
      if ((step.op === 'session.endSignOut' && !(outcome.value as { done: boolean }).done) || step.op === 'session.recover') world.pushes = (dump.usage ?? []).length;
      if (step.op === 'usage.push' && ownerOf(sessionIn(dump)) === 'guest') world.pushes++;
      checkStored(world, dump);
    },
    async idle() {
      const dump = await world.dump();
      const drafts = draftsIn(dump);
      for (const run of world.lookups) {
        for (; run.checked < run.events.length; run.checked++) {
          const event = run.events[run.checked]!;
          if (event.type !== 'settled') continue;
          check(!world.discardedRunning.has(run.capture.id) || event.error?.code === 'not_found', `E8: ${run.thread} settled with ${event.error?.code ?? 'no error'} though Meng.discard was called for it while it ran`);
          const row = drafts.get(event.item.id);
          if (world.discarded.has(event.item.id) || event.error?.code === 'not_found') {
            check(row === undefined, `E4: the discarded draft ${event.item.id} is on disk when its lookup settled`);
            continue;
          }
          check(!world.broken.has(event.item.id) || (event.item.at === 'device' && event.item.draft === 'open' && event.error?.code === 'offline'),
            `E9: ${run.thread} settled ${event.item.at === 'device' ? event.item.draft : 'synced'} with ${event.error?.code ?? 'no error'} though its lookup request broke before the answer came`);
          if (event.item.at === 'server') {
            const held = replicaIn(dump).get(event.item.id);
            check(!drafts.has(run.capture.id), `E2: ${run.thread} settled from the replica while its draft is still ${drafts.get(run.capture.id)?.status ?? '?'} on disk`);
            check(held?.type === 'lookup', `E2: ${run.thread} settled on ${event.item.id} from the replica, which holds ${held?.type ?? 'nothing'} there`);
            check(held?.type === 'lookup' && JSON.stringify(held.value.answer) === JSON.stringify(event.item.answer), `E2: ${run.thread} settled with an answer the replica does not hold`);
            if (event.item.id !== run.capture.id) world.replaced.add(run.capture.id);
            continue;
          }
          if (event.item.at === 'device' && event.item.draft === 'open') {
            check(world.online && UNKNOWN.has(event.error?.code ?? ''), `E2: ${run.thread} settled on an open draft with ${event.error?.code ?? 'no error'}`);
            check(row?.status === 'open', `E2: ${run.thread} settled on an open draft that is ${row?.status ?? 'not on disk'}`);
            world.leftOpen.add(event.item.id);
            continue;
          }
          check(row?.status === 'ready', `E2: ${run.thread} saw settled while its draft was ${row?.status ?? 'not on disk'}`);
          check(JSON.stringify(row?.draft.result.kind === 'none' ? null : row?.draft.result.answer) === JSON.stringify(event.item.answer), `E2: ${run.thread} settled with an answer the disk does not hold`);
        }
      }
    },
  };
}

function checkStored(world: World, dump: Dump): void {
  const drafts = draftsIn(dump);
  const session = sessionIn(dump);
  for (const id of world.discarded) check(!drafts.has(id), `E4: the discarded draft ${id} is back on disk`);
  for (const row of drafts.values()) {
    if (session === null) check(row.owner === 'guest', `E5: draft ${row.draft.capture.id} is labelled ${row.owner} on a device with no session`);
    else if (!session.leaving) check(row.owner === session.user, `E5: draft ${row.draft.capture.id} is labelled ${row.owner} while ${session.user} is signed in`);
    else check(row.owner === 'guest' || row.owner === session.user, `E5: draft ${row.draft.capture.id} is labelled ${row.owner} while ${session.user} signs out`);
    const { result, capture } = row.draft;
    if (result.kind === 'explained') check(JSON.stringify(result.answer).includes(capture.text), `E5: the draft for "${capture.text}" holds another lookup's answer`);
  }
  const usage = (dump.usage ?? []).length;
  check(usage === world.pushes, `E6: ${usage} usage rows after ${world.pushes} committed reports`);
  checkFingerprint(dump, 'E11');
  checkQueue(dump, 'E12');
  if (session === null) {
    const held = REPLICA_STORES.reduce((sum, name) => sum + (dump[name] ?? []).length, 0);
    check(held === 0 && queueIn(dump).length === 0, `E13: a device with no session holds ${held} replica rows and ${queueIn(dump).length} queued changes`);
  }
}
function checkQueue(dump: Dump, tag: string): void {
  const erased = new Set<LookupId>();
  for (const { value } of dump.changes ?? []) {
    const { change } = value as QueuedChange;
    if (change.kind !== 'lookup.erase') continue;
    check(!erased.has(change.lookupId), `${tag}: the change queue holds two lookup.erase rows for ${change.lookupId}`);
    erased.add(change.lookupId);
  }
}
function checkFingerprint(dump: Dump, tag: string): void {
  const { stored, recomputed, rows } = replicaFingerprint(dump);
  if (stored === null) {
    check(rows === 0, `${tag}: ${rows} replica rows and no fingerprint in meta`);
    return;
  }
  check(JSON.stringify(stored.digests) === JSON.stringify(recomputed.digests), `${tag}: the stored fingerprint ${JSON.stringify(stored.digests)} is not the one recomputed from ${rows} rows, ${JSON.stringify(recomputed.digests)}`);
  check(stored.highest >= recomputed.highest, `${tag}: the stored highest rev ${stored.highest} is below the highest row rev ${recomputed.highest}`);
}

interface Outcomes {
  crashed: boolean; faulted: boolean; store: DeviceStore; adapter: { calls: number }; world: World; sent: string[];
  vault: Map<LookupId, LookupEntity>; ledger: (id: LookupId) => string | null;
}
interface Scenario {
  name: string;
  prefs?: DevicePrefs;
  quota?: boolean;
  signedIn?: true | 'setup';
  recover?: boolean;
  next?: boolean;
  setup?(world: World): Promise<void>;
  front?: FrontMode;
  threads(world: World): Array<[string, () => Promise<unknown>]>;
  expect?(outcomes: Outcomes): Promise<void>;
  faults?: boolean;
  heavy?: boolean;
  bound: number;
  restores?: boolean;
  rounds?: number;
}
const settles = (scenario: Scenario): boolean => scenario.signedIn !== undefined || scenario.recover === true;

const PLENTY = '1000000000';
const server = inProcessServer({
  limits: false,
  env: { MENG_GUEST_UNITS_LIFETIME: PLENTY, MENG_GUEST_POOL_UNITS_PER_DAY: PLENTY, MENG_PROJECT_UNITS_PER_MONTH: PLENTY, MENG_PERSONAL_UNITS_PER_DAY: PLENTY },
});
const EMPTY = server.snapshot();
let accounts = 0;

const vaultOf = (user: UserId): Map<LookupId, LookupEntity> => new Map(server.store.read.changedSince(user, 0 as Rev, 10_000).entities
  .flatMap((entity) => (entity.type === 'lookup' || entity.type === 'lookup.erased' ? [[entity.value.id, entity] as const] : [])));
function anyVault(world: World): Map<LookupId, LookupEntity> {
  return new Map(world.users.flatMap((user) => [...vaultOf(user)]));
}
const hintOf = (world: World, n: number): string => (n === 0 ? world.base : `${world.base}-${n}`);
const ledgerOf = (id: LookupId): string | null => server.store.write((tx) => tx.ledger.entry(id))?.outcome ?? null;
const SKEW = 1;
async function skewed<T>(world: World, run: () => Promise<T>): Promise<T> {
  if (!world.skew) return run();
  const gen = await skewReplicaDigest(SKEW, null, world.factory);
  try {
    return await run();
  } finally {
    if (gen !== null) await skewReplicaDigest(-SKEW, gen, world.factory);
  }
}
const recording = (world: World): Steps => ({
  async step(op, run, detail) {
    const value = op === 'replica.compare' ? await skewed(world, run) : await run();
    if (op === 'session.signIn' && value === true) await world.signedIn();
    if (op === 'drafts.settle') for (const verdict of (detail?.args?.[1] as PushDraftsResult).verdicts) if (verdict.status === 'replayed') world.replaced.add(verdict.id);
    return value;
  },
});
const freeDevice = (world: World, now: Timestamp, factory: IDBFactory = world.factory, auth: AuthDriver = world.auth): ReturnType<typeof device> => device({
  factory, steps: factory === world.factory ? recording(world) : freeRun(), prefs: () => world.prefs, key: KEY, adapter: inProcessAdapter(), dictionary: fakeDictionary(() => T0),
  fetch: netOf(world), auth, now: () => now,
});
const netOf = (world: World): typeof fetch => async (input, init) => {
  const request = new Request(input, init);
  const path = new URL(request.url).pathname;
  if (world.offline && path.startsWith('/v1/')) throw new TypeError('offline: the scenario cut the network');
  const poison = path === '/v1/drafts' || path === '/v1/changes' ? world.poison : path === '/v1/vault/import' ? world.poisonImport : null;
  if (poison !== null && poison.size > 0) {
    const body = await request.clone().text();
    if ([...poison].some((id) => body.includes(id))) return new Response('poisoned', { status: 500 });
  }
  return server.fetch(request);
};

async function run(scenario: Scenario, plan: Plan): Promise<{ steps: number; taken: Choice[]; faultable: Scheduler['faultable'] }> {
  if (scenario.restores === true) server.restore(EMPTY);
  const online = scenario.quota === true || settles(scenario);
  const prefs = scenario.prefs ?? { ...(scenario.quota === true ? QUOTA_PREFS : GUEST_PREFS), backendUrl: server.origin };
  const world = new World(newFactory(), online, prefs, fakeAuthDriver({ fetch: server.fetch, as: `explore-${++accounts}` }));
  const scheduler = new Scheduler(plan, hooksOf(world));
  const adapter = inProcessAdapter();
  if (scenario.signedIn === true) {
    const setup = freeDevice(world, T0);
    const status = await setup.meng.account.signIn();
    setup.opened()?.close();
    if (status.status !== 'signed_in') throw new HarnessError(`the setup sign-in returned ${status.status}`);
  }
  await scenario.setup?.(world);
  const auth: AuthDriver = { ...world.auth, authorize: (url) => scheduler.step('auth.authorize', () => world.auth.authorize(url)) };
  server.front('/v1/lookups', scenario.front ?? 'live');
  const first = server.requests.length;
  const dev = device({
    factory: world.factory, steps: scheduler, prefs: () => world.prefs, key: scenario.quota === true ? null : KEY, adapter,
    dictionary: fakeDictionary(() => T0), fetch: netOf(world), now: () => world.now, ...(settles(scenario) ? { auth } : {}),
  });
  world.meng = dev.meng;
  const connections: DeviceStore[] = [];
  world.connect = async () => {
    const store = await scheduler.step('store.open', () => openIdbStore(world.factory));
    connections.push(store);
    return gatedStore(store, scheduler);
  };
  const threads = scenario.threads(world).map(([name, body]) => {
    const state: { name: string; done: boolean; error: unknown } = { name, done: false, error: null };
    void inThread(name, body).then(() => { state.done = true; }, (error: unknown) => {
      state.done = true;
      state.error = error;
    });
    return state;
  });
  try {
    await scheduler.drive(() => `${threads.filter((t) => t.done).length}|${world.events}`);
  } finally {
    server.front('/v1/lookups', 'live');
  }
  const sent = server.requests.slice(first);
  const crashed = scheduler.crashed;
  const faulted = plan.faults !== undefined;
  if (!crashed) {
    for (const thread of threads) {
      if (!thread.done) throw new HarnessError(`thread ${thread.name} neither finished nor waits on a step`);
      check(thread.error === null, `thread ${thread.name} threw: ${thread.error instanceof Error ? thread.error.message : String(thread.error)}`);
    }
    for (const lookup of world.lookups) {
      const kinds = lookup.events.map((event) => event.type);
      check(kinds.filter((kind) => kind === 'dictionary').length === 1, `E7: ${lookup.thread} saw ${kinds.filter((kind) => kind === 'dictionary').length} dictionary events`);
      check(kinds.at(-1) === 'settled' && kinds.indexOf('settled') === kinds.length - 1, `E7: ${lookup.thread} saw [${kinds.join(' ')}]`);
    }
  }
  dev.opened()?.close();
  for (const store of connections) store.close();
  const reopened = await openIdbStore(world.factory);
  try {
    const dump = await world.dump();
    const drafts = draftsIn(dump);
    const replica = replicaIn(dump);
    const everywhere = anyVault(world);
    for (const [id, thread] of world.opened) {
      const away = !drafts.has(id) && (replica.has(id) || world.replaced.has(id) || everywhere.has(id));
      if (world.discarded.has(id)) check(!drafts.has(id), `E4: the discarded draft of ${thread} came back after the reopen`);
      else check(drafts.has(id) || away, `E4: the draft of ${thread} is gone after the reopen`);
      const settledAs = world.leftOpen.has(id) ? 'open' : 'ready';
      if (!crashed && !world.discarded.has(id) && !away && world.now === T0) check(drafts.get(id)?.status === settledAs, `the draft of ${thread} is ${drafts.get(id)?.status ?? 'gone'} after its lookup settled ${settledAs}`);
    }
    if (!crashed) for (const id of world.requested) check(!drafts.has(id), `E4: the draft ${id} is on disk after every lookup settled, though Meng.discard was called for it`);
    if (!world.online) check(world.fetches === 0 && sent.length === 0, `E3: ${sent.length} requests reached the server`);
    checkQueue(dump, 'E12');
    const asked = sent.filter((line) => line === 'POST /v1/lookups').length;
    check(asked <= world.lookups.length, `${asked} lookup requests for ${world.lookups.length} lookups`);
    if (!settles(scenario)) await scenario.expect?.({ crashed, faulted, store: reopened, adapter, world, sent, vault: new Map(), ledger: ledgerOf });
  } finally {
    reopened.close();
  }
  if (settles(scenario)) {
    const vault = await settle(world, scenario);
    const store = await openIdbStore(world.factory);
    try {
      await scenario.expect?.({ crashed, faulted, store, adapter, world, sent, vault, ledger: ledgerOf });
    } finally {
      store.close();
    }
  }
  return { steps: scheduler.steps, taken: scheduler.taken, faultable: scheduler.faultable };
}

async function settle(world: World, scenario: Scenario): Promise<Map<LookupId, LookupEntity>> {
  world.offline = false;
  for (let wait = 0; wait < 200 && [...world.opened.keys()].some((id) => ledgerOf(id) === 'reserved'); wait++) await new Promise((resolve) => setTimeout(resolve, 1));
  const meng = freeDevice(world, LATER);
  try {
    await meng.meng.pageMarks(PAGE).catch((error: unknown) => { throw new Violation(`the end wake threw: ${error instanceof Error ? error.message : String(error)}`); });
    let signedAgain = false;
    const recover = async (): Promise<boolean> => {
      const now = sessionIn(await world.dump());
      if (scenario.recover !== true || signedAgain || (now !== null && !now.expired)) return false;
      signedAgain = true;
      world.auth.as = hintOf(world, now === null ? (scenario.next === true ? 1 : 0) : Math.max(0, world.users.indexOf(now.user)));
      const status = await meng.meng.account.signIn().then((done) => done.status, (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`);
      check(status === 'signed_in', `the recover sign-in returned ${status}`);
      return true;
    };
    await recover();
    for (let round = 0; round < (scenario.rounds ?? 4); round++) {
      if (sessionIn(await world.dump()) === null) break;
      try {
        await meng.meng.sync();
      } catch (error) {
        throw new Violation(`the end sync threw: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (await recover()) continue;
      const after = await world.dump();
      if (round >= 1 && [...draftsIn(after).values()].every((row) => row.status === 'rejected') && queueIn(after).every((row) => row.parked) && owedIn(after) === 0) break;
    }
  } finally {
    meng.opened()?.close();
  }
  const dump = await world.dump();
  const drafts = draftsIn(dump);
  const session = sessionIn(dump);
  const vault = session === null ? new Map<LookupId, LookupEntity>() : vaultOf(session.user);
  const everywhere = anyVault(world);
  for (const [id, thread] of world.opened) {
    if (world.discarded.has(id) || world.replaced.has(id)) continue;
    check(drafts.has(id) || everywhere.has(id), `settled: the lookup of ${thread} (${id}) is neither on the device nor on the server`);
  }
  for (const id of world.discarded) check(!drafts.has(id), `settled: the discarded draft ${id} is back on the device`);
  const secret = world.auth.held.grant;
  if (session === null || session.expired) check(secret === null, `settled: the device holds the secret of grant ${secret?.id ?? '?'} with ${session === null ? 'no session' : 'an expired session'}`);
  else check(secret?.id === session.grant && secret.user === session.user, `settled: the session uses grant ${session.grant ?? 'none'} and the device holds ${secret?.id ?? 'no secret'}`);
  checkFingerprint(dump, 'settled');
  checkQueue(dump, 'settled');
  const replica = replicaIn(dump);
  for (const id of parkedIn(dump)) replica.delete(id);
  check(world.skew || (replicaMeta(dump)?.diverged ?? null) === null, 'settled: the device gave up comparing itself with the server');
  if (session === null) {
    check(replica.size === 0, `settled: a signed-out device still holds ${replica.size} replica lookups`);
    check(queueIn(dump).length === 0, `settled: a signed-out device still holds ${queueIn(dump).length} queued changes`);
    return vault;
  }
  if (session.expired) return vault;
  for (const row of drafts.values()) check(row.status === 'rejected', `settled: draft ${row.draft.capture.id} is still ${row.status} after sync settled`);
  for (const row of queueIn(dump)) check(row.parked, `settled: change ${row.change.id} (${row.change.kind}) is still queued after sync settled`);
  check(owedIn(dump) === 0, `settled: ${owedIn(dump)} replica rows of an older generation are still owed to the server`);
  check(replica.size === vault.size, `settled: the replica has ${replica.size} lookups, the vault has ${vault.size}`);
  for (const [id, entity] of vault) {
    const mine = replica.get(id);
    check(mine?.value.rev === entity.value.rev, `settled: the replica is behind on lookup ${id} (rev ${mine?.value.rev ?? 'none'}, the vault has ${entity.value.rev})`);
    const same = mine?.type === entity.type && (mine.type !== 'lookup' || entity.type !== 'lookup'
      || (mine.value.hidden === entity.value.hidden && JSON.stringify(mine.value.answer) === JSON.stringify(entity.value.answer)));
    check(same, `settled: the device and the server hold lookup ${id} at rev ${entity.value.rev} differently`);
  }
  return vault;
}

interface Stats { runs: number; faulted: number; crashed: number; violations: string[] }

async function explore(scenario: Scenario): Promise<Stats> {
  const stats: Stats = { runs: 0, faulted: 0, crashed: 0, violations: [] };
  const tryPlan = async (plan: Plan): Promise<Awaited<ReturnType<typeof run>> | null> => {
    stats.runs++;
    if (plan.faults) stats.faulted++;
    if (plan.crashAt !== undefined) stats.crashed++;
    try {
      return await run(scenario, plan);
    } catch (error) {
      if (!(error instanceof Violation)) throw error;
      const faults = plan.faults ? [...plan.faults].map(([index, fault]) => `#${index}=${fault}`).join(',') : 'none';
      stats.violations.push(`${error.message} [schedule=${plan.schedule.join('') || 'default'} crashAt=${plan.crashAt ?? 'none'} faults=${faults}]`);
      return null;
    }
  };
  const pending: Array<{ schedule: number[]; expect: string[][]; from: number }> = [{ schedule: [], expect: [], from: 1 }];
  while (pending.length > 0) {
    const { schedule, expect, from } = pending.pop()!;
    const base = await tryPlan({ schedule, expect });
    if (!base) continue;
    for (let i = schedule.length; i < base.taken.length; i++) {
      const at = base.taken[i]!;
      for (let alt = at.choice + 1; alt < at.options.length; alt++) {
        if (at.preemptions + (at.same > 0 && alt >= at.same ? 1 : 0) > scenario.bound) continue;
        pending.push({ schedule: [...base.taken.slice(0, i).map((c) => c.choice), alt], expect: base.taken.slice(0, i + 1).map((c) => c.options), from: at.step });
      }
    }
    for (let crashAt = from; crashAt <= base.steps; crashAt++) await tryPlan({ schedule, expect, crashAt });
    if (scenario.faults === false) continue;
    for (const { index, faults } of base.faultable) {
      if (index < from) continue;
      for (let fault = 0; fault < faults.length; fault++) {
        const plan: Plan = { schedule, expect, faults: new Map([[index, fault]]) };
        const faulted = await tryPlan(plan);
        if (!faulted) continue;
        for (let crashAt = index; crashAt <= faulted.steps; crashAt++) await tryPlan({ ...plan, crashAt });
      }
    }
  }
  return stats;
}

let made = 0;
function capture(text: string, anchor = true): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: PAGE,
    anchor: anchor ? { exact: text, prefix: 'The dog ', suffix: ' home.' } : null, capturedAt: T0,
  };
}
const again = (first: Capture): Capture => ({ ...first, id: newLookupId((T0 + made++) as Timestamp) });

const twoLookups = (bound: number, heavy: boolean): Scenario => ({
  name: `two guest BYOK lookups on one page run side by side (up to ${bound} preemptions)`,
  bound, heavy,
  threads: (world) => [['A', () => world.lookup(capture('ran'))], ['B', () => world.lookup(capture('walked'))]],
  async expect({ crashed, faulted, store, world }) {
    if (crashed || faulted) return;
    const marks = await store.reads.pageMarks(PAGE);
    check(marks.marks.length === 2, `pageMarks shows ${marks.marks.length} marks after two lookups`);
    check(world.pushes === 2, `${world.pushes} usage reports after two answered lookups`);
  },
});

const quotaDuringSignIn = (faults: boolean): Scenario => ({
  name: `a guest quota lookup is still running when the guest signs in (${faults ? 'with' : 'without'} faults)`,
  quota: true,
  recover: true,
  bound: 1, heavy: faults, faults,
  threads: (world) => [['A', () => world.lookup(capture('ran'))], ['S', () => world.signIn()]],
  async expect({ world, vault }) {
    const id = world.lookups[0]?.capture.id;
    if (id !== undefined && world.opened.has(id)) check(vault.has(id), 'a guest lookup that was running during sign-in did not reach the account');
  },
});

const poisoned = (faults: boolean): Scenario => ({
  name: `one draft and one change that the server can never accept do not block the rest (${faults ? 'with' : 'without'} faults)`,
  signedIn: true,
  bound: 1, heavy: faults, faults,
  rounds: 8,
  async setup(world) {
    const dev = freeDevice(world, T0);
    try {
      const first = await prepare(world, dev.meng, capture('ran'), 'server');
      world.offline = true;
      const bad = await prepare(world, dev.meng, capture('walked'), 'device');
      await prepare(world, dev.meng, capture('jumped'), 'device');
      await dev.meng.change([hide(first, true)]);
      await dev.meng.change([hide(first, false)]);
      const queued = queueIn(await world.dump());
      if (queued.length !== 2) throw new HarnessError(`${queued.length} changes queued after two offline changes`);
      world.poison.add(bad).add(queued[0]!.change.id);
    } finally {
      world.offline = false;
      dev.opened()?.close();
    }
  },
  threads: (world) => [['A', async () => {
    for (let round = 0; round < 6; round++) await world.sync();
  }]],
  async expect({ crashed, faulted, world, vault }) {
    const [first, bad, good] = world.prepared;
    check(good !== undefined && vault.has(good), 'a draft the server rejects forever blocked the draft after it');
    if (crashed || faulted) return;
    check((await world.drafts()).get(bad!)?.status === 'rejected', 'the draft the server can never accept was not set aside');
    const queued = queueIn(await world.dump());
    check(queued.length === 1 && queued[0]!.parked, `the change the server can never accept was not set aside (${queued.length} queued)`);
    const entity = vault.get(first!);
    check(entity?.type === 'lookup' && !entity.value.hidden, 'the change behind the bad one never arrived');
  },
});

const SCENARIOS: Scenario[] = [
  twoLookups(1, false),
  twoLookups(3, true),
  {
    name: 'a guest discards a lookup at any point while it runs, before its draft is written too',
    bound: 2,
    threads(world) {
      const first = capture('ran');
      return [
        ['A', () => world.lookup(first)],
        ['D', async () => {
          await world.meng.pageMarks(PAGE);
          await world.discard(first.id);
        }],
      ];
    },
    async expect({ crashed, store, world }) {
      if (crashed) return;
      const id = world.lookups[0]?.capture.id;
      check(id !== undefined && await store.reads.item(id) === null, 'the discarded lookup is still readable after it settled');
    },
  },
  {
    name: 'a guest looks up the same place again and discards the second lookup at any point while it runs',
    bound: 2,
    faults: false,
    threads(world) {
      const first = capture('ran');
      const second = again(first);
      let started: () => void = () => {};
      const running = new Promise<void>((resolve) => { started = resolve; });
      return [
        ['A', async () => {
          await world.lookup(first);
          const reading = world.lookup(second);
          started();
          await reading;
        }],
        ['D', async () => {
          await running;
          await world.meng.pageMarks(PAGE);
          await world.discard(second.id);
        }],
      ];
    },
  },
  {
    name: 'a guest looks up the same place twice, and the second answer comes from the first',
    bound: 1,
    threads(world) {
      const first = capture('ran');
      return [['A', async () => {
        await world.lookup(first);
        await world.lookup(again(first));
      }]];
    },
    async expect({ crashed, faulted, store, adapter, world }) {
      if (crashed || faulted) return;
      const settled = world.lookups[1]?.events.at(-1);
      check(settled?.type === 'settled' && settled.recalled === 'replay' && settled.item.id === world.lookups[0]?.capture.id, 'the second lookup was not a replay of the first');
      check(adapter.calls === 1, `${adapter.calls} provider calls for one place`);
      check((await store.reads.history({ cursor: null, limit: 10, hidden: 'include' })).items.length === 1, 'the replay made a second draft');
    },
  },
  {
    name: 'a guest with no key looks up on the project quota, and each request or body read may fail',
    quota: true,
    bound: 1,
    threads: (world) => [['A', () => world.lookup(capture('ran'))]],
    async expect({ crashed, faulted, adapter, world, sent }) {
      check(adapter.calls === 0, 'a quota lookup called the provider on the device');
      if (crashed || faulted) return;
      const settled = world.lookups[0]?.events.at(-1);
      check(settled?.type === 'settled' && settled.error === null && settled.item.answer !== null, 'the quota lookup did not settle with an answer');
      check(sent.join(' ') === 'POST /oauth/token POST /v1/lookups', `the quota lookup sent [${sent.join(' ')}]`);
    },
  },
  {
    name: 'two guest quota lookups run side by side and share one guest token',
    quota: true,
    bound: 1,
    heavy: true,
    faults: false,
    threads: (world) => [['A', () => world.lookup(capture('ran'))], ['B', () => world.lookup(capture('run'))]],
    async expect({ crashed, sent }) {
      if (crashed) return;
      check(sent.filter((line) => line === 'POST /oauth/token').length === 1, `[${sent.join(' ')}]: the two lookups did not share one token`);
    },
  },
  {
    name: 'a guest discards a quota lookup at any point while it runs',
    quota: true,
    bound: 2,
    threads(world) {
      const first = capture('ran');
      return [
        ['A', () => world.lookup(first)],
        ['D', async () => {
          await world.meng.pageMarks(PAGE);
          await world.discard(first.id);
        }],
      ];
    },
    async expect({ crashed, store, world }) {
      if (crashed) return;
      const id = world.lookups[0]?.capture.id;
      check(id !== undefined && await store.reads.item(id) === null, 'the discarded quota lookup is still readable after it settled');
    },
  },
  {
    name: 'a guest syncs twice at once while a quota lookup runs, and the second sync waits for the first to end',
    quota: true,
    bound: 1,
    faults: false,
    threads: (world) => [['L', () => world.lookup(capture('ran'))], ['S', () => world.sync()], ['T', () => world.sync()]],
  },
  {
    name: 'a guest with AI off looks up the same place at once in two tabs, and neither settles on a draft that is still open',
    prefs: { ...GUEST_PREFS, aiForWords: false },
    bound: 2,
    threads(world) {
      const first = capture('ran');
      return [['A', () => world.lookup(first)], ['B', () => world.lookup(again(first))]];
    },
    async expect({ world }) {
      for (const { events } of world.lookups) {
        const settled = events.at(-1);
        if (settled?.type === 'settled') check(settled.item.at !== 'device' || settled.item.draft !== 'open', `a lookup settled on ${settled.item.id}, a draft that is still open`);
      }
    },
  },
  {
    name: 'a guest with AI off for words gets the dictionary entry and a draft with no answer',
    prefs: { ...GUEST_PREFS, aiForWords: false },
    bound: 1,
    threads: (world) => [['A', () => world.lookup(capture('ran'))]],
    async expect({ crashed, faulted, adapter, world }) {
      check(adapter.calls === 0, 'AI off for words still called the provider');
      if (crashed || faulted) return;
      const drafts = [...(await world.drafts()).values()];
      check(drafts.length === 1 && drafts[0]!.draft.result.kind === 'none' && drafts[0]!.draft.result.aiError === null, 'the draft did not finish as none with no error');
    },
  },
  {
    name: 'a signed-in user makes a BYOK lookup and a quota lookup',
    signedIn: true,
    bound: 1,
    threads(world) {
      const byok = capture('ran');
      const quota = capture('run');
      return [['A', async () => {
        await world.lookup(byok);
        world.prefs = { ...world.prefs, byok: [] };
        await world.lookup(quota);
      }]];
    },
    async expect({ crashed, faulted, world, vault, ledger }) {
      const [byok, quota] = world.lookups.map((run) => run.capture.id);
      const payer = (id: LookupId | undefined): string | null => {
        const entity = id === undefined ? undefined : vault.get(id);
        return entity?.type === 'lookup' && entity.value.answer !== null ? entity.value.receipt?.payer ?? 'none' : null;
      };
      if (!crashed && !faulted) check(payer(byok) === 'byok', 'the BYOK lookup is not in the vault with its answer');
      if (quota !== undefined && ledger(quota) === 'completed') check(payer(quota) !== null, 'the project paid for an answer the vault does not hold');
    },
  },
  {
    name: 'the client gives up on a quota lookup while the server keeps streaming',
    signedIn: true,
    quota: true,
    front: 'cut',
    bound: 1,
    threads(world) {
      const slow = capture('ran');
      return [['A', async () => {
        await world.lookup(slow);
        world.now = LATER;
        await world.sync();
      }]];
    },
    async expect({ crashed, faulted, world, vault, ledger }) {
      const id = world.lookups[0]?.capture.id;
      const entity = id === undefined ? undefined : vault.get(id);
      if (id !== undefined && ledger(id) === 'completed') check(entity?.type === 'lookup' && entity.value.answer !== null, 'the paid answer was replaced by an empty draft');
      const settled = world.lookups[0]?.events.at(-1);
      if (!crashed && !faulted) {
        check(settled?.type === 'settled' && settled.item.at === 'device' && settled.item.draft === 'open' && settled.error?.code === 'offline', 'the cut stream did not leave the draft open');
        check(id !== undefined && ledger(id) === 'completed', `the server did not finish the lookup the device gave up on (ledger ${id === undefined ? 'none' : ledger(id) ?? 'none'})`);
      }
    },
  },
  {
    name: 'the server already holds an answer for this place, and the device did not know',
    signedIn: true,
    quota: true,
    bound: 1,
    async setup(world) {
      const other = fakeAuthDriver({ fetch: server.fetch, as: world.auth.as });
      const second = freeDevice(world, T0, newFactory(), other);
      check((await second.meng.account.signIn()).status === 'signed_in', 'the second device did not sign in');
      world.seen = capture('ran');
      const last = (await collect(second.meng.lookup(world.seen))).at(-1);
      second.opened()?.close();
      if (last?.type !== 'settled' || last.item.answer === null) throw new HarnessError(`the second device's lookup ended with ${JSON.stringify(last)}`);
    },
    threads: (world) => [['A', () => world.lookup(again(world.seen!))]],
    async expect({ world, vault }) {
      const id = world.lookups[0]?.capture.id;
      if (id === undefined) return;
      check(!vault.has(id), 'a replayed lookup left an empty second record at the same place');
      check(!(await world.drafts()).has(id), 'the draft of a replayed lookup stayed on the device');
    },
  },
  {
    heavy: true,
    name: 'a guest BYOK lookup is still running when the guest signs in',
    recover: true,
    faults: false,
    bound: 1,
    threads: (world) => [['A', () => world.lookup(capture('ran'))], ['S', () => world.signIn()]],
    async expect({ world, vault }) {
      const id = world.lookups[0]?.capture.id;
      if (id !== undefined && world.opened.has(id)) check(vault.has(id), 'a guest lookup that was running during sign-in did not reach the account');
    },
  },
  quotaDuringSignIn(false),
  quotaDuringSignIn(true),
  {
    name: 'sign-out stops for unsent drafts, keeps them on request, and the next account receives them',
    signedIn: true,
    recover: true,
    next: true,
    bound: 1,
    async setup(world) {
      await onDevice(world, async (meng) => {
        await offline(world, () => prepare(world, meng, capture('ran'), 'device'));
        await unsent(world, meng, capture('run'));
      });
    },
    threads: (world) => [['S', async () => {
      await offline(world, async () => {
        await world.signOut();
        await world.signOut('keep');
      });
      await nextAccount(world);
    }]],
    async expect({ crashed, faulted, world }) {
      const [l1, l2] = world.prepared;
      const y = world.users[1];
      if (!crashed && !faulted) {
        check(world.signOuts[0] === 'leftovers', `sign-out did not stop for an unsent draft and an open draft (it returned ${world.signOuts[0] ?? 'nothing'})`);
        check(y !== undefined && vaultOf(y).has(l1!) && vaultOf(y).has(l2!), 'the kept drafts did not reach the next account');
      }
      const everywhere = anyVault(world);
      for (const id of [l1!, l2!]) check(everywhere.has(id), `kept draft ${id} reached no account`);
    },
  },
  {
    name: 'sign-out with discard deletes the unsent drafts of that account and nothing else',
    signedIn: 'setup',
    bound: 1,
    async setup(world) {
      await onDevice(world, async (meng) => {
        await prepare(world, meng, capture('ran'), 'device');
        if ((await meng.account.signIn()).status !== 'signed_in') throw new HarnessError('the setup sign-in failed');
        await offline(world, () => prepare(world, meng, capture('walked'), 'device'));
      });
    },
    threads: (world) => [['S', () => offline(world, () => world.signOut('discard'))]],
    async expect({ crashed, faulted, world }) {
      const [g1, l1] = world.prepared;
      const x = world.users[0];
      check(x !== undefined && vaultOf(x).has(g1!), 'the guest draft that was attached and sent at sign-in is missing');
      if (!crashed && !faulted) check(world.discarded.has(l1!) && sessionIn(await world.dump()) === null, 'the discard did not happen');
    },
  },
  {
    name: 'a BYOK lookup runs while the same account signs out and discards',
    signedIn: true,
    bound: 1,
    threads: (world) => [['A', () => world.lookup(capture('ran'))], ['S', () => world.signOut('discard')]],
    async expect({ world }) {
      const id = world.lookups[0]?.capture.id;
      if (id !== undefined && world.madeAfterSignOutBegan.has(id)) check(!world.discarded.has(id), 'a lookup started after sign-out began was discarded');
    },
  },
  {
    name: 'a quota lookup runs while the same account signs out and keeps',
    signedIn: true,
    quota: true,
    bound: 1,
    threads: (world) => [['A', () => world.lookup(capture('ran'))], ['S', () => world.signOut('keep')]],
  },
  {
    name: 'a pull of X is still running when X signs out and Y signs in',
    signedIn: true,
    bound: 1,
    async setup(world) {
      await otherDevice(world, async (meng) => {
        for (const text of ['ran', 'walked', 'jumped']) world.prepared.push(await savedElsewhere(meng, capture(text)));
      });
    },
    threads: (world) => [['P', () => world.sync()], ['S', async () => {
      await world.signOut('keep');
      await nextAccount(world);
    }]],
    async expect({ world }) {
      checkNotCarried(world, world.prepared);
    },
  },
  {
    heavy: true,
    name: 'a sync of X is still running when X signs out and Y signs in',
    signedIn: true,
    faults: false,
    bound: 1,
    async setup(world) {
      await otherDevice(world, async (meng) => { world.prepared.push(await savedElsewhere(meng, capture('ran'))); });
      await onDevice(world, async (meng) => { await offline(world, () => prepare(world, meng, capture('walked'), 'device')); });
    },
    threads: (world) => [['A', () => world.sync()], ['S', async () => {
      await world.signOut('keep');
      await nextAccount(world);
    }]],
    async expect({ world }) {
      const [o1, l1] = world.prepared;
      checkNotCarried(world, [o1!]);
      await checkKept(world, l1!);
    },
  },
  {
    name: 'Y tries to sign in while X is still signing out',
    signedIn: true,
    bound: 1,
    async setup(world) {
      await onDevice(world, async (meng) => { await offline(world, () => prepare(world, meng, capture('ran'), 'device')); });
    },
    threads: (world) => [['S', () => world.signOut('keep')], ['Y', () => nextAccount(world)]],
    async expect({ world }) {
      await checkKept(world, world.prepared[0]!);
    },
  },
  {
    name: 'the server revokes the grant while a draft waits',
    signedIn: true,
    recover: true,
    bound: 1,
    async setup(world) {
      await onDevice(world, async (meng) => {
        await prepare(world, meng, capture('ran'), 'server');
        await offline(world, () => prepare(world, meng, capture('walked'), 'device'));
      });
      const grant = world.auth.held.grant;
      if (grant === null) throw new HarnessError('the setup sign-in left no grant secret');
      server.store.write((tx) => tx.accounts.revokeGrant(grant.id, Date.now() as Timestamp));
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world, vault }) {
      const waited = world.prepared[1]!;
      const entity = vault.get(waited);
      check(entity?.type === 'lookup' && entity.value.answer !== null, 'the draft that waited through the revoked grant was lost');
      check(vault.get(world.prepared[0]!)?.type === 'lookup', 'the lookup saved before the grant was revoked is gone');
    },
  },
  {
    name: 'a guest makes two lookups and an ignore rule, then signs in',
    recover: true,
    bound: 1,
    async setup(world) {
      const guest = freeDevice(world, T0);
      try {
        for (const byok of [true, false]) {
          world.prefs = { ...world.prefs, byok: byok ? GUEST_PREFS.byok : [] };
          await prepare(world, guest.meng, capture(byok ? 'ran' : 'run'), 'device');
        }
        world.prefs = { ...world.prefs, byok: GUEST_PREFS.byok };
        await guest.meng.change([rule(true)]);
      } finally {
        guest.opened()?.close();
      }
      world.pushes = (await world.dump()).usage?.length ?? 0;
    },
    threads: (world) => [['S', () => world.signIn()]],
    async expect({ world, vault }) {
      const [byok, quota] = world.prepared;
      const payer = (id: LookupId | undefined): string | null => {
        const entity = id === undefined ? undefined : vault.get(id);
        return entity?.type === 'lookup' && entity.value.answer !== null ? entity.value.receipt?.payer ?? 'none' : null;
      };
      check(payer(byok) === 'byok', `the guest BYOK lookup did not reach the account with its answer (payer ${payer(byok) ?? 'none'})`);
      check(payer(quota) !== null, 'the guest quota lookup did not reach the account with its answer');
      check(await ruleIn(world) === true, 'the guest ignore rule did not reach the account');
      check((await world.drafts()).size === 0, 'drafts remain after sign-in settled');
    },
  },
  {
    name: 'a guest ignore rule never overrides the rule the account already has',
    recover: true,
    bound: 1,
    async setup(world) {
      const second = freeDevice(world, T0, newFactory(), fakeAuthDriver({ fetch: server.fetch, as: world.auth.as }));
      try {
        if ((await second.meng.account.signIn()).status !== 'signed_in') throw new HarnessError('the second device did not sign in');
        const made = await second.meng.change([rule(false)]);
        if (made.results[0]?.status !== 'applied') throw new HarnessError(`the account rule was ${JSON.stringify(made.results[0])}`);
      } finally {
        second.opened()?.close();
      }
      const guest = freeDevice(world, T0);
      try {
        await guest.meng.change([rule(true)]);
      } finally {
        guest.opened()?.close();
      }
    },
    threads: (world) => [['S', () => world.signIn()]],
    async expect({ world }) {
      check(await ruleIn(world) === false, 'the guest rule overrode the account rule');
    },
  },
  {
    name: 'two opposite changes to one lookup arrive in the order the user made them',
    signedIn: true,
    bound: 1,
    async setup(world) {
      const dev = freeDevice(world, T0);
      try {
        await prepare(world, dev.meng, capture('ran'), 'server');
      } finally {
        dev.opened()?.close();
      }
    },
    threads(world) {
      const id = world.prepared[0]!;
      return [['A', async () => {
        await world.change([hide(id, true)]);
        await world.change([hide(id, false)]);
      }]];
    },
    async expect({ world, vault }) {
      const entity = vault.get(world.prepared[0]!);
      if (world.enqueued === 2) check(entity?.type === 'lookup' && !entity.value.hidden, 'the earlier change won');
    },
  },
  {
    name: 'a signed-in user changes an ignore rule that a guest rule is still waiting to set',
    recover: true,
    bound: 1,
    async setup(world) {
      const dev = freeDevice(world, T0);
      try {
        await dev.meng.change([rule(true)]);
        world.offline = true;
        const status = await dev.meng.account.signIn();
        if (status.status !== 'signed_in') throw new HarnessError(`the setup sign-in returned ${status.status}`);
      } finally {
        world.offline = false;
        dev.opened()?.close();
      }
    },
    threads: (world) => [['A', async () => {
      world.offline = true;
      try {
        await world.change([rule(false)]);
      } finally {
        world.offline = false;
      }
      await world.sync();
    }]],
    async expect({ world }) {
      if (world.enqueued === 1) check(await ruleIn(world) === false, 'the waiting guest rule overrode the later choice of the user');
    },
  },
  {
    name: 'an export that runs page by page while sync saves a draft holds every lookup exactly once',
    signedIn: true,
    bound: 1,
    async setup(world) {
      const draft = capture('walked');
      await onDevice(world, async (meng) => {
        await prepare(world, meng, capture('ran'), 'server');
        await offline(world, () => prepare(world, meng, draft, 'device'));
      });
    },
    threads: (world) => [['E', () => exportAll(world)], ['S', () => world.sync()]],
    async expect({ world }) {
      if (world.exported === null) return;
      for (const id of world.prepared) {
        const times = world.exported.filter((x) => x === id).length;
        check(times === 1, `lookup ${id} was on the device for the whole export and appears ${times} times in the file`);
      }
    },
  },
  {
    name: 'a signed-in user discards a draft whose upload may have landed',
    signedIn: true,
    bound: 1,
    threads(world) {
      const made = capture('ran');
      return [['A', async () => {
        await world.lookup(made);
        await world.discard(made.id);
      }]];
    },
    async expect({ world, vault }) {
      const id = world.lookups[0]?.capture.id;
      if (id !== undefined && world.discarded.has(id)) check(vault.get(id)?.type !== 'lookup', 'a discarded lookup is live on the server');
    },
  },
  poisoned(false),
  poisoned(true),
  {
    name: 'the server comes back from an older backup, behind what the device has seen',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        const l1 = await prepare(world, meng, capture('ran'), 'server');
        const backup = snap();
        await prepare(world, meng, capture('walked'), 'server');
        await prepare(world, meng, capture('jumped'), 'server');
        rewind(backup);
        await offline(world, async () => {
          await prepare(world, meng, capture('slept'), 'device');
          await meng.change([hide(l1, true)]);
        });
      });
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world, vault }) {
      const [l1, l2, l3, l4] = world.prepared;
      check(vault.has(l2!) && vault.has(l3!), 'lookups that only the replica still held were not offered back');
      check(await generations(world) <= 1, `one restore cost ${await generations(world)} full pulls`);
      check(vault.has(l4!), 'the waiting draft was lost');
      check(liveIn(vault, l1!)?.hidden === true, 'the waiting change was lost');
    },
  },
  {
    name: 'the server comes back from an older backup and has already moved past the device',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        await prepare(world, meng, capture('ran'), 'server');
        const backup = snap();
        await prepare(world, meng, capture('walked'), 'server');
        await prepare(world, meng, capture('jumped'), 'server');
        rewind(backup);
      });
      await otherDevice(world, async (meng) => {
        await savedElsewhere(meng, capture('slept'));
        await savedElsewhere(meng, capture('swam'));
      });
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world, vault }) {
      const [, l2, l3] = world.prepared;
      check(vault.has(l2!) && vault.has(l3!), 'lookups that only the replica still held were not offered back');
    },
  },
  {
    name: 'a lookup erased after the backup stays erased after the restore',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        const l1 = await prepare(world, meng, capture('ran'), 'server');
        await prepare(world, meng, capture('walked'), 'server');
        const backup = snap();
        await applied(meng, erase(l1));
        rewind(backup);
      });
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world, vault }) {
      check(vault.get(world.prepared[0]!)?.type === 'lookup.erased', 'the restore brought an erased lookup back for good');
    },
  },
  {
    name: 'the server comes back from a backup taken before this device signed in',
    recover: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await otherDevice(world, async (meng) => { world.prepared.push(await savedElsewhere(meng, capture('ran'))); });
      const backup = snap();
      await onDevice(world, async (meng) => {
        if ((await meng.account.signIn()).status !== 'signed_in') throw new HarnessError('the setup sign-in failed');
        await meng.sync();
        await prepare(world, meng, capture('walked'), 'server');
      });
      rewind(backup);
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world, vault }) {
      check(vault.has(world.prepared[1]!), 'a restore that also lost the sign-in wiped the only copy of a lookup');
    },
  },
  {
    name: 'the server is restored twice in a row',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        await prepare(world, meng, capture('ran'), 'server');
        const backup = snap();
        await prepare(world, meng, capture('walked'), 'server');
        await prepare(world, meng, capture('jumped'), 'server');
        rewind(backup, false);
        await meng.sync();
        await meng.sync();
        await prepare(world, meng, capture('slept'), 'server');
        rewind(backup);
      });
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world, vault }) {
      for (const id of world.prepared.slice(1)) check(vault.has(id), `lookup ${id} was not offered back after the second restore`);
      check(await generations(world) <= 2, `two restores cost ${await generations(world)} full pulls`);
    },
  },
  {
    name: 'a hide made after the backup, on a lookup the backup holds, is gone after the restore, and the device takes the server row',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        const l1 = await prepare(world, meng, capture('ran'), 'server');
        const backup = snap();
        await applied(meng, hide(l1, true));
        rewind(backup);
      });
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world, vault }) {
      check(liveIn(vault, world.prepared[0]!)?.hidden === false, 'the device sent a command to undo the restore');
    },
  },
  {
    name: 'an ignore rule changed after the backup is back at its backup value after the restore, on both sides',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        await applied(meng, rule(true));
        const backup = snap();
        await applied(meng, rule(false));
        rewind(backup);
      });
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world }) {
      check(await ruleIn(world) === true, 'the device sent a command to undo the restore');
      const mine = ((await world.dump()).ignore ?? []).map(({ value }) => (value as ReplicaRowFlags).entity).find((entity) => entity.type === 'ignore' && entity.value.value === HOST);
      check(mine?.type === 'ignore' && mine.value.ignored, 'the device kept the rule the restore undid');
    },
  },
  {
    name: 'a lookup made and erased after the backup stays erased when another device offers it back',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        await prepare(world, meng, capture('ran'), 'server');
        const backup = snap();
        const l2 = await prepare(world, meng, capture('walked'), 'server');
        world.stale = vaultOf(sessionIn(await world.dump())!.user).get(l2) ?? null;
        await applied(meng, erase(l2));
        rewind(backup);
      });
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world }) {
      check(await generations(world) <= 1, `one restore cost ${await generations(world)} full pulls`);
      const user = sessionIn(await world.dump())?.user;
      const stale = world.stale === null ? null : toImportEntity(world.stale);
      if (user === undefined || stale === null) throw new HarnessError('the setup kept no live copy of L2');
      createVault(server.store, { owner: user, actor: { kind: 'user', client: 'explore-other' as ClientId } }, { now: () => Date.now() as Timestamp },
        { quota: null, vaultBytes: 268_435_456, price: () => null, knownModels: new Set() }).importEntities([stale]);
      check(vaultOf(user).get(world.prepared[1]!)?.type === 'lookup.erased', 'an erased lookup came back through another device');
    },
  },
  {
    name: 'a quota lookup discarded while the server still streams it is not saved when the stream ends',
    signedIn: true,
    quota: true,
    front: 'cut',
    bound: 1,
    threads(world) {
      const made = capture('ran');
      return [['A', async () => {
        await world.lookup(made);
        await world.discard(made.id);
      }]];
    },
    async expect({ world, vault }) {
      const id = world.lookups[0]?.capture.id;
      if (id !== undefined && world.discarded.has(id)) check(vault.get(id)?.type !== 'lookup', 'a lookup the user discarded is live on the server');
    },
  },
  {
    name: 'a device whose fingerprint never matches the server does one extra full pull and then stops comparing',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => { await prepare(world, meng, capture('ran'), 'server'); });
      world.skew = true;
    },
    threads: (world) => [['A', async () => {
      for (let round = 0; round < 4; round++) await world.sync();
    }]],
    async expect({ crashed, faulted, world }) {
      check(await generations(world) <= 1, `the device started ${await generations(world)} full pulls for one persistent mismatch`);
      if (crashed || faulted) return;
      check(world.verdicts.filter((verdict) => verdict === 'again').length === 1, `the syncs of the run compared [${world.verdicts.join(' ')}], not one mismatch that pulls again`);
      check(replicaMeta(await world.dump())?.diverged !== null, 'the device kept comparing after two mismatches in a row');
    },
  },
  {
    name: 'a device that stopped comparing fingerprints still notices a server that went back',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        await prepare(world, meng, capture('ran'), 'server');
        const backup = snap();
        await prepare(world, meng, capture('walked'), 'server');
        world.skew = true;
        for (let round = 0; round < 3; round++) await meng.sync();
        if (replicaMeta(await world.dump())?.diverged === null) throw new HarnessError('three syncs with a skewed fingerprint did not stop the comparing');
        rewind(backup);
      });
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world, vault }) {
      check(replicaMeta(await world.dump())?.diverged !== null, 'the setup did not bring the device to the state where it has stopped comparing');
      check(vault.has(world.prepared[1]!), 'a device that had stopped comparing did not offer back a lookup the restored server lost');
    },
  },
  {
    name: 'another device erases a lookup after a restore, before this device syncs: this device drops the content too',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        const l1 = await prepare(world, meng, capture('ran'), 'server');
        const backup = snap();
        await applied(meng, hide(l1, true));
        rewind(backup);
      });
      await otherDevice(world, async (meng) => {
        await meng.sync();
        await applied(meng, erase(world.prepared[0]!));
      });
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world }) {
      check(replicaIn(await world.dump()).get(world.prepared[0]!)?.type === 'lookup.erased', 'the server holds a tombstone and the device still holds the content');
    },
  },
  {
    name: 'the user erases a lookup after a restore, before the device has noticed the restore',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        const l1 = await prepare(world, meng, capture('ran'), 'server');
        const backup = snap();
        await applied(meng, hide(l1, true));
        await prepare(world, meng, capture('walked'), 'server');
        rewind(backup);
      });
    },
    threads: (world) => [['A', async () => {
      await world.change([erase(world.prepared[0]!)]);
      await world.sync();
    }]],
    async expect({ world, vault }) {
      const [l1, l9] = world.prepared;
      if (vault.get(l1!)?.type === 'lookup.erased') check(replicaIn(await world.dump()).get(l1!)?.type === 'lookup.erased', 'the device still holds the content of an erased lookup');
      check(vault.has(l9!), 'the lookup made after the backup was not offered back');
    },
  },
  {
    name: 'another device edits a lookup after a restore: the newer edit stays, on both sides',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        const l1 = await prepare(world, meng, capture('ran'), 'server');
        const backup = snap();
        await applied(meng, hide(l1, true));
        rewind(backup);
      });
      await otherDevice(world, async (meng) => {
        await meng.sync();
        await applied(meng, lemma(world.prepared[0]!));
      });
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world, vault }) {
      check(liveIn(vault, world.prepared[0]!)?.lemma === RUNNING, 'an edit made after the restore was undone');
      const mine = replicaIn(await world.dump()).get(world.prepared[0]!);
      check(mine?.type === 'lookup' && mine.value.lemma === RUNNING, 'the device does not hold the edit made after the restore');
    },
  },
  {
    name: 'the user edits a lookup after a restore, before the device has noticed it: the newest edit stays',
    signedIn: true,
    bound: 1,
    restores: true,
    async setup(world) {
      await onDevice(world, async (meng) => {
        const l1 = await prepare(world, meng, capture('ran'), 'server');
        await prepare(world, meng, capture('walked'), 'server');
        const backup = snap();
        await prepare(world, meng, capture('jumped'), 'server');
        await applied(meng, hide(l1, true));
        rewind(backup);
      });
    },
    threads: (world) => [['A', async () => {
      await world.change([lemma(world.prepared[0]!)]);
      await world.sync();
    }]],
    async expect({ world, vault }) {
      const [l1, , l3] = world.prepared;
      const landed = world.enqueued === 1 && queueIn(await world.dump()).length === 0;
      if (landed) check(liveIn(vault, l1!)?.lemma === RUNNING, `the lemma the user set after the restore was reverted to '${liveIn(vault, l1!)?.lemma ?? 'none'}'`);
      check(vault.has(l3!), 'the lookup made after the backup was not offered back');
    },
  },
  {
    name: 'a returned row the server never accepts is set aside after five tries, and a second restore is still noticed',
    signedIn: true,
    bound: 1,
    restores: true,
    rounds: 8,
    async setup(world) {
      await onDevice(world, async (meng) => {
        await prepare(world, meng, capture('ran'), 'server');
        const backup = snap();
        const l2 = await prepare(world, meng, capture('walked'), 'server');
        await prepare(world, meng, capture('jumped'), 'server');
        await prepare(world, meng, capture('slept'), 'server');
        world.poisonImport.add(l2);
        rewind(backup, false);
        for (let round = 0; round < 6; round++) await meng.sync();
        rewind(backup);
      });
      await otherDevice(world, async (meng) => { world.prepared.push(await savedElsewhere(meng, capture('swam'))); });
    },
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world, vault }) {
      const [, l2, l3, l4, m2] = world.prepared;
      for (const id of [l3!, l4!]) check(vault.has(id), `${id}, lost by the second restore, was never offered back`);
      const dump = await world.dump();
      check(parkedIn(dump).includes(l2!), 'the row the server refuses is not set aside on the device');
      check(replicaIn(dump).has(m2!), 'a lookup another device made after the second restore never reached this device');
    },
  },
  returnKeepsFailing(false),
  returnKeepsFailing(true),
  {
    name: 'a queued change aimed at a lookup the restore lost waits until that lookup has been offered back',
    signedIn: true,
    bound: 1,
    restores: true,
    setup: lostThenHidden,
    threads: (world) => [['A', () => world.sync()]],
    async expect({ world, vault }) {
      check(liveIn(vault, world.prepared[1]!)?.hidden === true, 'the hide the user queued for L2 is not on the server');
    },
  },
  changeWhilePullingAgain(false),
  changeWhilePullingAgain(true),
];

function returnKeepsFailing(faults: boolean): Scenario {
  return {
    name: `a returned row that keeps failing does not block the change queue for good (${faults ? 'with' : 'without'} faults)`,
    signedIn: true,
    bound: 1, heavy: faults, faults,
    restores: true,
    rounds: 8,
    async setup(world) {
      await onDevice(world, async (meng) => {
        const l1 = await prepare(world, meng, capture('ran'), 'server');
        const backup = snap();
        world.poisonImport.add(await prepare(world, meng, capture('walked'), 'server'));
        rewind(backup);
        await offline(world, () => meng.change([hide(l1, true)]));
      });
    },
    threads: (world) => [['A', async () => {
      for (let round = 0; round < 6; round++) await world.sync();
    }]],
    async expect({ world, vault }) {
      check(liveIn(vault, world.prepared[0]!)?.hidden === true, 'the change behind a row that could not be returned never reached the server');
    },
  };
}
function changeWhilePullingAgain(faults: boolean): Scenario {
  return {
    name: `the same queued change still waits when the user makes another change while the device is pulling again (${faults ? 'with' : 'without'} faults)`,
    signedIn: true,
    bound: 1, heavy: faults, faults,
    restores: true,
    setup: lostThenHidden,
    threads: (world) => [['A', () => world.sync()], ['C', () => world.change([hide(world.prepared[0]!, true)])]],
    async expect({ world, vault }) {
      check(liveIn(vault, world.prepared[1]!)?.hidden === true, 'the hide the user queued for L2 is not on the server');
    },
  };
}
async function lostThenHidden(world: World): Promise<void> {
  await onDevice(world, async (meng) => {
    await prepare(world, meng, capture('ran'), 'server');
    const backup = snap();
    const l2 = await prepare(world, meng, capture('walked'), 'server');
    rewind(backup);
    await offline(world, () => meng.change([hide(l2, true)]));
  });
}

const timings = { snapshot: [] as number[], restore: [] as number[] };
function snap(): string {
  const at = performance.now();
  const path = server.snapshot();
  timings.snapshot.push(performance.now() - at);
  return path;
}
function rewind(backup: string, last = true): void {
  const at = performance.now();
  server.restore(backup);
  timings.restore.push(performance.now() - at);
  if (last) rmSync(backup, { force: true });
}
async function onDevice(world: World, body: (meng: Meng) => Promise<void>): Promise<void> {
  const dev = freeDevice(world, T0);
  try {
    await body(dev.meng);
  } finally {
    dev.opened()?.close();
  }
}
async function otherDevice(world: World, body: (meng: Meng) => Promise<void>): Promise<void> {
  const other = freeDevice(world, T0, newFactory(), fakeAuthDriver({ fetch: server.fetch, as: world.auth.as }));
  try {
    if ((await other.meng.account.signIn()).status !== 'signed_in') throw new HarnessError('the other device did not sign in');
    await body(other.meng);
  } finally {
    other.opened()?.close();
  }
}
async function savedElsewhere(meng: Meng, made: Capture): Promise<LookupId> {
  const last = (await collect(meng.lookup(made))).at(-1);
  if (last?.type !== 'settled' || last.item.answer === null) throw new HarnessError(`the other device's lookup of "${made.text}" ended with ${JSON.stringify(last)}`);
  await meng.sync();
  return made.id;
}
async function unsent(world: World, meng: Meng, made: Capture): Promise<LookupId> {
  const { byok } = world.prefs;
  world.prefs = { ...world.prefs, byok: [] };
  try {
    const last = (await offline(world, () => collect(meng.lookup(made)))).at(-1);
    if (last?.type !== 'settled' || last.item.at !== 'device' || last.item.draft !== 'open') throw new HarnessError(`the offline quota lookup of "${made.text}" ended with ${JSON.stringify(last)}`);
  } finally {
    world.prefs = { ...world.prefs, byok };
  }
  world.prepared.push(made.id);
  return made.id;
}
async function nextAccount(world: World): Promise<void> {
  world.auth.as = hintOf(world, 1);
  await world.signIn();
}
function checkNotCarried(world: World, ids: readonly LookupId[]): void {
  const y = world.users[1];
  if (y === undefined) return;
  const vault = vaultOf(y);
  for (const id of ids) check(!vault.has(id), `lookup ${id} of X reached the vault of Y`);
}
async function checkKept(world: World, id: LookupId): Promise<void> {
  check((await world.drafts()).has(id) || anyVault(world).has(id), `kept draft ${id} is neither on the device nor in any account`);
}
async function offline<T>(world: World, body: () => Promise<T>): Promise<T> {
  world.offline = true;
  try {
    return await body();
  } finally {
    world.offline = false;
  }
}
async function applied(meng: Meng, body: ChangeBody): Promise<void> {
  const made = await meng.change([body]);
  if (made.results[0]?.status !== 'applied') throw new HarnessError(`the setup change ${body.kind} was ${JSON.stringify(made.results[0])}`);
}
const generations = async (world: World): Promise<number> => replicaMeta(await world.dump())?.gen ?? 0;
const liveIn = (vault: Map<LookupId, LookupEntity>, id: LookupId): Extract<LookupEntity, { type: 'lookup' }>['value'] | undefined => {
  const entity = vault.get(id);
  return entity?.type === 'lookup' ? entity.value : undefined;
};

async function exportAll(world: World): Promise<void> {
  const store = await world.connect();
  const ids: LookupId[] = [];
  let cursor: string | null = null;
  do {
    const page = await store.reads.exportPage(cursor, 1);
    for (const entity of page.entities) if (entity.type === 'lookup') ids.push(entity.value.id);
    cursor = page.next;
  } while (cursor !== null);
  world.exported = ids;
}
async function prepare(world: World, meng: Meng, made: Capture, at: 'device' | 'server'): Promise<LookupId> {
  const last = (await collect(meng.lookup(made))).at(-1);
  if (last?.type !== 'settled' || last.item.answer === null) throw new HarnessError(`the setup lookup of "${made.text}" ended with ${JSON.stringify(last)}`);
  if (at === 'server') await meng.sync();
  const dump = await world.dump();
  if (at === 'server' ? !replicaIn(dump).has(made.id) : !draftsIn(dump).has(made.id)) throw new HarnessError(`the setup lookup of "${made.text}" is not on the ${at}`);
  world.prepared.push(made.id);
  return made.id;
}
const HOST = 'mail.example';
const rule = (ignored: boolean): ChangeBody => ({ kind: 'ignore.rule', scope: 'host', value: HOST, subdomains: false, ignored });
const hide = (lookupId: LookupId, hidden: boolean): ChangeBody => ({ kind: 'lookup.hidden', lookupId, hidden });
const erase = (lookupId: LookupId): ChangeBody => ({ kind: 'lookup.erase', lookupId });
const RUNNING = lemmaKey('running');
const lemma = (lookupId: LookupId): ChangeBody => ({ kind: 'lookup.lemma', lookupId, lemma: RUNNING });
async function ruleIn(world: World): Promise<boolean | null> {
  const user = sessionIn(await world.dump())?.user;
  if (user === undefined) return null;
  const held = server.store.read.changedSince(user, 0 as Rev, 10_000).entities.find((entity) => entity.type === 'ignore' && entity.value.scope === 'host' && entity.value.value === HOST);
  return held?.type === 'ignore' ? held.value.ignored : null;
}

const started = performance.now();
let runs = 0;
let faulted = 0;
let crashed = 0;
let violations = 0;
for (const scenario of SCENARIOS) {
  if ((scenario.heavy === true && args.quick) || (args.only !== undefined && !args.only.some((part) => scenario.name.includes(part)))) continue;
  const at = performance.now();
  const stats = await explore(scenario);
  runs += stats.runs;
  faulted += stats.faulted;
  crashed += stats.crashed;
  violations += stats.violations.length;
  console.log(`${stats.violations.length === 0 ? 'PASS' : 'FAIL'}  ${String(stats.runs).padStart(7)} runs  ${((performance.now() - at) / 1000).toFixed(1).padStart(6)} s  ${scenario.name}`);
  for (const violation of stats.violations.slice(0, 3)) console.log(`        ${violation}`);
  if (stats.violations.length > 3) console.log(`        and ${stats.violations.length - 3} more`);
}
const mean = (xs: number[]): string => (xs.length === 0 ? '-' : (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1));
if (timings.snapshot.length > 0) {
  const pairs = timings.snapshot.map((ms, i) => ms + (timings.restore[i] ?? 0));
  console.log(`snapshot+restore ms: first 20 ${mean(pairs.slice(0, 20))}, pairs 2000-2019 ${mean(pairs.slice(1999, 2019))}, last 20 ${mean(pairs.slice(-20))} (${pairs.length} snapshots, ${timings.restore.length} restores)`);
}
console.log(`${runs} runs (${crashed} with a crash, ${faulted} with a fault), ${violations} violations, ${((performance.now() - started) / 1000).toFixed(1)} s`);
server.close();
process.exit(violations > 0 ? 1 : 0);
