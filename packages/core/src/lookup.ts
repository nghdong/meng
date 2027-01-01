import type {
  Capture, ContractId, DraftResult, ErrorCode, FundKey, LedgerEntry, LedgerPrincipal, LookupEvent, LookupId, LookupKeys, LookupOutcome, MengError,
  Open, Principal, ProviderId, QuotaKey, Receipt, Session, Timestamp, UserId,
} from '@meng/domain';
import { HELD_KEY, LIFETIME, LIMITS, decideRecall, deriveKeys, sayOf } from '@meng/domain';
import type { ExplainEvent } from '@meng/prompt';
import { contractOf, parseAnswer } from '@meng/prompt';
import { STALE_AFTER_MS, STREAM_DEADLINE_MS, closeStale, dayOf, groupLimits, heldLimits, payerOf, poolLimits, release, reserve, settle } from './billing.ts';
import type { KeyGroup } from './group.ts';
import type { HeldKey, HeldLane } from './held.ts';
import { isResting } from './held.ts';
import type { Store, Tx } from './store.ts';
import type { Clock, VaultRules } from './vault.ts';
import { commitDraft, lookupEntity } from './vault.ts';

export type ExplainPort = (request: { capture: Capture; keys: LookupKeys; signal: AbortSignal; maxTokens?: number }) => AsyncIterable<ExplainEvent>;
export interface LookupDeps extends VaultRules {
  store: Store; clock: Clock;
  explain: ExplainPort | null;
  model: { provider: ProviderId; model: string };
  /** Null when this instance holds no keys, or when its operator stopped them all. */
  held?: HeldLane | null;
  /** What the network of this request may still take as a guest. Without it only the counters of the ledger hold a guest back. */
  network?: GuestAllowance;
}
/** It is asked and moved inside `Store.write`, next to the counters of the ledger, so two lookups never share the last unit. `left`: what the pool of all
 *  guests still holds today. `day`: that of the ledger row, so units given back after midnight do not come off the new day. A write that fails to commit does not
 *  undo `add`, which leaves the network with a little less until midnight, never with more. */
export interface GuestAllowance { fits(units: number, left: number): boolean; add(units: number, day: string): void }

/** `save: false`: the caller only shows the answer, so the lookup of a signed-in user reads and writes nothing of the vault, as a guest's does. */
export interface LookupOptions { force: boolean; save?: boolean }
/** The account whose vault keeps the lookup. */
const saverOf = ({ principal }: Session, { save }: Pick<LookupOptions, 'save'>): UserId | null => (principal.kind === 'user' && save !== false ? principal.user : null);

export type Gate =
  | { kind: 'settled'; outcome: Exclude<LookupOutcome, { kind: 'answered' }> }
  | { kind: 'refused'; error: MengError }
  /** `held`: the key that pays, the person's own or their lead's, when the lookup is on a held key and not on Meng's. `saver`: the account
   *  whose vault keeps the lookup, null for a guest and for a lookup that is only shown. */
  | { kind: 'reserved'; hold: LedgerEntry; keys: LookupKeys; held: HeldKey | null; saver: UserId | null };
