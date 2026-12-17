import type {
  Capture, DraftResult, ErrorCode, FundKey, LedgerEntry, LedgerPrincipal, LookupEvent, LookupKeys, LookupOutcome, MengError,
  Open, Principal, ProviderId, Session, Timestamp,
} from '@meng/domain';
import { LIFETIME, LIMITS, decideRecall, deriveKeys } from '@meng/domain';
import type { ExplainEvent } from '@meng/prompt';
import { CURRENT, parseAnswer } from '@meng/prompt';
import { STALE_AFTER_MS, STREAM_DEADLINE_MS, closeStale, dayOf, payerOf, release, reserve, settle } from './billing.ts';
import type { Store, Tx } from './store.ts';
import type { Clock, VaultRules } from './vault.ts';
import { commitDraft, lookupEntity } from './vault.ts';

export type ExplainPort = (request: { capture: Capture; keys: LookupKeys; signal: AbortSignal }) => AsyncIterable<ExplainEvent>;
export interface LookupDeps extends VaultRules {
  store: Store; clock: Clock;
  explain: ExplainPort | null;
  model: { provider: ProviderId; model: string };
}

export type Gate =
  | { kind: 'settled'; outcome: Exclude<LookupOutcome, { kind: 'answered' }> }
  | { kind: 'refused'; error: MengError }
  | { kind: 'reserved'; hold: LedgerEntry; keys: LookupKeys };
export function openGate(tx: Tx, deps: LookupDeps, session: Session, capture: Capture, opts: { force: boolean }, now: Timestamp): Gate {
  const { principal } = session;
  const keys = deriveKeys(capture);
  if (principal.kind === 'user') {
    if (tx.accounts.account(principal.user) === null) return { kind: 'refused', error: errorOf('unauthenticated') };
    const vault = tx.vault(principal.user);
    const saved = vault.lookup(capture.id);
    if (saved !== null) return settled({ kind: 'replayed', by: capture.id, entities: [lookupEntity(saved)] });
    const recall = decideRecall(vault.related(keys), keys, { force: opts.force, aiAvailable: true });
    if (recall.kind === 'replay') {
      const old = vault.lookup(recall.id);
      return settled({ kind: 'replayed', by: recall.id, entities: old === null ? [] : [lookupEntity(old)] });
    }
    if (recall.kind === 'reuse') {
      const { verdict, entities } = commitDraft(tx, principal.user, { capture, result: { kind: 'reused', from: recall.from, answer: recall.answer } }, deps, now, true);
      switch (verdict.status) {
        case 'saved': return settled({ kind: 'reused', entities });
        case 'replayed': return settled({ kind: 'replayed', by: verdict.by, entities });
        case 'in_progress': return refused('in_progress');
        case 'rejected': return settled({ kind: 'unanswered', error: errorOf(verdict.code), entities: null });
      }
    }
  }

  closeStale(tx.ledger, (now - STALE_AFTER_MS) as Timestamp);
  const entry = tx.ledger.entry(capture.id);
  if (entry !== null) return refused(entry.outcome === 'reserved' ? 'in_progress' : 'already_processed');
  if (principal.kind === 'user' && tx.vault(principal.user).bytes() + LARGEST_LOOKUP_BYTES > deps.vaultBytes) {
    return settled({ kind: 'unanswered', error: errorOf('vault_full'), entities: null });
  }

  const payer = payerOf(principal, deps.quota);
  let error: MengError;
  if (payer === null || deps.quota === null) {
    error = errorOf('project_quota_off');
  } else {
    const hold: LedgerEntry = {
      lookupId: capture.id, at: now, day: dayOf(now), principal: ledgerPrincipalOf(principal),
      receipt: { payer, provider: deps.model.provider, model: deps.model.model, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: null },
      contract: CURRENT[keys.mode], outcome: 'reserved', units: deps.quota.weights[keys.mode],
    };
    const reserved = reserve(tx.ledger, hold, deps.quota);
    if (reserved === 'reserved') return { kind: 'reserved', hold, keys };
    if (reserved === 'exists') return refused('in_progress');
    error = exhaustedError(reserved.exhausted, now);
  }
  if (principal.kind === 'guest') return settled({ kind: 'unanswered', error, entities: null });
  const { verdict, entities } = commitDraft(tx, principal.user, { capture, result: { kind: 'none', aiError: error.code } }, deps, now, true);
  return settled({ kind: 'unanswered', error, entities: verdict.status === 'saved' ? entities : null });
}

/** Each character takes at most 6 bytes in JSON (`\u` plus four digits) and at most 4 bytes of UTF-8 in the `raw` column. */
const LARGEST_LOOKUP_BYTES = 2 * 128 + 6 * (
  LIMITS.text + LIMITS.sentence + LIMITS.paragraph + 2 * LIMITS.neighbor + LIMITS.title + LIMITS.url + 3 * LIMITS.anchorContext
  + LIMITS.raw + 2 * LIMITS.lemma + LIMITS.model
) + 4 * LIMITS.raw + 4_096;

