import type {
  Actor, AppendResult, Change, ChangeResult, ChangeScope, DraftVerdict, Entity, ErasedLookup, ErrorCode, ImportEntity, ImportResult, LoggedChange, Lookup,
  LookupDraft, MengError, PushDraftsResult, QuotaConfig, Receipt, Rev, SyncCursor, SyncPage, Timestamp, Unstamped, UserId,
} from '@meng/domain';
import { assignLemma, captureOf, decideRecall, deriveKeys, entityBytes, mergeImported, reduceChange, revOf } from '@meng/domain';
import { parseAnswer } from '@meng/prompt';
import { STALE_AFTER_MS, closeStale, dayOf, recordByok } from './billing.ts';
import type { Reads, Store, Tx, VaultTx } from './store.ts';

export interface Clock { now(): Timestamp }
export interface VaultSession { owner: UserId; actor: Actor }
export interface VaultRules {
  quota: QuotaConfig | null; vaultBytes: number;
  /** How many lookups a vault keeps: past it, a write erases the oldest. Absent or 0 keeps every lookup. */
  lookupsKept?: number;
  price(receipt: Pick<Receipt, 'provider' | 'model' | 'usage'>): number | null;
  knownModels: ReadonlySet<string>;
}

export interface Vault {
  commitDrafts(drafts: LookupDraft[]): PushDraftsResult;
  append(changes: Change[]): AppendResult;
  importEntities(entities: ImportEntity[]): ImportResult;
}
export function createVault(store: Store, session: VaultSession, clock: Clock, rules: VaultRules): Vault {
  return {
    commitDrafts(drafts) {
      return store.write((tx): PushDraftsResult => {
        const now = clock.now();
        const pushed: PushDraftsResult = { verdicts: [], entities: [] };
        for (const draft of [...drafts].sort((a, b) => (a.capture.id < b.capture.id ? -1 : a.capture.id > b.capture.id ? 1 : 0))) {
          const { verdict, entities } = commitDraft(tx, session.owner, draft, rules, now);
          pushed.verdicts.push(verdict);
          pushed.entities.push(...entities);
        }
        return pushed;
      });
    },
    append(changes) {
      return store.write((tx): AppendResult => {
        const vault = tx.vault(session.owner);
        const now = clock.now();
        const appended: AppendResult = { results: [], entities: [] };
        for (const change of changes) {
          const { result, entities } = appendChange(vault, change, session.actor, rules, now);
          appended.results.push(result);
          appended.entities.push(...entities);
        }
        return appended;
      });
    },
    importEntities(entities) {
      return store.write((tx): ImportResult => {
        const vault = tx.vault(session.owner);
        const now = clock.now();
        const imported: ImportResult = { added: 0, rejected: [], entities: [] };
        entities.forEach((incoming, index) => {
          const merged = importEntity(vault, incoming, rules, now);
          if (merged.status === 'rejected') {
            imported.rejected.push({ index, code: merged.code });
            return;
          }
          if (merged.status === 'added') imported.added++;
          imported.entities.push(...merged.entities);
        });
        trimLookups(vault, rules, now);
        return imported;
      });
    },
  };
}

function appendChange(vault: VaultTx, change: Change, actor: Actor, rules: VaultRules, now: Timestamp): { result: ChangeResult; entities: Entity[] } {
  const { id } = change;
  if (vault.hasChange(id)) return { result: { id, status: 'duplicate' }, entities: [] };
  const reduced = reduceChange(scopeOf(vault, change), change);
  if (reduced.status === 'rejected') return { result: { id, status: 'rejected', code: reduced.code }, entities: [] };
  const written = stamped(vault, reduced.put, now);
  const logged: LoggedChange = { ...change, actor };
  if (change.kind !== 'lookup.erase' && !fits(vault, rules, growthOf(vault, written) + entityBytes(logged))) {
    return { result: { id, status: 'rejected', code: 'vault_full' }, entities: [] };
  }
  for (const entity of written) write(vault, entity, (lookup) => vault.assignLookup(lookup.id, { lemma: lookup.lemma, hidden: lookup.hidden }, lookup.rev));
  vault.log(logged);
  return { result: { id, status: 'applied' }, entities: written };
}
function scopeOf(vault: VaultTx, change: Change): ChangeScope {
  switch (change.kind) {
    case 'word.status': return { word: vault.word(change.lemma), lookup: null, rule: null };
    case 'lookup.lemma': return { word: vault.word(change.lemma), lookup: vault.lookup(change.lookupId), rule: null };
    case 'lookup.hidden':
    case 'lookup.erase': return { word: null, lookup: vault.lookup(change.lookupId), rule: null };
    case 'ignore.rule': return { word: null, lookup: null, rule: vault.ignoreRule(change.scope, change.value) };
  }
}

