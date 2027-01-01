import type { Clock, ExplainPort } from '@meng/core';
import type { Timestamp } from '@meng/domain';
import { TOKEN_URL } from './kms.ts';

/** `no_credit`: the account of Meng's key has no money or limit left. */
export type LookupProblem = 'no_key' | 'key_rejected' | 'no_credit' | 'provider_refused' | 'provider_unavailable';
/** One outage of the lookups on Meng's own key. `failures` is 0 when there is no key to fail. */
export interface LookupOutage { problem: LookupProblem; failures: number; since: Timestamp }
/** Tells the operator. It throws when nobody was told. */
export type OutageTeller = (outage: LookupOutage) => Promise<void>;

/** Failures in a row before the operator hears of them. */
const ENOUGH_FAILURES = 3;
/** A vendor that does not answer often comes back by itself within minutes. A key it refuses does not. */
const PASSING_MS = 5 * 60_000;
const REMIND_MS = 24 * 3_600_000;
const APART_MS = 3_600_000;

/** Watches the calls on Meng's own key and tells the operator, once per outage and then once a day while they go on failing, when none of them gets an answer any more.
 *  A held key has its own lane and a quota that ran out makes no call, so neither counts here. */
export class LookupAlarm {
  readonly #clock: Clock;
  readonly #tell: OutageTeller;
  #outage: (LookupOutage & { latest: Timestamp; told: boolean }) | null = null;
  #toldAt: Timestamp | null = null;
  constructor({ clock, tell, hasKey }: { clock: Clock; tell: OutageTeller; hasKey: boolean }) {
    this.#clock = clock;
    this.#tell = tell;
    if (hasKey) return;
    const now = clock.now();
    this.#outage = { problem: 'no_key', failures: 0, since: now, latest: now, told: false };
  }

  watch(explain: ExplainPort): ExplainPort {
    const answered = (): void => { this.#outage = null; };
    const failed = (problem: LookupProblem): void => {
      const now = this.#clock.now();
      const outage = this.#outage ??= { problem, failures: 0, since: now, latest: now, told: false };
      outage.problem = problem;
      outage.failures++;
      outage.latest = now;
      void this.check();
    };
    return async function* (call) {
      for await (const event of explain(call)) {
        if (event.type === 'end') answered();
        else if (event.type === 'failed' && !callerLeft(call.signal)) failed(event.spent === true ? 'no_credit' : event.code === 'key_rejected' || event.code === 'provider_refused' ? event.code : 'provider_unavailable');
        yield event;
      }
    };
  }

  /** Tells the operator if it is time to. `serve` also calls it on a timer, for the reminder and for a message that did not get through. */
  async check(): Promise<void> {
    const outage = this.#outage;
    if (outage === null || !isSure(outage)) return;
    const now = this.#clock.now();
    const before = this.#toldAt;
    const { problem, failures, since, latest, told } = outage;
    if (before !== null && now - before < (told ? REMIND_MS : APART_MS)) return;
    // With nobody looking up since the last message, the vendor may long be back.
    if (before !== null && problem !== 'no_key' && latest <= before) return;
    outage.told = true;
    this.#toldAt = now;
    try {
      await this.#tell({ problem, failures, since });
    } catch (thrown) {
      outage.told = told;
      this.#toldAt = before;
      console.error(`lookups are failing (${problem}) and the operator was not told: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
    }
  }
}
const isSure = ({ problem, failures, since, latest }: LookupOutage & { latest: Timestamp }): boolean =>
  problem === 'no_key' || (failures >= ENOUGH_FAILURES && (problem === 'key_rejected' || problem === 'no_credit' || latest - since >= PASSING_MS));
/** The deadline of a call also aborts it, and then the vendor is the one that did not answer. */
const callerLeft = (signal: AbortSignal): boolean => signal.aborted && (signal.reason as { name?: unknown } | null)?.name !== 'TimeoutError';

export const ALERT_LOG_NAME = /^projects\/[^/\s]+\/logs\/[A-Za-z0-9_.-]+$/;
const LOGGING_URL = 'https://logging.googleapis.com/v2/entries:write';
const TELL_MS = 10_000;
/** Writes an outage to a log of Google Cloud Logging, signed in as the service account of the VM. An alerting policy on that log sends the email, so the
 *  server knows no address and holds no mail password. */
export function cloudLogTeller(logName: string, transport: typeof fetch = fetch): OutageTeller {
  return async ({ problem, failures, since }) => {
    const signal = AbortSignal.timeout(TELL_MS);
    const token = await transport(TOKEN_URL, { signal, redirect: 'error', headers: { 'metadata-flavor': 'Google' } });
    if (!token.ok) throw new Error(`the metadata server answered ${token.status}`);
    const { access_token: value } = await token.json() as { access_token: string };
    const answer = await transport(LOGGING_URL, {
      method: 'POST', signal, redirect: 'error', headers: { authorization: `Bearer ${value}`, 'content-type': 'application/json' },
      body: JSON.stringify({ logName, resource: { type: 'global' }, entries: [{ severity: 'ERROR', jsonPayload: { problem, failures, since: new Date(since).toISOString() } }] }),
    });
    if (!answer.ok) throw new Error(`Cloud Logging answered ${answer.status}`);
  };
}
