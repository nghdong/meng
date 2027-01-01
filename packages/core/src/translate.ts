import type { Capture, LookupKeys, SentenceDraft, SentenceTranslation, Session, Timestamp } from '@meng/domain';
import { deriveKeys } from '@meng/domain';
import type { ExplainEvent } from '@meng/prompt';
import { contractOf, parseAnswer } from '@meng/prompt';
import { settle } from './billing.ts';
import type { Lane, LaneCall, LookupDeps, LookupFailure } from './lookup.ts';
import { alreadyRan, clearTrouble, errorOf, failureOf, giveBack, leaveHeldLane, takeLane } from './lookup.ts';

/** The whole call, every payer it tries included. The reader waits with the video stopped, and the extension gives up a little later than this. */
export const TRANSLATE_DEADLINE_MS = 25_000;
/** A sentence of `LIMITS.sentence` characters takes a few hundred. */
const TRANSLATE_MAX_TOKENS = 1024;

/** Translates a sentence of a video's subtitles as a passage, with the payers, the price and the ledger of a passage lookup, and saves none of it. It throws a
 *  `MengError` when there is no translation. A call that failed before the AI wrote anything gives its units back; one it had started to answer, one the
 *  caller left and one answered without a translation keep them, as the AI did its work. A held key keeps whatever it may have cost, so that it never spends past its cap. */
export async function translateSentence(deps: LookupDeps, session: Session, draft: SentenceDraft, leaving: AbortSignal): Promise<SentenceTranslation> {
  const { store, clock } = deps;
  const { principal } = session;
  const capture = passageOf(draft, clock.now());
  const keys: LookupKeys = { ...deriveKeys(capture), mode: 'passage' };
  const call: LaneCall = { id: draft.id, contract: contractOf(capture, keys), weight: keys.mode };
  const signal = AbortSignal.any([leaving, AbortSignal.timeout(TRANSLATE_DEADLINE_MS)]);
  let lane = store.write((tx): Lane => {
    if (principal.kind === 'user' && tx.accounts.account(principal.user) === null) return { kind: 'refused', error: errorOf('unauthenticated') };
    const now = clock.now();
    return alreadyRan(tx, draft.id, now) ?? takeLane(tx, deps, session, call, null, now);
  });
  while (lane.kind === 'reserved') {
    const { hold, held } = lane;
    const request = { capture, keys, signal, maxTokens: TRANSLATE_MAX_TOKENS };
    const abort = (): void => store.write((tx) => { settle(tx.ledger, hold.lookupId, { ...hold.receipt, outcome: 'aborted' }); });
    let end: Awaited<ReturnType<typeof lastOf>>;
    try {
      end = await lastOf(held === null ? deps.explain?.(request) : deps.held?.explain({ key: held, ...request }));
    } catch (error) {
      abort();
      throw error;
    }
    if (end.type === 'end') {
      const { raw, contract, usage, stop } = end;
      const { payer, provider, model } = hold.receipt;
      store.write((tx) => {
        settle(tx.ledger, hold.lookupId, { outcome: 'completed', usage, costMicroUsd: deps.price({ provider, model, usage }) ?? hold.receipt.costMicroUsd });
        if (held !== null) clearTrouble(tx, held);
      });
      const answer = parseAnswer(raw, contract);
      if (stop !== 'complete' || answer.kind !== 'passage') throw errorOf('provider_refused');
      return { translation: answer.translation, payer };
    }
    if (end.sent || held === null) {
      if (end.sent && (held !== null || leaving.aborted || end.wrote)) abort();
      else store.write((tx) => giveBack(tx, deps, hold));
      throw failureOf(end);
    }
    lane = store.write((tx): Lane => {
      const now = clock.now();
      const tried = leaveHeldLane(tx, { hold, held }, end, now);
      return signal.aborted ? { kind: 'refused', error: tried.failed } : takeLane(tx, deps, session, call, tried, now);
    });
  }
  throw lane.error;
}

async function lastOf(events: AsyncIterable<ExplainEvent> | undefined): Promise<Extract<ExplainEvent, { type: 'end' }> | LookupFailure> {
  for await (const event of events ?? []) if (event.type !== 'section') return event;
  return { type: 'failed', code: 'provider_unavailable', sent: events !== undefined };
}
/** What the prompt reads of a passage. It is never saved, so it names no page and no place. */
const passageOf = ({ id, text, before, after, title }: SentenceDraft, now: Timestamp): Capture =>
  ({ id, text, context: { sentence: text, paragraph: text, before, after }, page: { kind: 'web', url: '', title }, anchor: null, capturedAt: now });