function importEntity(vault: VaultTx, incoming: ImportEntity, rules: VaultRules, now: Timestamp):
  { status: 'added' | 'kept'; entities: Entity[] } | { status: 'rejected'; code: ErrorCode } {
  const existing = entityAt(vault, incoming);
  const merged = mergeImported(existing, incoming, now);
  if (merged.status === 'rejected') return merged;
  if (merged.status === 'kept') return { status: 'kept', entities: existing === null ? [] : [existing] };
  const puts = [merged.entity];
  if (merged.entity.type === 'lookup' && merged.entity.value.mode === 'word') {
    const learning: ImportEntity = { type: 'word', value: { lemma: merged.entity.value.lemma, status: 'learning' } };
    const word = mergeImported(entityAt(vault, learning), learning, now);
    if (word.status === 'put') puts.push(word.entity);
  }
  const written = stamped(vault, puts, now);
  if (!fits(vault, rules, growthOf(vault, written))) return { status: 'rejected', code: 'vault_full' };
  for (const entity of written) write(vault, entity, (lookup) => vault.putLookup(lookup, { keys: deriveKeys(captureOf(lookup)), raw: null, keptAt: keptAtOf(lookup.capturedAt, now) }));
  return { status: 'added', entities: written };
}

function stamped(vault: VaultTx, puts: Unstamped[], now: Timestamp): Entity[] {
  const first = vault.nextRev(now);
  return puts.map((entity, i) => stamp(entity, (first + i) as Rev));
}
function stamp(entity: Unstamped, rev: Rev): Entity {
  switch (entity.type) {
    case 'lookup': return { type: 'lookup', value: { ...entity.value, rev } };
    case 'lookup.erased': return { type: 'lookup.erased', value: { ...entity.value, rev } };
    case 'word': return { type: 'word', value: { ...entity.value, rev } };
    case 'dictionary': return { type: 'dictionary', value: { ...entity.value, rev } };
    case 'ignore': return { type: 'ignore', value: { ...entity.value, rev } };
  }
}
function entityAt(vault: VaultTx, entity: Entity | ImportEntity): Entity | null {
  switch (entity.type) {
    case 'lookup':
    case 'lookup.erased': {
      const row = vault.lookup(entity.value.id);
      return row === null ? null : lookupEntity(row);
    }
    case 'word': {
      const word = vault.word(entity.value.lemma);
      return word === null ? null : { type: 'word', value: word };
    }
    case 'dictionary': {
      const entry = vault.dictionary(entity.value.wordKey);
      return entry === null ? null : { type: 'dictionary', value: entry };
    }
    case 'ignore': {
      const rule = vault.ignoreRule(entity.value.scope, entity.value.value);
      return rule === null ? null : { type: 'ignore', value: rule };
    }
  }
}
function growthOf(vault: VaultTx, written: Entity[], raw: string | null = null): number {
  return written.reduce((sum, entity) => {
    const before = entityAt(vault, entity);
    return sum + entityBytes(entity, entity.type === 'lookup' ? raw : null) - (before === null ? 0 : entityBytes(before));
  }, 0);
}
function write(vault: VaultTx, entity: Entity, putLookup: (lookup: Lookup) => void): void {
  switch (entity.type) {
    case 'lookup': return putLookup(entity.value);
    case 'lookup.erased': return vault.eraseLookup(entity.value);
    case 'word': return vault.putWord(entity.value);
    case 'dictionary': return vault.putDictionary(entity.value);
    case 'ignore': return vault.putIgnoreRule(entity.value);
  }
}

/** `witnessed`: the lookup runs in this request (`runLookup`), so it was made now, whatever the device clock says. A draft pushed later
 *  was made at its `capturedAt`, never after it reached the server. */
