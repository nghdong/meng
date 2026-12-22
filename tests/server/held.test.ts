import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { HeldKey } from '@meng/core/held';
import { changeHeldKey, depositHeldKey, heldKeyView } from '@meng/core/held';
import type { LookupDeps } from '@meng/core';
import { runLookup } from '@meng/core';
import type { Capture, LookupEvent, LookupOutcome, ProviderId, Session, Timestamp } from '@meng/domain';
import { HELD_KEY, LIMITS } from '@meng/domain';
import type { ExplainEvent } from '@meng/prompt';
import { CURRENT, buildPrompt } from '@meng/prompt';
import { anthropicAdapter } from '@meng/providers';
import type { Server } from './harness.ts';
import { DAY_MS, QUOTA, USAGE, WORD_RAW, capture, contentOf, entry, guest, openServer, personal, priceOf, project, used, userOf } from './harness.ts';

const COST = priceOf({ usage: USAGE });
const ANSWER: ExplainEvent[] = [
  { type: 'section', key: 'meaning', label: 'Nghĩa', append: 'chạy' }, { type: 'end', raw: WORD_RAW, contract: 'word@1', usage: USAGE, stop: 'complete' },
];
const DEAD: ExplainEvent[] = [{ type: 'failed', code: 'key_rejected', sent: false }];
const POOR: ExplainEvent[] = [{ type: 'failed', code: 'provider_refused', sent: false, spent: true }];
const BUSY: ExplainEvent[] = [{ type: 'failed', code: 'provider_unavailable', sent: false }];
const CUT: ExplainEvent[] = [{ type: 'section', key: 'meaning', label: 'Nghĩa', append: 'ch' }, { type: 'failed', code: 'provider_unavailable', sent: true }];

