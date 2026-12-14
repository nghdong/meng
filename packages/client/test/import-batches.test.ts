import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importFile } from '@meng/client';
import { BATCH, buildRequest, encodeExportHeader, encodeExportLines } from '@meng/wire';

test('every import batch fits both 200 entities and 1 MiB, and sends every entity once in order', { timeout: 60_000 }, async () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let round = 0; round < 40; round++) {
    const count = 1 + Math.floor(rand() * 900);
    const big = rand() < 0.3;
    const entities = Array.from({ length: count }, (_, n) => ({
      type: 'ignore' as const,
      value: { scope: 'host' as const, value: `h${round}-${n}.${'é'.repeat(Math.floor(rand() * (big ? 40_000 : 3_000)))}`, subdomains: false, ignored: true },
    }));
    if (round === 0) entities.push({ type: 'ignore', value: { scope: 'host', value: 'x'.repeat(BATCH.bodyBytes - 200), subdomains: false, ignored: true } });
    const text = encodeExportHeader({ format: 1, exportedAt: 1 as never, complete: true }) + encodeExportLines(entities as never);
    const sent: unknown[] = [];
    const batches: number[] = [];
    const blob = new Blob([text]);
    await importFile({
      importEntities: async (batch) => {
        const body = buildRequest('POST /v1/vault/import', 'https://x', { entities: batch }).body as string;
        const bytes = new TextEncoder().encode(body).length;
        assert.ok(batch.length <= BATCH.entities, `round ${round}: ${batch.length} entities`);
        assert.ok(bytes <= BATCH.bodyBytes || batch.length === 1, `round ${round}: ${bytes} bytes in ${batch.length}`);
        batches.push(bytes);
        sent.push(...batch);
        return { added: batch.length, rejected: [], entities: [] };
      },
    }, blob);
    assert.deepEqual(sent, entities, `round ${round}: every entity once, in order`);
  }
});
