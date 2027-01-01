import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach } from 'node:test';
import type { Gate, LookupDeps, StreamEnd, Store, Tx, Vault, VaultTx } from '@meng/core';
import { closeGate, createVault, openGate } from '@meng/core';
import type { Account, AccountsTx } from '@meng/core/accounts';
import { quotaKeyOf } from '@meng/core/accounts';
import type { LedgerTx } from '@meng/core/billing';
import type {
  Answer, Capture, Change, ChangeBody, ContractId, DraftResult, Entity, EntityFamily, FundKey, GuestId, LedgerEntry, LoggedChange, LookupDraft, LookupId, LookupOutcome,
  PageRef, ProviderId, QuotaConfig, Rev, Session, Timestamp, TokenUsage, UserId,
} from '@meng/domain';
import { DIGEST_MODULUS, entityBytes, entityStamp, lemmaKey, newChangeId, newLookupId, refOf, revOf } from '@meng/domain';
import { openSqliteStore } from '@meng/store-sqlite';

export const T0 = Date.UTC(2026, 10, 22, 10, 0, 0) as Timestamp;
export const DAY_MS = 86_400_000;
export const END_OF_TIME = Number.MAX_SAFE_INTEGER as Timestamp;
export const QUOTA: QuotaConfig = { guestLifetime: 2, anonymousPoolPerDay: 5, personalPerDay: 3, projectPerMonth: 8, weights: { word: 1, passage: 3 } };
export const MODEL = { provider: 'anthropic' as ProviderId, model: 'claude-haiku-5-5' };
export const KNOWN_MODELS: ReadonlySet<string> = new Set([MODEL.model]);
export const priceOf = ({ usage }: { usage: TokenUsage }): number => usage.input + 5 * usage.output;
export const USAGE: TokenUsage = { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 };
export const WORD_RAW = 'Nghĩa: chạy\nTừ gốc: run\nGiải thích: "ran" là quá khứ của "run".\nDịch câu: Con chó chạy về nhà.';

export interface Server {
  readonly store: Store;
  readonly file: string;
  readonly deps: LookupDeps;
  now: Timestamp;
  aiCalls: number;
  signUp(subject: string): Session;
  close(): void;
}
interface Recorded { ids: Set<LookupId>; keys: Map<string, FundKey>; owners: Set<UserId>; logged: Map<UserId, LoggedChange[]>; raws: Map<UserId, Map<LookupId, string | null>> }
interface Pending { logged: Array<[UserId, LoggedChange]>; raws: Array<[UserId, LookupId, string | null]>; deleted: UserId[] }

const open = new Set<{ server: Server; recorded: Recorded; check: () => void }>();
let checked = 0;
let failures = 0;

export function openServer(options: { quota?: QuotaConfig | null; vaultBytes?: number; lookupsKept?: number; file?: string; held?: LookupDeps['held'] } = {}): Server {
  const dir = options.file === undefined ? mkdtempSync(join(tmpdir(), 'meng-core-')) : null;
  const file = options.file ?? join(dir ?? '', 'meng.sqlite');
  const inner = openSqliteStore(file);
  const recorded: Recorded = { ids: new Set(), keys: new Map(), owners: new Set(), logged: new Map(), raws: new Map() };
  const store = recording(inner, recorded);
  const server: Server = {
    store, file, now: T0, aiCalls: 0,
    deps: {
      store, clock: { now: () => server.now }, quota: options.quota === undefined ? QUOTA : options.quota, vaultBytes: options.vaultBytes ?? 1 << 30, lookupsKept: options.lookupsKept,
      explain: null, model: MODEL, price: priceOf, knownModels: KNOWN_MODELS, held: options.held,
    },
    signUp(subject) {
      const account = signUp(store, subject);
      return { principal: { kind: 'user', user: account.user, quota: account.quota }, client: 'extension', actor: { kind: 'user', client: 'extension' }, grant: null };
    },
    close() {
      if (!open.has(entry)) return;
      open.delete(entry);
      try {
        entry.check();
        checked++;
      } catch (error) {
        failures++;
        throw error;
      } finally {
        inner.close();
        if (dir !== null) rmSync(dir, { recursive: true, force: true });
      }
    },
  };
  const entry = { server, recorded, check: () => { countersMatchLedger(inner, recorded); vaultsMatchRows(inner, recorded); } };
  open.add(entry);
  return server;
}

