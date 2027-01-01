import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { LookupDeps } from '@meng/core';
import { translateSentence } from '@meng/core';
import type { MengError, SentenceDraft, SentenceTranslation, Session, Timestamp } from '@meng/domain';
import { HELD_KEY, newLookupId } from '@meng/domain';
import type { ExplainEvent } from '@meng/prompt';
import type { Server } from './harness.ts';
import { QUOTA, T0, USAGE, contentOf, entry, funds, guest, lifetime, openServer, personal, pool, project, used, userOf } from './harness.ts';
import { BUSY, COST, CUT, DEAD, POOR, deposit, heldServer, keyOf, spent } from './held-kit.ts';

const VIETNAMESE = 'Mọi người nói: "Nghe bạn tự tin hơn hẳn."';
const end = (raw: string, stop: 'complete' | 'max_tokens' | 'refused' = 'complete'): ExplainEvent => ({ type: 'end', raw, contract: 'passage@1', usage: USAGE, stop });
const ANSWER: ExplainEvent[] = [{ type: 'section', key: 'translation', label: 'Dịch', append: VIETNAMESE }, end(VIETNAMESE)];
const ROOMY = { ...QUOTA, guestLifetime: 10, personalPerDay: 10, projectPerMonth: 100, anonymousPoolPerDay: 100 };

let ids = 0;
const sentence = (text = 'People say, "You sound more confident."'): SentenceDraft =>
  ({ id: newLookupId((T0 + ids++) as Timestamp), text, before: 'So it works.', after: 'And you are.', title: 'How to speak' });
type Ask = Parameters<NonNullable<LookupDeps['explain']>>[0];
function says(server: Server, script: (signal: AbortSignal) => AsyncIterable<ExplainEvent> | ExplainEvent[]): Ask[] {
  const asked: Ask[] = [];
  server.deps.explain = async function* (request) { asked.push(request); yield* script(request.signal); };
  return asked;
}
const ask = (server: Server, session: Session, draft = sentence(), leaving = new AbortController().signal): Promise<SentenceTranslation> =>
  translateSentence(server.deps, session, draft, leaving);
const codeOf = async (asked: Promise<unknown>): Promise<string> => {
  try {
    await asked;
  } catch (error) {
    return String((error as MengError).code);
  }
  return 'ok';
};
const live = (counters: Record<string, number>): Record<string, number> => Object.fromEntries(Object.entries(counters).filter(([, value]) => value !== 0));