export function openGate(tx: Tx, deps: LookupDeps, session: Session, capture: Capture, opts: LookupOptions, now: Timestamp): Gate {
  const { principal } = session;
  const keys = deriveKeys(capture);
  const saver = saverOf(session, opts);
  if (principal.kind === 'user' && tx.accounts.account(principal.user) === null) return { kind: 'refused', error: errorOf('unauthenticated') };
  if (saver !== null) {
    const vault = tx.vault(saver);
    const saved = vault.lookup(capture.id);
    if (saved !== null) return settled({ kind: 'replayed', by: capture.id, entities: [lookupEntity(saved)] });
    const recall = decideRecall(vault.related(keys), keys, { force: opts.force, aiAvailable: true });
    if (recall.kind === 'replay') {
      const old = vault.lookup(recall.id);
      return settled({ kind: 'replayed', by: recall.id, entities: old === null ? [] : [lookupEntity(old)] });
    }
    if (recall.kind === 'reuse') {
      const { verdict, entities } = commitDraft(tx, saver, { capture, result: { kind: 'reused', from: recall.from, answer: recall.answer } }, deps, now, true);
      switch (verdict.status) {
        case 'saved': return settled({ kind: 'reused', entities });
        case 'replayed': return settled({ kind: 'replayed', by: verdict.by, entities });
        case 'in_progress': return refused('in_progress');
        case 'rejected': return settled({ kind: 'unanswered', error: errorOf(verdict.code), entities: null });
      }
    }
  }

  const ran = alreadyRan(tx, capture.id, now);
  if (ran !== null) return ran;
  if (saver !== null && tx.vault(saver).bytes() + LARGEST_LOOKUP_BYTES > deps.vaultBytes) {
    return settled({ kind: 'unanswered', error: errorOf('vault_full'), entities: null });
  }

  return lookupLane(tx, deps, session, capture, { keys, saver }, null, now);
}

/** Whether the ledger has a row for this id, which then runs no second time. */
export function alreadyRan(tx: Tx, id: LookupId, now: Timestamp): { kind: 'refused'; error: MengError } | null {
  closeStale(tx.ledger, (now - STALE_AFTER_MS) as Timestamp);
  const entry = tx.ledger.entry(id);
  return entry === null ? null : refused(entry.outcome === 'reserved' ? 'in_progress' : 'already_processed');
}
/** What one call to the AI takes from the ledger: its row, and the key that pays when it is not Meng's. `unpaid`: nobody can pay for it. */
export type Lane = { kind: 'reserved'; hold: LedgerEntry; held: HeldKey | null } | { kind: 'refused'; error: MengError } | { kind: 'unpaid'; error: MengError };
/** The held key this call already tried, and what it answered. */
export interface Tried { payer: 'held_key' | 'group_key'; failed: MengError }
export interface LaneCall { id: LookupId; contract: ContractId; weight: LookupKeys['mode'] }
/** What the lookup asks of the AI. A few words to say in English take one short answer, so they weigh what a word weighs. */
const callOf = (capture: Capture, keys: LookupKeys): LaneCall =>
  ({ id: capture.id, contract: contractOf(capture, keys), weight: sayOf(capture) === 'phrase' ? 'word' : keys.mode });
