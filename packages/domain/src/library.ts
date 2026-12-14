import type { Answer, IgnoreRule, LemmaKey, Lookup, LookupId, MengError, PageKey, Timestamp, Word, WordStatus } from './model.ts';
import { pageKeyOf } from './model.ts';
import type { LookupQuery, Page, WordQuery } from './views.ts';

export function compareCodePoints(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return rank(x) - rank(y);
  }
  return a.length - b.length;
}
// A surrogate (D800–DFFF) starts a code point at 0x10000 or above, so it sorts after E000–FFFF.
const rank = (unit: number): number => (unit >= 0xe000 ? unit - 0x800 : unit >= 0xd800 ? unit + 0x2000 : unit);

export const pageLimit = (limit: number, max: number): number => Math.max(1, Math.min(Math.trunc(limit) || 1, max));
export function takePage<T>(after: T[], limit: number, cursorOf: (row: T) => string): Page<T> {
  const items = after.slice(0, limit);
  return { items, next: after.length > limit ? cursorOf(items[items.length - 1]) : null };
}
const invalidCursor = (cursor: string): MengError => ({ code: 'invalid_request', message: `cursor ${JSON.stringify(cursor)} does not belong to this query` });
const parsed = (cursor: string): unknown => {
  try {
    return JSON.parse(cursor);
  } catch {
    return null;
  }
};

export const foldSearch = (search: string | undefined): string | null => (search === undefined ? null : search.toLowerCase());
export const includesFolded = (folded: string, text: string | null | undefined): boolean => typeof text === 'string' && text.toLowerCase().includes(folded);

export const isCandidate = (lookup: Lookup): lookup is Lookup & { mode: 'word'; lemma: LemmaKey } => lookup.mode === 'word' && !lookup.hidden;
export interface WordStats { lemma: LemmaKey; spots: number; lookups: number; lastLookupAt: Timestamp }
export function wordStats(lemma: LemmaKey, candidates: Array<{ spotKey: string; capturedAt: Timestamp }>): WordStats {
  return {
    lemma, spots: new Set(candidates.map((candidate) => candidate.spotKey)).size, lookups: candidates.length,
    lastLookupAt: candidates.reduce((last, candidate) => Math.max(last, candidate.capturedAt), -Infinity) as Timestamp,
  };
}
export function latestMeaning(candidates: Array<{ id: LookupId; answer: Answer | null }>): string | null {
  let best: { id: LookupId; meaning: string } | null = null;
  for (const { id, answer } of candidates) {
    if (answer?.kind === 'word' && (best === null || compareCodePoints(id, best.id) > 0)) best = { id, meaning: answer.meaning };
  }
  return best?.meaning ?? null;
}
export const wordOrDefault = (lemma: LemmaKey, held: Word | null | undefined): Word => held ?? { lemma, rev: 0 as Word['rev'], status: 'learning' };
export const keepsStatus = (statuses: readonly WordStatus[] | undefined, word: Word): boolean =>
  statuses === undefined || (statuses as readonly string[]).includes(word.status);

type WordSort = WordQuery['sort'];
const MEASURE: Record<WordSort, ((row: WordStats) => number) | null> = {
  alpha: null, recent: (row) => row.lastLookupAt, most_looked: (row) => row.spots,
};
type SortKey = [string] | [number, string];
const keyOf = (sort: WordSort, row: WordStats): SortKey => {
  const measure = MEASURE[sort];
  return measure === null ? [row.lemma] : [measure(row), row.lemma];
};
const compareKeys = (a: SortKey, b: SortKey): number =>
  (a.length === 2 && b.length === 2 && a[0] !== b[0] ? b[0] - a[0] : compareCodePoints(a[a.length - 1] as string, b[b.length - 1] as string));
function parseWordCursor(sort: WordSort, cursor: string): SortKey {
  const value = parsed(cursor);
  const ok = Array.isArray(value) && (MEASURE[sort] === null
    ? value.length === 1 && typeof value[0] === 'string'
    : value.length === 2 && Number.isFinite(value[0]) && typeof value[1] === 'string');
  if (!ok) throw invalidCursor(cursor);
  return value as SortKey;
}
export function wordPage(rows: WordStats[], query: Pick<WordQuery, 'sort' | 'cursor'>, limit: number, keep: (row: WordStats) => boolean): { rows: WordStats[]; next: string | null } {
  const from = query.cursor === null ? null : parseWordCursor(query.sort, query.cursor);
  const keyed = rows.filter(keep).map((row) => ({ row, key: keyOf(query.sort, row) })).sort((a, b) => compareKeys(a.key, b.key));
  const after = from === null ? keyed : keyed.filter(({ key }) => compareKeys(key, from) > 0);
  const page = takePage(after, limit, ({ key }) => JSON.stringify(key));
  return { rows: page.items.map(({ row }) => row), next: page.next };
}

export const pageKeyOfQuery = (value: string): PageKey => pageKeyOf(value.startsWith('pdf:')
  ? { kind: 'pdf', fingerprint: value.slice('pdf:'.length), url: null, title: '', pageIndex: 0 }
  : { kind: 'web', url: value, title: '' });
export const searchedTexts = (lookup: Pick<Lookup, 'text' | 'context' | 'answer'>): Array<string | null> => [
  lookup.text, lookup.context.sentence,
  lookup.answer?.kind === 'word' ? lookup.answer.meaning : lookup.answer?.kind === 'passage' ? lookup.answer.translation : null,
];
export function lookupFilter(query: Omit<LookupQuery, 'cursor' | 'limit'>): (lookup: Lookup) => boolean {
  const pageKey = query.page === undefined ? null : pageKeyOfQuery(query.page);
  const folded = foldSearch(query.search);
  return (lookup) => (query.mode === undefined || lookup.mode === query.mode)
    && (query.hidden === 'include' || (query.hidden === 'only') === lookup.hidden)
    && (query.lemma === undefined || lookup.lemma === query.lemma)
    && (pageKey === null || pageKeyOf(lookup.page) === pageKey)
    && (folded === null || searchedTexts(lookup).some((text) => includesFolded(folded, text)));
}
const LOOKUP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Only a lowercase UUID: on ASCII strings, SQLite and IndexedDB order agree. */
export function lookupCursor(cursor: string | null): LookupId | null {
  if (cursor !== null && !LOOKUP_ID.test(cursor)) throw invalidCursor(cursor);
  return cursor as LookupId | null;
}

export function ignoreRulePage(rules: IgnoreRule[], cursor: string | null, limit: number): Page<IgnoreRule> {
  const compare = (a: readonly [string, string], b: readonly [string, string]): number => compareCodePoints(a[0], b[0]) || compareCodePoints(a[1], b[1]);
  const keyOfRule = (rule: IgnoreRule): [string, string] => [rule.scope, rule.value];
  let from: [string, string] | null = null;
  if (cursor !== null) {
    const value = parsed(cursor);
    if (!Array.isArray(value) || value.length !== 2 || value.some((part) => typeof part !== 'string')) throw invalidCursor(cursor);
    from = value as [string, string];
  }
  const sorted = [...rules].sort((a, b) => compare(keyOfRule(a), keyOfRule(b)));
  const after = from === null ? sorted : sorted.filter((rule) => compare(keyOfRule(rule), from) > 0);
  return takePage(after, limit, (rule) => JSON.stringify(keyOfRule(rule)));
}
