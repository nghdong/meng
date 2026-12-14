import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { recordGuestUsage } from '@meng/core/billing';
import type { Timestamp, TokenUsage, UsageReport } from '@meng/domain';
import { DAY_MS, END_OF_TIME, KNOWN_MODELS, MODEL, T0, openServer } from './harness.ts';
import type { Server } from './harness.ts';

const usage: TokenUsage = { input: 3, output: 4, cacheRead: 1, cacheWrite: 2 };
const reports = (count: number, model: (i: number) => string): UsageReport[] => Array.from({ length: count }, (_, i) => ({ provider: MODEL.provider, model: model(i), usage }));
const report = (server: Server, batch: UsageReport[]): void => server.store.write((tx) => recordGuestUsage(tx.ledger, batch, KNOWN_MODELS, server.now));
const times = (n: number): TokenUsage => ({ input: n * usage.input, output: n * usage.output, cacheRead: n * usage.cacheRead, cacheWrite: n * usage.cacheWrite });

describe('Test 30: usage of people not signed in, server side', () => {
  test('reports for one day, provider and model add into one row, and no ledger row is written', () => {
    const server = openServer();
    for (let i = 0; i < 10; i++) report(server, reports(100, () => MODEL.model));
    report(server, reports(1, () => 'made-up-model'));
    assert.deepEqual(server.store.read.usage('2026-11-22'), [
      { payer: 'byok', model: MODEL.model, lookups: 1_000, usage: times(1_000), costMicroUsd: null },
      { payer: 'byok', model: 'other', lookups: 1, usage: times(1), costMicroUsd: null },
    ]);
    assert.deepEqual(server.store.write((tx) => tx.ledger.reserved(END_OF_TIME)), []);
  });

  test('models the server does not know share one row, so callers cannot grow the table', () => {
    const server = openServer();
    report(server, reports(500, (i) => `made-up-model-${i}`));
    assert.deepEqual(server.store.read.usage('2026-11-22').map((row) => [row.model, row.lookups]), [['other', 500]]);
  });

  test('the day comes from the server clock', () => {
    const server = openServer();
    server.now = (T0 + DAY_MS) as Timestamp;
    report(server, reports(1, () => MODEL.model));
    assert.deepEqual(server.store.read.usage('2026-11-22'), []);
    assert.equal(server.store.read.usage('2026-11-23')[0]?.lookups, 1);
  });
});