interface Held extends Server { asked: string[]; says: ExplainEvent[]; poolSays: ExplainEvent[]; during: () => void }
function heldServer(options: Parameters<typeof openServer>[0] = {}): Held {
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
function deposit(server: Server, session: Session, hint = 'Lm4q', capMicroUsd: number = HELD_KEY.defaultCap, model = 'claude-haiku-5-5'): void {
  server.store.write((tx) => depositHeldKey(tx, { user: userOf(session), provider: 'anthropic', model, sealed: new Uint8Array([1, 2, 3]), hint, capMicroUsd }, 100, server.now));
}
const keyOf = (server: Server, session: Session): HeldKey => server.store.read.heldKey(userOf(session)) ?? assert.fail('no held key');
async function ask(server: Server, session: Session, source: Capture = capture(`word${++words}`)): Promise<{ id: Capture['id']; events: LookupEvent[]; outcome: LookupOutcome }> {
  const events: LookupEvent[] = [];
  for await (const event of runLookup(server.deps, session, source, { force: false, signal: new AbortController().signal })) events.push(event);
  const last = events.at(-1);
  assert.ok(last?.type === 'done');
  return { id: source.id, events, outcome: last.outcome };
}
let words = 0;
const spent = (server: Server, session: Session) => {
  assert.ok(session.principal.kind === 'user');
  return server.store.read.heldSpend(session.principal.quota, server.now);
};

describe('Test 45: a key held at Meng', () => {
  test('pays for its owner, costs Meng nothing, and counts its real cost', async () => {
    const server = heldServer();
    const alice = server.signUp('alice');
    deposit(server, alice);
    const { id, outcome } = await ask(server, alice);
    assert.deepEqual(server.asked, ['held Lm4q']);
    assert.ok(outcome.kind === 'answered' && outcome.entities !== null);
    assert.equal(outcome.explained.receipt.payer, 'held_key');
    const row = entry(server, id);
    assert.deepEqual([row?.receipt.payer, row?.units, row?.receipt.costMicroUsd, row?.outcome], ['held_key', 0, COST, 'completed']);
    assert.deepEqual([used(server, personal(alice)), used(server, project())], [0, 0]);
    assert.deepEqual(spent(server, alice), { microUsd: COST, lookups: 1 });
  });

  test('nobody else is on it: another account and a guest use the pool', async () => {
    const server = heldServer();
    deposit(server, server.signUp('alice'));
    await ask(server, server.signUp('bob'));
    await ask(server, guest('g1'));
    assert.deepEqual(server.asked, ['pool', 'pool']);
  });

  for (const [name, says, trouble] of [['the vendor calls the key wrong', DEAD, 'key_rejected'], ['its account has no money left', POOR, 'no_credit']] as const) {
    test(`when ${name}, the same lookup goes on with the pool and the key rests`, async () => {
      const server = heldServer();
      const alice = server.signUp('alice');
      deposit(server, alice);
      server.says = says;
      const { id, outcome } = await ask(server, alice);
      assert.deepEqual(server.asked, ['held Lm4q', 'pool']);
      assert.ok(outcome.kind === 'answered');
      assert.equal(entry(server, id)?.receipt.payer, 'personal_quota');
      assert.deepEqual(spent(server, alice), { microUsd: 0, lookups: 0 });
      assert.deepEqual([keyOf(server, alice).trouble, keyOf(server, alice).restUntil], [trouble, server.now + HELD_KEY.restMs]);
      assert.equal(heldKeyView(keyOf(server, alice), spent(server, alice), false, server.now).state, 'resting');

      await ask(server, alice);
      assert.deepEqual(server.asked.slice(2), ['pool'], 'a resting key is not asked');
      server.now = (server.now + HELD_KEY.restMs) as Timestamp;
      assert.equal(heldKeyView(keyOf(server, alice), spent(server, alice), false, server.now).state, 'resting', 'still in trouble until a lookup goes through');
      server.says = ANSWER;
      await ask(server, alice);
      assert.deepEqual(server.asked.slice(3), ['held Lm4q']);
      assert.deepEqual([keyOf(server, alice).trouble, keyOf(server, alice).restUntil], [null, null]);
    });
  }

  test('a busy vendor sends only that lookup to the pool', async () => {
    const server = heldServer();
    const alice = server.signUp('alice');
    deposit(server, alice);
    server.says = BUSY;
    await ask(server, alice);
    server.says = ANSWER;
    await ask(server, alice);
    assert.deepEqual(server.asked, ['held Lm4q', 'pool', 'held Lm4q']);
  });

  test('a call that broke after it left does not go on to the pool, and keeps its held cost', async () => {
    const server = heldServer();
    const alice = server.signUp('alice');
    deposit(server, alice);
    server.says = CUT;
    const { id, outcome } = await ask(server, alice);
    assert.deepEqual(server.asked, ['held Lm4q']);
    assert.ok(outcome.kind === 'unanswered');
    assert.deepEqual([entry(server, id)?.outcome, entry(server, id)?.receipt.costMicroUsd], ['aborted', HELD_KEY.holdMicroUsd]);
    assert.deepEqual(spent(server, alice), { microUsd: HELD_KEY.holdMicroUsd, lookups: 1 });
  });

  test('stops before its cap, and starts again next month', async () => {
    const server = heldServer();
    const alice = server.signUp('alice');
    deposit(server, alice, 'Lm4q', HELD_KEY.holdMicroUsd + COST);
    await ask(server, alice);
    await ask(server, alice);
    assert.equal(heldKeyView(keyOf(server, alice), spent(server, alice), false, server.now).state, 'capped');
    await ask(server, alice);
    server.now = (server.now + 10 * DAY_MS) as Timestamp;
    await ask(server, alice);
    assert.deepEqual(server.asked, ['held Lm4q', 'held Lm4q', 'pool', 'held Lm4q']);
  });

  test('lookups at the same time never pass the cap together', async () => {
    const server = heldServer();
    const alice = server.signUp('alice');
    deposit(server, alice, 'Lm4q', 2 * HELD_KEY.holdMicroUsd - 1);
    let second: Promise<unknown> | null = null;
    server.during = () => { second ??= ask(server, alice); };
    await ask(server, alice);
    await second;
    assert.deepEqual(server.asked, ['held Lm4q', 'pool']);
    assert.deepEqual(spent(server, alice), { microUsd: COST, lookups: 1 });
  });

  test('a key sent again keeps what this month already spent', async () => {
    const server = heldServer();
    const alice = server.signUp('alice');
    deposit(server, alice);
    await ask(server, alice);
    server.store.write((tx) => tx.held.delete(userOf(alice)));
    deposit(server, alice, 'Zz9x');
    assert.equal(spent(server, alice).microUsd, COST);
  });

  test('is not asked while paused, stopped by the operator, or for a model no longer offered', async () => {
    const server = heldServer();
    const alice = server.signUp('alice');
    deposit(server, alice);
    server.store.write((tx) => changeHeldKey(tx, userOf(alice), { paused: true }));
    assert.equal(keyOf(server, alice).pausedBy, 'owner');
    await ask(server, alice);
    server.store.write((tx) => changeHeldKey(tx, userOf(alice), { paused: false }));
    await ask(server, alice);
    assert.equal(server.store.write((tx) => tx.held.pauseAll()), 1);
    assert.equal(keyOf(server, alice).pausedBy, 'operator');
    await ask(server, alice);
    server.now = (server.now + DAY_MS) as Timestamp;
    deposit(server, alice, 'Old1', HELD_KEY.defaultCap, 'claude-gone');
    await ask(server, alice);
    assert.deepEqual(server.asked, ['pool', 'held Lm4q', 'pool', 'pool']);
  });

  test('what a running lookup learns about a key never lands on the one that replaced it', async () => {
    const server = heldServer();
    const alice = server.signUp('alice');
    deposit(server, alice);
    server.says = DEAD;
    server.during = () => deposit(server, alice, 'New1');
    await ask(server, alice);
    assert.deepEqual([keyOf(server, alice).hint, keyOf(server, alice).trouble], ['New1', null]);
  });

  test('when every payer is out, the lookup gives the error of the pool and is saved without an answer', async () => {
    const server = heldServer({ quota: { ...QUOTA, personalPerDay: 0 } });
    const alice = server.signUp('alice');
    deposit(server, alice);
    server.says = POOR;
    const { outcome } = await ask(server, alice);
    assert.ok(outcome.kind === 'unanswered' && outcome.entities !== null);
    assert.equal(outcome.error.code, 'quota_exhausted');
    assert.deepEqual(server.asked, ['held Lm4q']);
  });

  test('works on an instance with no pool, whose error is then the one of the key', async () => {
    const server = heldServer({ quota: null });
    const alice = server.signUp('alice');
    deposit(server, alice);
    assert.equal((await ask(server, alice)).outcome.kind, 'answered');
    server.says = DEAD;
    const { outcome } = await ask(server, alice);
    assert.ok(outcome.kind === 'unanswered');
    assert.equal(outcome.error.code, 'provider_refused', 'key_rejected would send the person to a key on the device');
  });

  test('an account deleted while its lookup runs leaves no key and no vault', async () => {
    const server = heldServer();
    const alice = server.signUp('alice');
    deposit(server, alice);
    server.says = DEAD;
    server.during = () => server.store.write((tx) => tx.accounts.deleteUser(userOf(alice)));
    const { outcome } = await ask(server, alice);
    assert.ok(outcome.kind === 'answered' && outcome.entities === null);
    assert.equal(server.store.read.heldKey(userOf(alice)), null);
    assert.equal(server.store.read.heldKeyCounts(server.now).total, 0);
  });

  test('a full instance takes no new key, but still lets an owner replace theirs', () => {
    const server = heldServer();
    const [alice, bob] = [server.signUp('alice'), server.signUp('bob')];
    const send = (session: Session) => server.store.write((tx) => depositHeldKey(tx, {
      user: userOf(session), provider: 'anthropic' as ProviderId, model: 'm', sealed: new Uint8Array([1]), hint: 'aaaa', capMicroUsd: 1,
    }, 1, server.now));
    send(alice);
    assert.throws(() => send(bob), { code: 'held_keys_full' });
    send(alice);
  });

  test('a day takes no more than its row limit from one key', async () => {
    const server = heldServer();
    const alice = server.signUp('alice');
    deposit(server, alice);
    assert.ok(alice.principal.kind === 'user');
    const day = { owner: `h_${alice.principal.quota}` as const, period: '2026-11-22' };
    server.store.write((tx) => tx.ledger.add(day, HELD_KEY.lookupsPerDay));
    await ask(server, alice);
    assert.deepEqual(server.asked, ['pool']);
    server.store.write((tx) => tx.ledger.add(day, -HELD_KEY.lookupsPerDay));
  });

  test('the held cost covers the longest answer a lookup can get, with the longest input', () => {
    const long = (length: number) => 'ệ'.repeat(length);
    for (const contract of Object.values(CURRENT)) {
      const prompt = buildPrompt(contract, {
        mode: contract.startsWith('word') ? 'word' : 'passage', text: long(LIMITS.text), sentence: long(LIMITS.sentence), paragraph: long(LIMITS.paragraph), before: long(LIMITS.neighbor), after: long(LIMITS.neighbor), title: long(LIMITS.title),
      });
      const input = [...prompt.system, ...prompt.user].length * 2;
      const cost = anthropicAdapter.costMicroUsd(anthropicAdapter.defaultModel, { input, output: prompt.maxTokens, cacheRead: 0, cacheWrite: 0 }) ?? Infinity;
      assert.ok(cost <= HELD_KEY.holdMicroUsd, `${contract} costs up to ${cost}`);
    }
  });

  test('the vault of the owner says who paid', async () => {
    const server = heldServer();
    const alice = server.signUp('alice');
    deposit(server, alice);
    await ask(server, alice);
    const saved = contentOf(server, alice).entities.find((entity) => entity.type === 'lookup');
    assert.equal(saved?.type === 'lookup' ? saved.value.receipt?.payer : null, 'held_key');
  });
});
