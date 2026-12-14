import type { SQLQueryBindings } from 'bun:sqlite';
import type { LookupQuery, UserId } from '@meng/domain';
import { foldSearch, pageKeyOfQuery } from '@meng/domain';

/** A JS function registered on the connection, because SQL LIKE and LOWER fold only ASCII and treat `%` and `_` as wildcards. */
export const INCLUDES = 'meng_includes';
const CANDIDATES = 'FROM lookups INDEXED BY ix_lookups_lemma WHERE user_id = ? AND lemma IS NOT NULL AND hidden = 0';
const STATS_COLUMNS = 'lemma, COUNT(DISTINCT spot_key) AS spots, COUNT(*) AS lookups, MAX(captured_at) AS last_lookup_at';
const LIBRARY_LOOKUP_COLUMNS = 'id, rev, erased_at, lemma, hidden, facts';
export const LIBRARY_SQL = {
  wordStats: `SELECT ${STATS_COLUMNS} ${CANDIDATES} GROUP BY lemma`,
  oneWordStats: `SELECT ${STATS_COLUMNS} ${CANDIDATES} AND lemma = ? GROUP BY lemma`,
  searchedLemmas: `SELECT DISTINCT lemma ${CANDIDATES} AND ${INCLUDES}(?, facts ->> '$.text')`,
  meaning: `SELECT facts ->> '$.answer.meaning' AS meaning FROM lookups INDEXED BY ix_lookups_meaning
    WHERE user_id = ? AND lemma = ? AND hidden = 0 AND facts ->> '$.answer.kind' = 'word' ORDER BY id DESC LIMIT 1`,
  forms: 'SELECT spot_key FROM lookups INDEXED BY ix_lookups_lemma_id WHERE user_id = ? AND lemma = ? ORDER BY id DESC',
  allWords: 'SELECT lemma, rev, status FROM words WHERE user_id = ?',
  wordsByKey: 'SELECT lemma, rev, status FROM words WHERE user_id = ? AND lemma IN (SELECT value FROM json_each(?))',
  word: 'SELECT lemma, rev, status FROM words WHERE user_id = ? AND lemma = ?',
  dictionaryByKey: 'SELECT word_key, rev, entry FROM dictionary WHERE user_id = ? AND word_key IN (SELECT value FROM json_each(?))',
  ignoreRules: 'SELECT scope, value, rev, subdomains, ignored FROM ignore_rules WHERE user_id = ?',
  /** Partial-index conditions are written as literals, so SQLite can see that the query falls inside the index. */
  lookups(owner: UserId, query: Omit<LookupQuery, 'limit'>, limit: number): { sql: string; params: SQLQueryBindings[] } {
    const where = ['user_id = ?', 'erased_at IS NULL'];
    const params: SQLQueryBindings[] = [owner];
    const index = query.page !== undefined ? 'ix_lookups_page' : query.lemma !== undefined ? 'ix_lookups_lemma_id'
      : query.hidden === 'only' ? 'ix_lookups_hidden' : query.mode === 'passage' ? 'ix_lookups_passage' : null;
    if (query.mode !== undefined) where.push(query.mode === 'passage' ? "mode = 'passage'" : "mode = 'word'");
    if (query.hidden !== 'include') where.push(query.hidden === 'only' ? 'hidden = 1' : 'hidden = 0');
    if (query.lemma !== undefined) { where.push('lemma = ?'); params.push(query.lemma); }
    if (query.page !== undefined) { where.push('page_key = ?'); params.push(pageKeyOfQuery(query.page)); }
    if (query.cursor !== null) { where.push('id < ?'); params.push(query.cursor); }
    if (query.search !== undefined) {
      where.push(`${INCLUDES}(?, facts ->> '$.text', facts ->> '$.context.sentence',
        CASE facts ->> '$.answer.kind' WHEN 'word' THEN facts ->> '$.answer.meaning' WHEN 'passage' THEN facts ->> '$.answer.translation' END)`);
      params.push(foldSearch(query.search));
    }
    const from = index === null ? 'lookups' : `lookups INDEXED BY ${index}`;
    return { sql: `SELECT ${LIBRARY_LOOKUP_COLUMNS} FROM ${from} WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`, params: [...params, limit + 1] };
  },
};
