import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LemmaKey, LookupQuery, UserId } from '@meng/domain';
import { TRIM_SQL, openSqliteStore } from '../src/index.ts';
import { LIBRARY_SQL } from '../src/library-sql.ts';
import { openToRead, tempFile } from './fixtures.ts';

function planner(run: (plan: (sql: string, ...params: Array<string | number>) => string[]) => void): void {
  const { file, cleanup } = tempFile();
  openSqliteStore(file).close();
  const db = openToRead(file);
  db.function('meng_includes', { varargs: true }, () => 1);
  try {
    run((sql, ...params) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>).map((row) => row.detail));
  } finally {
    db.close();
    cleanup();
  }
}
const owner = 'u1' as UserId;

test('the word list counts on the covering ix_lookups_lemma, the meaning seeks ix_lookups_meaning and the forms ix_lookups_lemma_id, in id order', () => {
  planner((plan) => {
    assert.deepEqual(plan(LIBRARY_SQL.wordStats, owner), ['SEARCH lookups USING COVERING INDEX ix_lookups_lemma (user_id=? AND lemma>?)', 'USE TEMP B-TREE FOR count(DISTINCT)']);
    assert.deepEqual(plan(LIBRARY_SQL.oneWordStats, owner, 'run'), ['SEARCH lookups USING COVERING INDEX ix_lookups_lemma (user_id=? AND lemma=? AND hidden=?)', 'USE TEMP B-TREE FOR count(DISTINCT)']);
    assert.deepEqual(plan(LIBRARY_SQL.searchedLemmas, owner, 'x'), ['SEARCH lookups USING INDEX ix_lookups_lemma (user_id=? AND lemma>?)']);
    assert.deepEqual(plan(LIBRARY_SQL.meaning, owner, 'run'), ['SEARCH lookups USING INDEX ix_lookups_meaning (user_id=? AND lemma=?)']);
    assert.deepEqual(plan(LIBRARY_SQL.forms, owner, 'run'), ['SEARCH lookups USING COVERING INDEX ix_lookups_lemma_id (user_id=? AND lemma=?)']);
    assert.match(plan(LIBRARY_SQL.wordsByKey, owner, '[]').join('\n'), /SEARCH words USING PRIMARY KEY \(user_id=\? AND lemma=\?\)/);
    assert.match(plan(LIBRARY_SQL.dictionaryByKey, owner, '[]').join('\n'), /SEARCH dictionary USING INDEX sqlite_autoindex_dictionary_1 \(user_id=\? AND word_key=\?\)/);
  });
});

test('every lookups filter runs on its index in id order, by priority page, lemma, hidden only, passage, else the primary key', () => {
  const cases: Array<[Omit<LookupQuery, 'limit' | 'cursor'>, string]> = [
    [{ hidden: 'include' }, 'sqlite_autoindex_lookups_1'],
    [{ hidden: 'exclude', mode: 'word' }, 'sqlite_autoindex_lookups_1'],
    [{ hidden: 'only' }, 'ix_lookups_hidden'],
    [{ hidden: 'include', mode: 'passage' }, 'ix_lookups_passage'],
    [{ hidden: 'only', mode: 'passage' }, 'ix_lookups_hidden'],
    [{ hidden: 'exclude', lemma: 'run' as LemmaKey, mode: 'word' }, 'ix_lookups_lemma_id'],
    [{ hidden: 'only', lemma: 'run' as LemmaKey }, 'ix_lookups_lemma_id'],
    [{ hidden: 'include', page: 'https://example.com/a' }, 'ix_lookups_page'],
    [{ hidden: 'only', page: 'pdf:fp', lemma: 'run' as LemmaKey, mode: 'passage' }, 'ix_lookups_page'],
  ];
  planner((plan) => {
    for (const [filters, index] of cases) {
      for (const cursor of [null, '0196a3b2-0000-7000-8000-000000000001']) {
        for (const search of [undefined, 'x']) {
          const query = { ...filters, cursor, ...(search === undefined ? {} : { search }) };
          const { sql, params } = LIBRARY_SQL.lookups(owner, query, 10);
          const steps = plan(sql, ...(params as Array<string | number>));
          assert.equal(steps.length, 1, `${JSON.stringify(query)}: ${steps.join(' | ')}`);
          assert.match(steps[0], new RegExp(`^SEARCH lookups USING INDEX ${index} \\(user_id=\\?`), JSON.stringify(query));
        }
      }
    }
  });
});

test('the trim walks ix_lookups_live in the order the server stored the lookups, with no sort', () => {
  planner((plan) => {
    assert.deepEqual(plan(TRIM_SQL.cut, owner, 30), ['SEARCH lookups USING INDEX ix_lookups_live (user_id=?)']);
    assert.deepEqual(plan(TRIM_SQL.beyond, owner, 0, 'x', 500), ['SEARCH lookups USING INDEX ix_lookups_live (user_id=?)']);
  });
});