afterEach(() => {
  for (const { server } of [...open]) server.close();
});
after(() => {
  if (checked > 0 && failures === 0) console.log('counters match ledger');
});

function signUp(store: Store, subject: string): Account {
  return store.write((tx) => {
    const identity = { provider: 'google', subject } as const;
    return tx.accounts.findOrCreateUser(identity, quotaKeyOf(tx.accounts.quotaSalt(), identity), null);
  });
}
export const guest = (id: string): Session => ({ principal: { kind: 'guest', guest: id as GuestId }, client: 'extension', actor: { kind: 'user', client: 'extension' }, grant: null });
export const userOf = (session: Session): UserId => {
  assert.ok(session.principal.kind === 'user');
  return session.principal.user;
};
export const personal = (session: Session, day = '2026-11-22'): FundKey => {
  assert.ok(session.principal.kind === 'user');
  return { owner: `q_${session.principal.quota}`, period: day };
};
export const lifetime = (session: Session): FundKey => {
  assert.ok(session.principal.kind === 'guest');
  return { owner: `g_${session.principal.guest}`, period: 'lifetime' };
};
export const pool = (day = '2026-11-22'): FundKey => ({ owner: 'pool', period: day });
export const project = (month = '2026-11'): FundKey => ({ owner: 'project', period: month });

let clockTick = 0;
export function capture(text = 'ran', sentence = 'The dog ran home.', page: PageRef = { kind: 'web', url: 'https://example.com/a', title: 'A' }): Capture {
  const at = (T0 + clockTick++) as Timestamp;
  return { id: newLookupId(at), text, context: { sentence, paragraph: sentence, before: '', after: '' }, page, anchor: { exact: text, prefix: '', suffix: '' }, capturedAt: at };
}
export const answered = (raw = WORD_RAW, contract: ContractId = 'word@1', usage: TokenUsage = USAGE): StreamEnd =>
  ({ kind: 'end', event: { type: 'end', raw, contract, usage, stop: 'complete' } });
export const failed = (sent: boolean, code = 'provider_unavailable'): StreamEnd => ({ kind: 'failed', error: { code, message: code }, sent });

export const vaultFor = (server: Server, session: Session): Vault =>
  createVault(server.store, { owner: userOf(session), actor: session.actor }, server.deps.clock, server.deps);

export function gate(server: Server, session: Session, source: Capture, force = false, save = true): Gate {
  return server.store.write((tx) => openGate(tx, server.deps, session, source, { force, save }, server.now));
}
export function close(server: Server, session: Session, source: Capture, hold: LedgerEntry, end: StreamEnd): LookupOutcome {
  return server.store.write((tx) => closeGate(tx, server.deps, source, { hold, held: null, saver: session.principal.kind === 'user' ? session.principal.user : null }, end, server.now));
}
export function call(server: Server, session: Session, source: Capture, end: StreamEnd = answered(), force = false): { gate: Gate; outcome: LookupOutcome | null } {
  const opened = gate(server, session, source, force);
  if (opened.kind !== 'reserved') return { gate: opened, outcome: null };
  server.aiCalls++;
  return { gate: opened, outcome: close(server, session, source, opened.hold, end) };
}
export function hold(opened: Gate | undefined): LedgerEntry {
  assert.ok(opened?.kind === 'reserved', JSON.stringify(opened));
  return opened.hold;
}

export const wordAnswer = (meaning = 'chạy', lemma: string | null = 'run'): Answer =>
  ({ kind: 'word', contract: 'word@1', meaning, lemma: lemma === null ? null : lemmaKey(lemma), sections: [] });
export function draft(source: Capture, kind: 'explained' | 'reused' | 'none', extra: { raw?: string; from?: LookupId; answer?: Answer; model?: string } = {}): LookupDraft {
  const results: Record<typeof kind, DraftResult> = {
    explained: {
      kind: 'explained', raw: extra.raw ?? WORD_RAW, contract: 'word@1', answer: { kind: 'unparsed', contract: 'word@1', raw: 'what the device parsed' },
      receipt: { payer: 'byok', provider: 'openai', model: extra.model ?? 'gpt-x', usage: USAGE, costMicroUsd: 1 },
    },
    reused: { kind: 'reused', from: extra.from ?? source.id, answer: extra.answer ?? wordAnswer() },
    none: { kind: 'none', aiError: null },
  };
  return { capture: source, result: results[kind] };
}