describe('Test 54: translating a sentence of the subtitles', () => {
  test('costs a passage, on the counters of the caller, and saves nothing', async () => {
    const server = openServer({ quota: ROOMY });
    const asked = says(server, () => ANSWER);
    const alice = server.signUp('alice');
    const g1 = guest('g1');
    const before = contentOf(server, alice);
    const draft = sentence();
    assert.deepEqual(await ask(server, alice, draft), { translation: VIETNAMESE, payer: 'personal_quota' });
    assert.deepEqual(await ask(server, g1), { translation: VIETNAMESE, payer: 'anonymous_pool' });
    const row = entry(server, draft.id);
    assert.deepEqual([row?.outcome, row?.units, row?.contract, row?.receipt.costMicroUsd], ['completed', 3, 'passage@1', COST]);
    assert.deepEqual([used(server, personal(alice)), used(server, lifetime(g1)), used(server, pool()), used(server, project())], [3, 3, 3, 6]);
    assert.deepEqual(contentOf(server, alice), before);
    assert.deepEqual([asked[0].keys.mode, asked[0].capture.context.before, asked[0].capture.page.title], ['passage', 'So it works.', 'How to speak']);
  });

  test('a sentence of one or two words is a passage too', async () => {
    const server = openServer({ quota: ROOMY });
    const asked = says(server, () => ANSWER);
    await ask(server, server.signUp('alice'), sentence('Thank you'));
    assert.equal(asked[0].keys.mode, 'passage');
    assert.equal(used(server, project()), 3);
  });

  test('a caller with fewer than three lookups left is refused, and nothing moves', async () => {
    const server = openServer({ quota: { ...ROOMY, guestLifetime: 5, personalPerDay: 5 } });
    const asked = says(server, () => ANSWER);
    const alice = server.signUp('alice');
    await ask(server, alice);
    await ask(server, guest('g1'));
    const before = funds(server);
    assert.equal(await codeOf(ask(server, alice)), 'quota_exhausted');
    assert.equal(await codeOf(ask(server, guest('g1'))), 'anonymous_limit_reached');
    assert.deepEqual(funds(server), before);
    assert.equal(asked.length, 2);
  });

  test('the same id runs once', async () => {
    const server = openServer({ quota: ROOMY });
    let go = (): void => {};
    const asked = says(server, async function* () {
      await new Promise<void>((resolve) => { go = resolve; });
      yield* ANSWER;
    });
    const alice = server.signUp('alice');
    const draft = sentence();
    const first = ask(server, alice, draft);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await codeOf(ask(server, alice, draft)), 'in_progress');
    go();
    await first;
    assert.equal(await codeOf(ask(server, alice, draft)), 'already_processed');
    assert.equal(asked.length, 1);
  });

  for (const sent of [false, true]) {
    test(`a call that failed ${sent ? 'once sent' : 'before it was sent'}, with nothing written, takes no lookup, and can be pressed again`, async () => {
      const server = openServer({ quota: ROOMY });
      says(server, () => [{ type: 'failed', code: 'provider_unavailable', sent }]);
      for (const session of [server.signUp('alice'), guest('g1')]) {
        const draft = sentence();
        assert.equal(await codeOf(ask(server, session, draft)), 'provider_unavailable');
        assert.equal(entry(server, draft.id), null);
      }
      assert.deepEqual(live(funds(server)), {});
    });
  }

  test('a call that failed after the AI had started to answer keeps its units', async () => {
    const server = openServer({ quota: ROOMY });
    const asked = says(server, () => [{ type: 'section', key: 'translation', label: 'Dịch', append: 'Mọi' }, { type: 'failed', code: 'provider_unavailable', sent: true, wrote: true }]);
    const alice = server.signUp('alice');
    const draft = sentence();
    assert.equal(await codeOf(ask(server, alice, draft)), 'provider_unavailable');
    assert.deepEqual([entry(server, draft.id)?.outcome, used(server, personal(alice)), used(server, project())], ['aborted', 3, 3]);
    assert.equal(asked[0].maxTokens, 1024);
  });

  for (const [what, event] of [['refuses', end('', 'refused')], ['answers nothing', end('  ')], ['is cut for length', end(VIETNAMESE, 'max_tokens')]] as const) {
    test(`an AI that ${what} did its work: no translation, and the units stay`, async () => {
      const server = openServer({ quota: ROOMY });
      says(server, () => [event]);
      const alice = server.signUp('alice');
      assert.equal(await codeOf(ask(server, alice)), 'provider_refused');
      assert.equal(used(server, personal(alice)), 3);
    });
  }

  test('a caller who leaves cancels the call and pays for it', async () => {
    const server = openServer({ quota: ROOMY });
    says(server, async function* (signal) {
      if (!signal.aborted) await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      yield { type: 'failed', code: 'provider_unavailable', sent: true };
    });
    const alice = server.signUp('alice');
    const gone = new AbortController();
    const draft = sentence();
    const asked = codeOf(ask(server, alice, draft, gone.signal));
    gone.abort();
    assert.equal(await asked, 'provider_unavailable');
    assert.deepEqual([entry(server, draft.id)?.outcome, used(server, personal(alice))], ['aborted', 3]);
  });

  test('a deleted account gets unauthenticated, and an instance with no key project_quota_off', async () => {
    const server = openServer({ quota: ROOMY });
    const asked = says(server, () => ANSWER);
    const alice = server.signUp('alice');
    server.store.write((tx) => tx.accounts.deleteUser(userOf(alice)));
    assert.equal(await codeOf(ask(server, alice)), 'unauthenticated');
    assert.equal(asked.length, 0);
    const bare = openServer({ quota: null });
    assert.equal(await codeOf(ask(bare, bare.signUp('bob'))), 'project_quota_off');
  });

  test('a key held at Meng pays first, and a dead one rests and hands over to the quota', async () => {
    const server = heldServer({ quota: ROOMY });
    const alice = server.signUp('alice');
    deposit(server, alice);
    server.says = ANSWER;
    server.poolSays = ANSWER;
    assert.equal((await ask(server, alice)).payer, 'held_key');
    assert.deepEqual([spent(server, alice), used(server, personal(alice))], [{ microUsd: COST, lookups: 1 }, 0]);
    server.says = BUSY;
    assert.equal((await ask(server, alice)).payer, 'personal_quota');
    assert.equal(keyOf(server, alice).restUntil, null);
    server.says = DEAD;
    assert.equal((await ask(server, alice)).payer, 'personal_quota');
    assert.equal(keyOf(server, alice).restUntil, server.now + HELD_KEY.restMs);
    assert.deepEqual(server.asked, ['held Lm4q', 'held Lm4q', 'pool', 'held Lm4q', 'pool']);
    assert.equal(used(server, personal(alice)), 6);
  });

  test('a key that is refused or out of credit is an AI that is not there, whoever holds it', async () => {
    const server = heldServer({ quota: ROOMY });
    const alice = server.signUp('alice');
    deposit(server, alice);
    for (const failed of [DEAD, POOR]) {
      server.says = failed;
      server.poolSays = failed;
      for (const session of [alice, guest('g1')]) assert.equal(await codeOf(ask(server, session)), 'provider_unavailable');
    }
    assert.deepEqual(server.asked, ['held Lm4q', 'pool', 'pool', 'pool', 'pool']);
  });

  test('a held key that failed midway does not go on to the quota, and keeps what it may have cost', async () => {
    const server = heldServer({ quota: ROOMY });
    const alice = server.signUp('alice');
    deposit(server, alice);
    server.says = CUT;
    assert.equal(await codeOf(ask(server, alice)), 'provider_unavailable');
    assert.deepEqual(server.asked, ['held Lm4q']);
    assert.deepEqual(spent(server, alice), { microUsd: HELD_KEY.holdMicroUsd, lookups: 1 });
    assert.equal(used(server, personal(alice)), 0);
  });

  test('a fault of the server leaves no call open', async () => {
    const server = openServer({ quota: ROOMY });
    says(server, () => { throw new Error('a bug'); });
    const draft = sentence();
    await assert.rejects(ask(server, server.signUp('alice'), draft), /a bug/);
    assert.equal(entry(server, draft.id)?.outcome, 'aborted');
  });
});
