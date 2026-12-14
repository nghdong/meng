import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Gate } from '@meng/core';
import type { QuotaConfig, Session } from '@meng/domain';
import {
  QUOTA, answered, call, capture, change, close, draft, entry, funds, gate, guest, hold, lifetime, lookupIn, openServer, personal, pool, project, used, vaultFor,
} from './harness.ts';
import type { Server } from './harness.ts';

const unanswered = (opened: Gate): string => {
  assert.ok(opened.kind === 'settled' && opened.outcome.kind === 'unanswered', JSON.stringify(opened));
  return String(opened.outcome.error.code);
};
const fill = (server: Server, session: Session, count: number): void => {
  for (let i = 0; i < count; i++) assert.equal(call(server, session, capture(`word${i}`, `Sentence ${i}.`)).gate.kind, 'reserved');
};

describe('Test 5: the gate under contention', () => {
  for (const who of ['a user', 'a guest'] as const) {
    test(`50 overlapping lookups by ${who} with one capture.id call the AI once and get 409 in_progress 49 times`, () => {
      const server = openServer();
      const session = who === 'a user' ? server.signUp('alice') : guest('g1');
      const source = capture();
      const gates = Array.from({ length: 50 }, () => gate(server, session, source));
      const reserved = gates.filter((opened) => opened.kind === 'reserved');
      assert.equal(reserved.length, 1);
      assert.deepEqual(gates.filter((opened) => opened.kind === 'refused').map((opened) => opened.kind === 'refused' && opened.error.code), Array(49).fill('in_progress'));
      assert.equal(used(server, who === 'a user' ? personal(session) : lifetime(session)), 1);
      close(server, session, source, hold(reserved[0]), answered());
      const again = gate(server, session, source);
      if (who === 'a user') assert.ok(again.kind === 'settled' && again.outcome.kind === 'replayed' && again.outcome.by === source.id);
      else assert.ok(again.kind === 'refused' && again.error.code === 'already_processed');
    });
  }

  test('the lookup past the personal cap is refused, no counter moves, and the user keeps a lookup with no answer', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    fill(server, alice, QUOTA.personalPerDay);
    const before = funds(server);
    const over = capture('over', 'One more.');
    const opened = gate(server, alice, over);
    assert.equal(unanswered(opened), 'quota_exhausted');
    assert.ok(opened.kind === 'settled' && opened.outcome.kind === 'unanswered');
    assert.equal(opened.outcome.error.retryAt, Date.UTC(2026, 10, 23));
    assert.equal(lookupIn(opened.outcome.entities ?? [], over.id)?.type, 'lookup');
    assert.deepEqual(funds(server), before);
    assert.equal(entry(server, over.id), null);
  });

  const counters: Array<[string, Partial<QuotaConfig>, (server: Server) => Session[], string]> = [
    ['the guest lifetime counter', {}, () => [guest('g1'), guest('g1')], 'anonymous_limit_reached'],
    ['the guest pool counter', { guestLifetime: 100 }, () => ['a', 'b', 'c', 'd', 'e'].map((id) => guest(id)), 'anonymous_limit_reached'],
    ['the project counter', { guestLifetime: 100, anonymousPoolPerDay: 100 }, () => Array.from({ length: 8 }, (_, i) => guest(`p${i}`)), 'budget_paused'],
  ];
  for (const [name, limits, sessions, code] of counters) {
    test(`a guest refused by ${name} moves none of the three counters`, () => {
      const server = openServer({ quota: { ...QUOTA, ...limits } });
      for (const session of sessions(server)) assert.equal(call(server, session, capture()).gate.kind, 'reserved');
      const before = funds(server);
      const last = guest(name === 'the guest lifetime counter' ? 'g1' : 'newcomer');
      const over = capture();
      assert.equal(unanswered(gate(server, last, over)), code);
      assert.deepEqual(funds(server), before);
      assert.equal(entry(server, over.id), null);
    });
  }

  test('the project counter refuses a user too, after the personal one, and a passage needs room for its weight', () => {
    const server = openServer({ quota: { ...QUOTA, personalPerDay: 100, projectPerMonth: 4 } });
    const alice = server.signUp('alice');
    fill(server, alice, 2);
    const passage = capture('The dog ran home, and then it slept for a long time.', 'The dog ran home, and then it slept for a long time.');
    const before = funds(server);
    assert.equal(unanswered(gate(server, alice, passage)), 'budget_paused');
    assert.deepEqual(funds(server), before);
    assert.equal(call(server, alice, capture('word', 'Fits in.')).gate.kind, 'reserved');
    assert.equal(used(server, project()), 3);

    const both = openServer({ quota: { ...QUOTA, personalPerDay: 1, projectPerMonth: 1 } });
    const bob = both.signUp('bob');
    fill(both, bob, 1);
    assert.equal(unanswered(gate(both, bob, capture())), 'quota_exhausted');
  });

  test('an instance with no project key answers project_quota_off, saves the lookup of a user, and writes nothing to the ledger', () => {
    const server = openServer({ quota: null });
    const alice = server.signUp('alice');
    const source = capture();
    const opened = gate(server, alice, source);
    assert.equal(unanswered(opened), 'project_quota_off');
    assert.ok(opened.kind === 'settled' && opened.outcome.kind === 'unanswered' && lookupIn(opened.outcome.entities ?? [], source.id)?.type === 'lookup');
    const atGuest = gate(server, guest('g1'), capture());
    assert.ok(atGuest.kind === 'settled' && atGuest.outcome.kind === 'unanswered' && atGuest.outcome.entities === null);
    assert.equal(entry(server, source.id), null);
    assert.deepEqual(funds(server), {});
  });

  test('a BYOK draft that arrived first makes the quota lookup with its id a replay, with no AI call', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    for (const kind of ['explained', 'none'] as const) {
      const source = capture(`${kind}word`, `A ${kind} sentence.`);
      assert.equal(vault.commitDrafts([draft(source, kind)]).verdicts[0]?.status, 'saved');
      const before = entry(server, source.id);
      const { gate: opened } = call(server, alice, source);
      assert.ok(opened.kind === 'settled' && opened.outcome.kind === 'replayed' && opened.outcome.by === source.id, JSON.stringify(opened));
      assert.deepEqual(entry(server, source.id), before);
    }
    assert.equal(server.aiCalls, 0);
    assert.deepEqual(funds(server), {});
  });

  test('a lookup at a place that already has an answer is replayed, and one at the same spot reuses the answer, with no AI call', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const first = capture('ran', 'The dog ran home.');
    assert.equal(call(server, alice, first).gate.kind, 'reserved');
    const again = { ...capture('ran', 'The dog ran home.'), anchor: first.anchor };
    const replayed = gate(server, alice, again);
    assert.ok(replayed.kind === 'settled' && replayed.outcome.kind === 'replayed' && replayed.outcome.by === first.id, JSON.stringify(replayed));
    const elsewhere = capture('ran', 'The dog ran home.', { kind: 'web', url: 'https://example.com/b', title: 'B' });
    const reused = gate(server, alice, elsewhere);
    assert.ok(reused.kind === 'settled' && reused.outcome.kind === 'reused', JSON.stringify(reused));
    const saved = lookupIn(reused.outcome.entities, elsewhere.id);
    assert.ok(saved?.type === 'lookup' && saved.value.reusedFrom === first.id && saved.value.answer?.kind === 'word');
    assert.equal(entry(server, elsewhere.id), null);
    assert.equal(server.aiCalls, 1);
    assert.equal(call(server, alice, capture('ran', 'The dog ran home.'), answered(), true).gate.kind, 'reserved');
  });

  test('the gate and a draft replay an answer at a place only while it is among the 250 newest lookups there that related returns', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const vault = vaultFor(server, alice);
    const old = capture('ran', 'The dog ran home.');
    assert.equal(vault.commitDrafts([draft(old, 'explained')]).verdicts[0]?.status, 'saved');
    const addHidden = (from: number, to: number): void => {
      const newer = Array.from({ length: to - from }, (_, i) => capture('ran', `Lap ${from + i} ran.`));
      assert.ok(vault.commitDrafts(newer.map((source) => draft(source, 'explained'))).verdicts.every((verdict) => verdict.status === 'saved'));
      const hidden = vault.append(newer.map((source) => change({ kind: 'lookup.hidden', lookupId: source.id, hidden: true })));
      assert.ok(hidden.results.every((result) => result.status === 'applied'));
    };

    addHidden(0, 249);
    const inside = gate(server, alice, capture('ran', 'The dog ran home.'));
    assert.ok(inside.kind === 'settled' && inside.outcome.kind === 'replayed' && inside.outcome.by === old.id, JSON.stringify(inside));
    const pushed = capture('ran', 'The dog ran home.');
    assert.deepEqual(vault.commitDrafts([draft(pushed, 'none')]).verdicts, [{ id: pushed.id, status: 'replayed', by: old.id }]);

    addHidden(249, 250);
    assert.equal(gate(server, alice, capture('ran', 'The dog ran home.')).kind, 'reserved');
    assert.equal(vault.commitDrafts([draft(capture('ran', 'The dog ran home.'), 'none')]).verdicts[0]?.status, 'saved');
  });

  test('a lookup id that a guest already ran is already_processed for anyone', () => {
    const server = openServer();
    const source = capture();
    assert.equal(call(server, guest('g1'), source).gate.kind, 'reserved');
    const opened = gate(server, server.signUp('bob'), source);
    assert.ok(opened.kind === 'refused' && opened.error.code === 'already_processed');
    assert.equal(used(server, pool()), 1);
  });
});