export const change = (body: ChangeBody): Change => ({ id: newChangeId(T0), at: T0, ...body });

export function entry(server: Server, id: LookupId): LedgerEntry | null {
  return server.store.write((tx) => tx.ledger.entry(id));
}
export function used(server: Server, key: FundKey): number {
  return server.store.write((tx) => tx.ledger.used(key));
}
export function funds(server: Server): Record<string, number> {
  const entry = [...open].find((candidate) => candidate.server === server);
  assert.ok(entry !== undefined, 'the server is closed');
  return server.store.write((tx) => Object.fromEntries([...entry.recorded.keys].map(([name, key]) => [name, tx.ledger.used(key)])));
}
export function contentOf(server: Server, session: Session): { entities: Entity[]; bytes: number; head: ReturnType<VaultTx['head']> } {
  const owner = userOf(session);
  const entities = entitiesOf(server.store, owner);
  return server.store.write((tx) => ({ entities, bytes: tx.vault(owner).bytes(), head: tx.vault(owner).head() }));
}
export const lookupIn = (entities: Entity[], id: LookupId): Entity | undefined =>
  entities.find((entity) => (entity.type === 'lookup' || entity.type === 'lookup.erased') && entity.value.id === id);

function recording(inner: Store, recorded: Recorded): Store {
  return {
    read: inner.read,
    close: () => inner.close(),
    write: (work) => {
      const pending: Pending = { logged: [], raws: [], deleted: [] };
      const result = inner.write((tx) => work(wrapTx(tx, recorded, pending)));
      for (const [owner, change] of pending.logged) recorded.logged.set(owner, [...(recorded.logged.get(owner) ?? []), change]);
      for (const [owner, id, raw] of pending.raws) recorded.raws.set(owner, (recorded.raws.get(owner) ?? new Map()).set(id, raw));
      for (const owner of pending.deleted) {
        recorded.logged.delete(owner);
        recorded.raws.delete(owner);
      }
      return result;
    },
  };
}
function wrapTx(tx: Tx, recorded: Recorded, pending: Pending): Tx {
  let page: LedgerEntry[] = [];
  const ledger: LedgerTx = {
    ...tx.ledger,
    insert(entry) { recorded.ids.add(entry.lookupId); tx.ledger.insert(entry); },
    add(key, delta) { recorded.keys.set(`${key.owner}|${key.period}`, key); tx.ledger.add(key, delta); },
    reserved(olderThan) {
      for (const row of page) assert.notEqual(tx.ledger.entry(row.lookupId)?.outcome, 'reserved', `row ${row.lookupId} of the last reserved page is still reserved`);
      page = tx.ledger.reserved(olderThan);
      return page;
    },
  };
  const accounts: AccountsTx = {
    ...tx.accounts,
    findOrCreateUser(identity, quota, email) { const account = tx.accounts.findOrCreateUser(identity, quota, email); recorded.owners.add(account.user); return account; },
    deleteUser(user) { tx.accounts.deleteUser(user); pending.deleted.push(user); },
  };
  return {
    ledger, accounts, reports: tx.reports, activity: tx.activity, held: tx.held, groups: tx.groups,
    vault(owner) {
      recorded.owners.add(owner);
      const vault = tx.vault(owner);
      return {
        ...vault,
        log(change) { vault.log(change); pending.logged.push([owner, change]); },
        putLookup(lookup, index) { vault.putLookup(lookup, index); pending.raws.push([owner, lookup.id, index.raw]); },
      };
    },
  };
}