/** Who pays, in order: the person's key held at Meng, the key of their group's lead, then Meng's own quota. */
export function takeLane(tx: Tx, deps: LookupDeps, { principal }: Session, { id, contract, weight }: LaneCall, after: Tried | null, now: Timestamp): Lane {
  const holdFor = (receipt: Pick<Receipt, 'payer' | 'provider' | 'model' | 'costMicroUsd'>, units: number): LedgerEntry => ({
    lookupId: id, at: now, day: dayOf(now), principal: ledgerPrincipalOf(principal),
    receipt: { ...receipt, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }, contract, outcome: 'reserved', units,
  });
  const lanes = principal.kind === 'guest' || after?.payer === 'group_key' ? [] : after === null ? [ownKey, groupKey] : [groupKey];
  for (const laneOf of lanes) {
    const lane = principal.kind === 'user' ? laneOf(tx, deps, principal.user, now) : null;
    if (lane === null) continue;
    const { held, share } = lane;
    const receipt = { provider: held.provider, model: held.model, costMicroUsd: HELD_KEY.holdMicroUsd };
    const hold: LedgerEntry = share === null ? holdFor({ ...receipt, payer: 'held_key' }, 0)
      : { ...holdFor({ ...receipt, payer: 'group_key' }, 0), group: { id: share.group.id, lead: share.lead } };
    const reserved = reserve(tx.ledger, hold, share === null ? heldLimits(held.capMicroUsd) : groupLimits(held.capMicroUsd, share.group));
    if (reserved === 'reserved') return { kind: 'reserved', hold, held };
    if (reserved === 'exists') return refused('in_progress');
  }
  const payer = payerOf(principal, deps.quota);
  if (payer === null || deps.quota === null) return { kind: 'unpaid', error: after?.failed ?? errorOf('project_quota_off') };
  const hold = holdFor({ payer, provider: deps.model.provider, model: deps.model.model, costMicroUsd: null }, deps.quota.weights[weight]);
  const network = principal.kind === 'guest' ? deps.network : undefined;
  const pool: FundKey = { owner: 'pool', period: hold.day };
  if (network?.fits(hold.units, deps.quota.anonymousPoolPerDay - tx.ledger.used(pool)) === false) return { kind: 'unpaid', error: exhaustedError(pool, now) };
  const reserved = reserve(tx.ledger, hold, poolLimits(deps.quota));
  if (reserved === 'reserved') {
    network?.add(hold.units, hold.day);
    return { kind: 'reserved', hold, held: null };
  }
  return reserved === 'exists' ? refused('in_progress') : { kind: 'unpaid', error: exhaustedError(reserved.exhausted, now) };
}
/** A lookup nobody pays for is saved without an answer, where it is saved at all. */
function lookupLane(tx: Tx, deps: LookupDeps, session: Session, capture: Capture, { keys, saver }: Pick<Reserved, 'keys' | 'saver'>, after: Tried | null, now: Timestamp): Gate {
  const lane = takeLane(tx, deps, session, callOf(capture, keys), after, now);
  if (lane.kind === 'reserved') return { ...lane, keys, saver };
  if (lane.kind === 'refused') return lane;
  const { error } = lane;
  if (saver === null || tx.accounts.account(saver) === null) return settled({ kind: 'unanswered', error, entities: null });
  const { verdict, entities } = commitDraft(tx, saver, { capture, result: { kind: 'none', aiError: error.code } }, deps, now, true);
  return settled({ kind: 'unanswered', error, entities: verdict.status === 'saved' ? entities : null });
}
interface KeyLane { held: HeldKey; share: { group: KeyGroup; lead: QuotaKey } | null }
function ownKey(tx: Tx, deps: LookupDeps, user: UserId, now: Timestamp): KeyLane | null {
  const held = usableKey(tx, deps, user, now);
  return held === null ? null : { held, share: null };
}
function groupKey(tx: Tx, deps: LookupDeps, user: UserId, now: Timestamp): KeyLane | null {
  const member = tx.groups.membership(user);
  if (member === null || member.removedAt !== null || !member.uses) return null;
  const group = tx.groups.group(member.group);
  if (group === null || group.pausedBy !== null) return null;
  const held = usableKey(tx, deps, group.lead, now);
  const lead = tx.accounts.account(group.lead);
  return held === null || lead === null ? null : { held, share: { group, lead: lead.quota } };
}
function usableKey(tx: Tx, { held }: LookupDeps, user: UserId, now: Timestamp): HeldKey | null {
  if (held === null || held === undefined) return null;
  const key = tx.held.key(user);
  return key === null || key.pausedBy !== null || isResting(key, now) || !held.takes(key) ? null : key;
}

export type LookupFailure = Extract<ExplainEvent, { type: 'failed' }>;
/** What the caller hears of a failed call. To the extension `key_rejected` names a key on the device and `provider_refused` the text that was asked, so a key
 *  of the server that is refused or out of credit is neither: the AI is not there for now. `LookupAlarm` and the page of a held key see the real cause. */
export const failureOf = ({ code, spent }: LookupFailure): MengError => errorOf(spent === true || code === 'key_rejected' ? 'provider_unavailable' : code);
/** The held key's vendor refused before it did any work, so the same call goes on with the next payer, by `takeLane`. A key the vendor calls wrong or out of
 *  money rests, since the next call would only wait for the same answer. Any other failure is this call's alone. */