export function commitDraft(tx: Tx, owner: UserId, draft: LookupDraft, rules: VaultRules, now: Timestamp, witnessed = false): { verdict: DraftVerdict; entities: Entity[] } {
  const account = tx.accounts.account(owner);
  if (account === null) throw new Error(`no account ${owner}`);
  const vault = tx.vault(owner);
  const { capture, result } = draft;
  const { id } = capture;
  const saved = vault.lookup(id);
  if (saved !== null) return { verdict: { id, status: 'saved' }, entities: [lookupEntity(saved)] };

  closeStale(tx.ledger, (now - STALE_AFTER_MS) as Timestamp);
  const row = tx.ledger.entry(id);
  if (row?.outcome === 'reserved') return { verdict: { id, status: 'in_progress' }, entities: [] };

  const keys = deriveKeys(capture);
  const related = vault.related(keys);
  if (result.kind === 'none') {
    const recall = decideRecall(related, keys, { force: false, aiAvailable: true });
    if (recall.kind === 'replay') {
      const old = vault.lookup(recall.id);
      return { verdict: { id, status: 'replayed', by: recall.id }, entities: old === null ? [] : [lookupEntity(old)] };
    }
  }

  const answer = result.kind === 'explained' ? parseAnswer(result.raw, result.contract) : result.kind === 'reused' ? result.answer : null;
  const byok = row === null && result.kind === 'explained' ? byokReceipt(result.receipt, rules) : null;
  const facts = {
    id, capturedAt: capture.capturedAt, committedAt: now, text: capture.text, context: capture.context, page: capture.page, anchor: capture.anchor,
    answer, aiError: result.kind === 'none' ? result.aiError : null, receipt: row?.receipt ?? byok, reusedFrom: result.kind === 'reused' ? result.from : null,
    hidden: false,
  };
  const lemma = keys.mode === 'word' ? assignLemma(keys.wordKey, answer, related) : null;
  const lookup: Unstamped = lemma === null
    ? { type: 'lookup', value: { ...facts, mode: 'passage', lemma: null } }
    : { type: 'lookup', value: { ...facts, mode: 'word', lemma } };
  const written = stamped(vault, lemma !== null && vault.word(lemma) === null ? [{ type: 'word', value: { lemma, status: 'learning' } }, lookup] : [lookup], now);
  const raw = result.kind === 'explained' ? result.raw : null;
  if (!fits(vault, rules, growthOf(vault, written, raw))) return { verdict: { id, status: 'rejected', code: 'vault_full' }, entities: [] };

  if (byok !== null && result.kind === 'explained') {
    recordByok(tx.ledger, {
      lookupId: id, at: now, day: dayOf(now), principal: { kind: 'user', quota: account.quota }, receipt: byok, contract: result.contract, outcome: 'completed', units: 0,
    }, rules.knownModels);
  }
  const keptAt = witnessed ? now : keptAtOf(capture.capturedAt, now);
  for (const entity of written) write(vault, entity, (value) => vault.putLookup(value, { keys, raw, keptAt }));
  trimLookups(vault, rules, now);
  return { verdict: { id, status: 'saved' }, entities: written };
}

/** A device clock ahead of the server cannot place a lookup after the moment it arrived. */
const keptAtOf = (capturedAt: Timestamp, now: Timestamp): Timestamp => Math.min(capturedAt, now) as Timestamp;
/** More than `BATCH.entities`, so one import request is trimmed in its own write. A vault far over the cap shrinks over several writes. */
export const TRIM_PER_WRITE = 500;
/** Erases leave tombstones, which reach every device by the pull. They are not returned with the write, whose answer names only what it was asked for. */
function trimLookups(vault: VaultTx, rules: VaultRules, now: Timestamp): void {
  const kept = rules.lookupsKept ?? 0;
  if (kept < 1) return;
  const ids = vault.lookupsBeyond(kept, TRIM_PER_WRITE);
  if (ids.length === 0) return;
  const first = vault.nextRev(now);
  ids.forEach((id, i) => vault.eraseLookup({ id, rev: (first + i) as Rev, erasedAt: now }));
}

const fits = (vault: VaultTx, rules: VaultRules, growth: number): boolean => growth <= 0 || vault.bytes() + growth <= rules.vaultBytes;
export const lookupEntity = (row: Lookup | ErasedLookup): Entity => ('erasedAt' in row ? { type: 'lookup.erased', value: row } : { type: 'lookup', value: row });
function byokReceipt(sent: Receipt, rules: VaultRules): Receipt {
  const { provider, model, usage } = sent;
  return { payer: 'byok', provider, model, usage, costMicroUsd: rules.price({ provider, model, usage }) };
}

export function pullPage(read: Reads, owner: UserId, cursor: SyncCursor | null, limit: number): SyncPage {
  const after = cursor === null ? 0 : revOfCursor(cursor);
  const { entities, head } = read.changedSince(owner, after as Rev, limit + 1);
  const page = entities.slice(0, limit);
  const last = page.at(-1);
  if (entities.length > limit && last !== undefined) return { entities: page, cursor: cursorOf(revOf(last)), more: true, head: null };
  return { entities: page, cursor: cursorOf(Math.max(head.rev, after)), more: false, head };
}
const cursorOf = (rev: number): SyncCursor => String(rev) as SyncCursor;
function revOfCursor(cursor: SyncCursor): number {
  const rev = /^(0|[1-9][0-9]*)$/.test(cursor) ? Number(cursor) : Number.NaN;
  if (!Number.isSafeInteger(rev)) {
    const error: MengError = { code: 'invalid_request', message: `invalid sync cursor ${cursor}` };
    throw error;
  }
  return rev;
}
