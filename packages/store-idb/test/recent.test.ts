import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RecentFile } from '@meng/store-idb';
import { RECENT_FILES_CAP, dumpIdbStore, openIdbStore, openRecentFiles } from '@meng/store-idb';
import { fresh } from './fixtures.ts';

const HANG = { timeout: 10_000 };
type Handle = { name: string };
const web = (n: number, at: number): RecentFile<Handle> => ({ id: `web:https://example.edu/${n}.pdf`, name: `${n}.pdf`, source: { kind: 'web', url: `https://example.edu/${n}.pdf` }, fingerprint: `f${n}`, pages: 10, openedAt: at });

test('the recent files come newest first, and opening one again moves it to the top instead of adding a row', HANG, async () => {
  const recent = await openRecentFiles<Handle>(fresh());
  await recent.put(web(1, 100));
  await recent.put({ id: 'local:f2', name: 'Bài đọc.pdf', source: { kind: 'local', handle: { name: 'Bài đọc.pdf' } }, fingerprint: 'f2', pages: 3, openedAt: 200 });
  await recent.put(web(1, 300));
  const rows = await recent.list();
  assert.deepEqual(rows.map((row) => [row.id, row.openedAt]), [['web:https://example.edu/1.pdf', 300], ['local:f2', 200]]);
  assert.deepEqual(rows[1]!.source, { kind: 'local', handle: { name: 'Bài đọc.pdf' } });
  recent.close();
});

test('past the cap the oldest rows go, and a removed row stays removed', HANG, async () => {
  const recent = await openRecentFiles<Handle>(fresh());
  for (let n = 0; n < RECENT_FILES_CAP + 5; n += 1) await recent.put(web(n, 1000 + n));
  const rows = await recent.list();
  assert.equal(rows.length, RECENT_FILES_CAP);
  assert.equal(rows[0]!.name, `${RECENT_FILES_CAP + 4}.pdf`);
  assert.equal(rows.at(-1)!.name, '5.pdf');
  await recent.remove(rows[0]!.id);
  assert.equal((await recent.list())[0]!.name, `${RECENT_FILES_CAP + 3}.pdf`);
  recent.close();
});

test('the recent files share the database with the device store, which keeps working beside them', HANG, async () => {
  const factory = fresh();
  const store = await openIdbStore(factory);
  const recent = await openRecentFiles<Handle>(factory);
  await recent.put(web(7, 5));
  assert.deepEqual((await dumpIdbStore(factory)).recentFiles?.map(({ key }) => key), ['web:https://example.edu/7.pdf']);
  assert.equal(await store.session.current(), null);
  recent.close();
  store.close();
});