export function leaveHeldLane(tx: Tx, { hold, held }: { hold: LedgerEntry; held: HeldKey }, failure: LookupFailure, now: Timestamp): Tried {
  release(tx.ledger, hold.lookupId);
  const trouble = failure.spent === true ? 'no_credit' : failure.code === 'key_rejected' ? 'key_rejected' : null;
  const current = tx.held.key(held.user);
  if (trouble !== null && current?.id === held.id) tx.held.change(current.id, { ...current, trouble, restUntil: (now + HELD_KEY.restMs) as Timestamp });
  return { payer: hold.group === undefined ? 'held_key' : 'group_key', failed: failureOf(failure) };
}

/** Each character takes at most 6 bytes in JSON (`\u` plus four digits) and at most 4 bytes of UTF-8 in the `raw` column. */
const LARGEST_LOOKUP_BYTES = 2 * 128 + 6 * (
  LIMITS.text + LIMITS.sentence + LIMITS.paragraph + 2 * LIMITS.neighbor + LIMITS.title + LIMITS.url + 3 * LIMITS.anchorContext
  + LIMITS.raw + 2 * LIMITS.lemma + LIMITS.model
) + 4 * LIMITS.raw + 4_096;

const settled = (outcome: Exclude<LookupOutcome, { kind: 'answered' }>): Gate => ({ kind: 'settled', outcome });
const refused = (code: 'in_progress' | 'already_processed'): { kind: 'refused'; error: MengError } => ({ kind: 'refused', error: errorOf(code) });
const ledgerPrincipalOf = (principal: Principal): LedgerPrincipal =>
  (principal.kind === 'guest' ? { kind: 'guest', guest: principal.guest } : { kind: 'user', quota: principal.quota });
const MESSAGES: Partial<Record<string, string>> = {
  unauthenticated: 'this account no longer exists', provider_unavailable: 'the AI provider did not answer', provider_refused: 'the AI provider refused the request',
  in_progress: 'a lookup with this id is still running', already_processed: 'a lookup with this id has already run', vault_full: 'the vault is full',
  project_quota_off: 'this server has no project key', quota_exhausted: 'your quota for today is used up',
  anonymous_limit_reached: 'the free lookups without an account are used up', budget_paused: 'the project budget for this month is used up',
};
export const errorOf = (code: Open<ErrorCode>): MengError => ({ code, message: MESSAGES[code] ?? code });
function exhaustedError(key: FundKey, now: Timestamp): MengError {
  const error = errorOf(key.owner === 'project' ? 'budget_paused' : key.owner.startsWith('q_') ? 'quota_exhausted' : 'anonymous_limit_reached');
  if (key.period === LIFETIME) return error;
  const at = new Date(now);
  const retryAt = key.owner === 'project' ? Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1) : Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1);
  return { ...error, retryAt: retryAt as Timestamp };
}

export type StreamEnd =
  | { kind: 'end'; event: Extract<ExplainEvent, { type: 'end' }> }
  | { kind: 'failed'; error: MengError; sent: boolean };
export function closeGate(tx: Tx, deps: LookupDeps, capture: Capture, { hold, held, saver }: Pick<Reserved, 'hold' | 'held' | 'saver'>, end: StreamEnd, now: Timestamp): LookupOutcome {
  let result: DraftResult;
  let outcome: Extract<LookupOutcome, { kind: 'answered' | 'unanswered' }>;
  if (end.kind === 'end') {
    const { raw, contract, usage } = end.event;
    const costMicroUsd = deps.price({ provider: hold.receipt.provider, model: hold.receipt.model, usage }) ?? hold.receipt.costMicroUsd;
    settle(tx.ledger, hold.lookupId, { outcome: 'completed', usage, costMicroUsd });
    if (held !== null) clearTrouble(tx, held);
    const explained: Extract<DraftResult, { kind: 'explained' }> = {
      kind: 'explained', raw, contract, answer: parseAnswer(raw, contract), receipt: { ...hold.receipt, usage, costMicroUsd },
    };
    result = explained;
    outcome = { kind: 'answered', explained, entities: null };
  } else {
    if (end.sent) settle(tx.ledger, hold.lookupId, { outcome: 'aborted', usage: hold.receipt.usage, costMicroUsd: hold.receipt.costMicroUsd });
    else giveBack(tx, deps, hold);
    result = { kind: 'none', aiError: end.error.code };
    outcome = { kind: 'unanswered', error: end.error, entities: null };
  }
  if (saver === null || tx.accounts.account(saver) === null) return outcome;
  const { verdict, entities } = commitDraft(tx, saver, { capture, result }, deps, now, true);
  if (verdict.status !== 'saved') return outcome;
  if (entities.some((entity) => entity.type === 'lookup.erased')) return { kind: 'replayed', by: capture.id, entities };
  return { ...outcome, entities };
}