function countersByDesignTable({ receipt: { payer, costMicroUsd }, principal, day, units, group }: LedgerEntry): Array<{ key: FundKey; amount: number }> {
  const month = day.slice(0, 7);
  if (payer === 'byok') return [];
  if (payer === 'held_key') {
    assert.ok(principal.kind === 'user', 'only a signed-in user has a held key');
    assert.equal(units, 0, 'a held key spends nothing of Meng');
    return [{ key: { owner: `h_${principal.quota}`, period: day }, amount: 1 }, { key: { owner: `h_${principal.quota}`, period: month }, amount: costMicroUsd ?? 0 }];
  }
  if (payer === 'group_key') {
    assert.ok(principal.kind === 'user' && group !== undefined, 'only a signed-in user is in a group, and the row names it');
    assert.equal(units, 0, 'a group key spends nothing of Meng');
    return [
      { key: { owner: `h_${group.lead}`, period: day }, amount: 1 }, { key: { owner: `h_${group.lead}`, period: month }, amount: costMicroUsd ?? 0 },
      { key: { owner: `n_${group.id}`, period: day }, amount: 1 }, { key: { owner: `n_${group.id}:${principal.quota}`, period: day }, amount: 1 },
    ];
  }
  const keys: FundKey[] = [];
  if (payer === 'personal_quota' && principal.kind === 'user') keys.push({ owner: `q_${principal.quota}`, period: day });
  if (payer === 'anonymous_pool' && principal.kind === 'guest') keys.push({ owner: `g_${principal.guest}`, period: 'lifetime' });
  if (payer === 'anonymous_pool') keys.push({ owner: 'pool', period: day });
  keys.push({ owner: 'project', period: month });
  return keys.map((key) => ({ key, amount: units }));
}
function countersMatchLedger(store: Store, recorded: Recorded): void {
  store.write((tx) => {
    const sums = new Map<string, { key: FundKey; units: number }>();
    const add = (key: FundKey, units: number): void => {
      const name = `${key.owner}|${key.period}`;
      sums.set(name, { key, units: (sums.get(name)?.units ?? 0) + units });
    };
    const rows = [...recorded.ids].map((id) => tx.ledger.entry(id)).filter((row) => row !== null);
    for (const row of rows) for (const { key, amount } of countersByDesignTable(row)) add(key, amount);
    for (const row of tx.ledger.reserved(END_OF_TIME)) assert.ok(recorded.ids.has(row.lookupId), `reserved row ${row.lookupId} was not written by core`);
    for (const [name, key] of recorded.keys) if (!sums.has(name)) sums.set(name, { key, units: 0 });
    for (const [name, { key, units }] of sums) assert.equal(tx.ledger.used(key), units, `counter ${name} against the ledger`);
    for (const row of rows.filter((candidate) => candidate.receipt.payer !== 'byok')) {
      const own = row.principal.kind === 'user' ? `q_${row.principal.quota}|${row.day}` : `g_${row.principal.guest}|lifetime`;
      assert.equal(store.read.funds(row.principal, QUOTA, row.at)[0]?.used, sums.get(own)?.units ?? 0, `funds read for ${own}`);
      assert.equal(store.read.budget(QUOTA, row.at).used, sums.get(`project|${row.day.slice(0, 7)}`)?.units ?? 0, 'budget read');
    }
  });
}
function vaultsMatchRows(store: Store, recorded: Recorded): void {
  for (const owner of recorded.owners) {
    if (store.read.account(owner) === null) continue;
    const entities = entitiesOf(store, owner);
    store.write((tx) => {
      const vault = tx.vault(owner);
      const head = vault.head();
      const digests = new Map<EntityFamily, number>();
      for (const entity of entities) {
        const { family } = refOf(entity);
        digests.set(family, ((digests.get(family) ?? 0) + entityStamp(refOf(entity), revOf(entity))) % DIGEST_MODULUS);
      }
      for (const family of ['lookup', 'word', 'dictionary', 'ignore'] as const) {
        assert.equal(head.digests[family] ?? 0, digests.get(family) ?? 0, `fingerprint of ${family} for ${owner}`);
      }
      assert.equal(head.rev, Math.max(0, ...entities.map(revOf)), `head rev of ${owner}`);
      const logged = recorded.logged.get(owner) ?? [];
      for (const change of logged) assert.ok(vault.hasChange(change.id));
      const raws = recorded.raws.get(owner);
      const rawBytes = (entity: Entity): number => Buffer.byteLength((entity.type === 'lookup' ? raws?.get(entity.value.id) : null) ?? '');
      const bytes = entities.reduce((sum, entity) => sum + entityBytes(entity) + rawBytes(entity), 0) + logged.reduce((sum, change) => sum + entityBytes(change), 0);
      assert.equal(vault.bytes(), bytes, `size of ${owner}`);
    });
  }
}
function entitiesOf(store: Store, owner: UserId): Entity[] {
  const entities: Entity[] = [];
  let after = 0;
  for (;;) {
    const page = store.read.changedSince(owner, after as Rev, 500).entities;
    const last = page.at(-1);
    if (last === undefined) return entities;
    entities.push(...page);
    after = revOf(last);
  }
}
