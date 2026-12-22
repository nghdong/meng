import assert from 'node:assert/strict';
import type { HeldKey } from '@meng/core/held';
import { depositHeldKey, heldKeyView } from '@meng/core/held';
import type { LookupDeps } from '@meng/core';
import { runLookup } from '@meng/core';
import type { Capture, LookupEvent, LookupOutcome, Session } from '@meng/domain';
import { HELD_KEY } from '@meng/domain';
import type { ExplainEvent } from '@meng/prompt';
import type { Server } from './harness.ts';
import { USAGE, WORD_RAW, capture, openServer, priceOf, userOf } from './harness.ts';

export const COST = priceOf({ usage: USAGE });
export const ANSWER: ExplainEvent[] = [
  { type: 'section', key: 'meaning', label: 'Nghĩa', append: 'chạy' }, { type: 'end', raw: WORD_RAW, contract: 'word@1', usage: USAGE, stop: 'complete' },
];
export const DEAD: ExplainEvent[] = [{ type: 'failed', code: 'key_rejected', sent: false }];
export const POOR: ExplainEvent[] = [{ type: 'failed', code: 'provider_refused', sent: false, spent: true }];
export const BUSY: ExplainEvent[] = [{ type: 'failed', code: 'provider_unavailable', sent: false }];
export const CUT: ExplainEvent[] = [{ type: 'section', key: 'meaning', label: 'Nghĩa', append: 'ch' }, { type: 'failed', code: 'provider_unavailable', sent: true }];

export interface Held extends Server { asked: string[]; says: ExplainEvent[]; poolSays: ExplainEvent[]; during: () => void }
export function heldServer(options: Parameters<typeof openServer>[0] = {}): Held {
  const plain = openServer({
    held: {
      takes: ({ model }) => model === 'claude-haiku-5-5',
      async *explain({ key }) { server.asked.push(`held ${key.hint}`); server.during(); yield* server.says; },
    },
    ...options,
  });
  const deps: LookupDeps = { ...plain.deps, explain: async function* () { server.asked.push('pool'); yield* server.poolSays; } };
  const server: Held = Object.assign(plain, { asked: [], says: ANSWER, poolSays: ANSWER, during: () => {}, deps });
  return server;
}
export function deposit(server: Server, session: Session, hint = 'Lm4q', capMicroUsd: number = HELD_KEY.defaultCap, model = 'claude-haiku-5-5', fingerprint: string = userOf(session)): void {
  server.store.write((tx) => depositHeldKey(tx, { user: userOf(session), provider: 'anthropic', model, sealed: new Uint8Array([1, 2, 3]), fingerprint, hint, capMicroUsd }, 100, server.now));
}
export const keyOf = (server: Server, session: Session): HeldKey => server.store.read.heldKey(userOf(session)) ?? assert.fail('no held key');
export async function ask(server: Server, session: Session, source: Capture = capture(`word${++words}`)): Promise<{ id: Capture['id']; events: LookupEvent[]; outcome: LookupOutcome }> {
  const events: LookupEvent[] = [];
  for await (const event of runLookup(server.deps, session, source, { force: false, signal: new AbortController().signal })) events.push(event);
  const last = events.at(-1);
  assert.ok(last?.type === 'done');
  return { id: source.id, events, outcome: last.outcome };
}
let words = 0;
export const spent = (server: Server, session: Session) => {
  assert.ok(session.principal.kind === 'user');
  const { microUsd, lookups } = server.store.read.heldSpend(session.principal.quota, server.now);
  return { microUsd, lookups };
};
export const viewOf = (server: Server, session: Session) => {
  assert.ok(session.principal.kind === 'user');
  return heldKeyView(keyOf(server, session), server.store.read.heldSpend(session.principal.quota, server.now), false, server.now);
};