/** The AI did no work for this call, so its units go back to every counter they came from. */
export function giveBack(tx: Tx, deps: LookupDeps, { lookupId, principal, units, day }: LedgerEntry): void {
  if (release(tx.ledger, lookupId) === 'released' && principal.kind === 'guest') deps.network?.add(-units, day);
}

/** The key that just answered works, so whatever made it rest is over. */
export function clearTrouble(tx: Tx, { id, user }: HeldKey): void {
  const key = tx.held.key(user);
  if (key?.id === id && key.trouble !== null) tx.held.change(key.id, { ...key, trouble: null, restUntil: null });
}

type Reserved = Extract<Gate, { kind: 'reserved' }>;
type LaneEnd = Extract<ExplainEvent, { type: 'end' }> | LookupFailure;
async function* askLane(deps: LookupDeps, capture: Capture, { keys, held, saver }: Reserved, leaving: AbortSignal): AsyncGenerator<LookupEvent, LaneEnd> {
  const deadline = AbortSignal.timeout(STREAM_DEADLINE_MS);
  const signal = saver === null ? AbortSignal.any([leaving, deadline]) : deadline;
  const events = held === null ? deps.explain?.({ capture, keys, signal }) : deps.held?.explain({ key: held, capture, keys, signal });
  for await (const event of events ?? []) {
    if (event.type !== 'section') return event;
    yield event;
  }
  return { type: 'failed', code: 'provider_unavailable', sent: events !== undefined };
}

export async function* runLookup(deps: LookupDeps, session: Session, capture: Capture, opts: LookupOptions & { signal: AbortSignal }): AsyncIterable<LookupEvent> {
  let gate = deps.store.write((tx) => openGate(tx, deps, session, capture, opts, deps.clock.now()));
  let running: Reserved | null = null;
  const close = (lane: Reserved, end: StreamEnd): LookupOutcome => {
    running = null;
    return deps.store.write((tx) => closeGate(tx, deps, capture, lane, end, deps.clock.now()));
  };
  try {
    while (gate.kind === 'reserved') {
      const lane: Reserved = gate;
      running = lane;
      const end: LaneEnd = yield* askLane(deps, capture, lane, opts.signal);
      if (end.type === 'failed' && !end.sent && lane.held !== null) {
        const { held } = lane;
        running = null;
        gate = deps.store.write((tx) => {
          const now = deps.clock.now();
          const tried = leaveHeldLane(tx, { hold: lane.hold, held }, end, now);
          // Nobody is left to read an answer that no vault keeps, so no other payer is charged for one.
          return lane.saver === null && opts.signal.aborted ? { kind: 'refused', error: tried.failed } : lookupLane(tx, deps, session, capture, lane, tried, now);
        });
        continue;
      }
      yield { type: 'done', outcome: close(lane, end.type === 'end' ? { kind: 'end', event: end } : { kind: 'failed', error: failureOf(end), sent: end.sent }) };
      return;
    }
    if (gate.kind === 'refused') throw gate.error;
    yield { type: 'done', outcome: gate.outcome };
  } finally {
    if (running !== null) close(running, { kind: 'failed', error: errorOf('provider_unavailable'), sent: true });
  }
}