const settled = (outcome: Exclude<LookupOutcome, { kind: 'answered' }>): Gate => ({ kind: 'settled', outcome });
const refused = (code: 'in_progress' | 'already_processed'): Gate => ({ kind: 'refused', error: errorOf(code) });
const ledgerPrincipalOf = (principal: Principal): LedgerPrincipal =>
  (principal.kind === 'guest' ? { kind: 'guest', guest: principal.guest } : { kind: 'user', quota: principal.quota });
const MESSAGES: Partial<Record<string, string>> = {
  unauthenticated: 'this account no longer exists', provider_unavailable: 'the AI provider did not answer', provider_refused: 'the AI provider refused the request',
  in_progress: 'a lookup with this id is still running', already_processed: 'a lookup with this id has already run', vault_full: 'the vault is full',
  project_quota_off: 'this server has no project key', quota_exhausted: 'your quota for today is used up',
  anonymous_limit_reached: 'the free lookups without an account are used up', budget_paused: 'the project budget for this month is used up',
};
const errorOf = (code: Open<ErrorCode>): MengError => ({ code, message: MESSAGES[code] ?? code });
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
export function closeGate(tx: Tx, deps: LookupDeps, session: Session, capture: Capture, hold: LedgerEntry, end: StreamEnd, now: Timestamp): LookupOutcome {
  const { quota } = deps;
  if (quota === null) throw new Error('a ledger hold exists, so this instance has a project quota');
  let result: DraftResult;
  let outcome: Extract<LookupOutcome, { kind: 'answered' | 'unanswered' }>;
  if (end.kind === 'end') {
    const { raw, contract, usage } = end.event;
    const costMicroUsd = deps.price({ provider: hold.receipt.provider, model: hold.receipt.model, usage });
    settle(tx.ledger, hold.lookupId, { outcome: 'completed', usage, costMicroUsd });
    const explained: Extract<DraftResult, { kind: 'explained' }> = {
      kind: 'explained', raw, contract, answer: parseAnswer(raw, contract), receipt: { ...hold.receipt, usage, costMicroUsd },
    };
    result = explained;
    outcome = { kind: 'answered', explained, entities: null };
  } else {
    if (end.sent) settle(tx.ledger, hold.lookupId, { outcome: 'aborted', usage: hold.receipt.usage, costMicroUsd: hold.receipt.costMicroUsd });
    else release(tx.ledger, hold.lookupId, quota);
    result = { kind: 'none', aiError: end.error.code };
    outcome = { kind: 'unanswered', error: end.error, entities: null };
  }
  if (session.principal.kind === 'guest' || tx.accounts.account(session.principal.user) === null) return outcome;
  const { verdict, entities } = commitDraft(tx, session.principal.user, { capture, result }, deps, now, true);
  if (verdict.status !== 'saved') return outcome;
  if (entities.some((entity) => entity.type === 'lookup.erased')) return { kind: 'replayed', by: capture.id, entities };
  return { ...outcome, entities };
}

export async function* runLookup(deps: LookupDeps, session: Session, capture: Capture, opts: { force: boolean; signal: AbortSignal }): AsyncIterable<LookupEvent> {
  const gate = deps.store.write((tx) => openGate(tx, deps, session, capture, { force: opts.force }, deps.clock.now()));
  if (gate.kind === 'refused') throw gate.error;
  if (gate.kind === 'settled') {
    yield { type: 'done', outcome: gate.outcome };
    return;
  }
  const close = (end: StreamEnd): LookupOutcome => deps.store.write((tx) => closeGate(tx, deps, session, capture, gate.hold, end, deps.clock.now()));
  let closed = false;
  try {
    let end: StreamEnd = { kind: 'failed', error: errorOf('provider_unavailable'), sent: false };
    if (deps.explain !== null) {
      const deadline = AbortSignal.timeout(STREAM_DEADLINE_MS);
      const signal = session.principal.kind === 'guest' ? AbortSignal.any([opts.signal, deadline]) : deadline;
      end = { kind: 'failed', error: errorOf('provider_unavailable'), sent: true };
      for await (const event of deps.explain({ capture, keys: gate.keys, signal })) {
        if (event.type === 'section') yield event;
        else {
          end = event.type === 'end' ? { kind: 'end', event } : { kind: 'failed', error: errorOf(event.code), sent: event.sent };
          break;
        }
      }
    }
    closed = true;
    yield { type: 'done', outcome: close(end) };
  } finally {
    if (!closed) close({ kind: 'failed', error: errorOf('provider_unavailable'), sent: true });
  }
}
