import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { LibraryReads, LookupQuery, WordQuery } from '@meng/domain';
import { openSqliteStore } from '@meng/store-sqlite';
import { BIG, seedVault, testerOf } from './seed.ts';

/** Usage: `bun tests/reads/perf.ts [--db <file>] [--big] [--unanswered]`. Times `store.read.library(user)` of store-sqlite on a vault of 50,000 lookups
 *  and exits 1 when a p99 is over `BUDGET`.
 *  `--db <file>`: read a vault seeded before instead of seeding a new one.
 *  `--big`: add a word with 50,000 lookups and time its page, `word` and `lookups({ lemma })`, with no budget.
 *  `--unanswered`: seed no answers. */
const { values: args } = parseArgs({ options: { db: { type: 'string' }, big: { type: 'boolean', default: false }, unanswered: { type: 'boolean', default: false } } });
const BUDGET = { pageP99: 20, searchP99: 250 };
const PAGE = 500;

const dir = args.db === undefined ? mkdtempSync(join(tmpdir(), 'meng-reads-perf-')) : null;
const file = args.db ?? join(dir as string, 'vault.sqlite');
const shape = { ...(args.big ? { lookups: 100_000, lemmas: 8333, big: 50_000 } : { lookups: 50_000, lemmas: 8333, big: 0 }), answered: args.unanswered ? 0 : 0.95 };
if (dir !== null) {
  const started = performance.now();
  seedVault(file, shape);
  console.log(`seeded ${JSON.stringify(shape)} in ${Math.round(performance.now() - started)} ms`);
}
const store = openSqliteStore(file);
const library: LibraryReads = store.read.library(testerOf(store));

const quantile = (sorted: number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
function report(name: string, samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const p99 = quantile(sorted, 0.99);
  console.log(`${name.padEnd(22)} n=${String(sorted.length).padStart(3)}  median ${quantile(sorted, 0.5).toFixed(2)}  p95 ${quantile(sorted, 0.95).toFixed(2)}  p99 ${p99.toFixed(2)}  max ${sorted[sorted.length - 1].toFixed(2)} ms`);
  return p99;
}
async function timed<T>(run: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const started = performance.now();
  const value = await run();
  return { ms: performance.now() - started, value };
}

const SORTS: WordQuery['sort'][] = ['most_looked', 'recent', 'alpha'];
async function pages(count: number): Promise<number[]> {
  const cursors = new Map<WordQuery['sort'], string | null>(SORTS.map((sort) => [sort, null]));
  const samples: number[] = [];
  for (let i = 0; samples.length < count; i++) {
    const sort = SORTS[i % SORTS.length];
    const { ms, value } = await timed(() => library.words({ sort, cursor: cursors.get(sort) ?? null, limit: PAGE }));
    cursors.set(sort, value.next);
    if (value.items.length === PAGE) samples.push(ms);
  }
  return samples;
}
const WORD_SEARCHES = ['chba', 'ed', 'zzqx', 'mưng', 'ing'];
const LOOKUP_SEARCHES: Array<Omit<LookupQuery, 'cursor' | 'limit'>> = [
  { hidden: 'exclude', search: 'câu 17' }, { hidden: 'include', search: 'zzqx' }, { hidden: 'exclude', search: 'nghĩa của chba' }, { hidden: 'exclude', mode: 'passage', search: 'ưu' },
];
async function searches(count: number): Promise<{ words: number[]; lookups: number[] }> {
  const out = { words: [] as number[], lookups: [] as number[] };
  for (let i = 0; i < count; i++) {
    if (i % 2 === 0) {
      const search = WORD_SEARCHES[(i / 2) % WORD_SEARCHES.length];
      out.words.push((await timed(() => library.words({ sort: SORTS[i % 3], cursor: null, limit: PAGE, search }))).ms);
    } else {
      const query = LOOKUP_SEARCHES[((i - 1) / 2) % LOOKUP_SEARCHES.length];
      out.lookups.push((await timed(() => library.lookups({ ...query, cursor: null, limit: PAGE }))).ms);
    }
  }
  return out;
}

try {
  await pages(30);
  await searches(10);
  const pageP99 = report('words page (500 rows)', await pages(200));
  const searched = await searches(100);
  report('  words search', searched.words);
  report('  lookups search', searched.lookups);
  const searchP99 = report('search (all)', [...searched.words, ...searched.lookups]);
  if (args.big) {
    const repeat = async (run: () => Promise<unknown>): Promise<number[]> => {
      const out: number[] = [];
      for (let i = 0; i < 20; i++) out.push((await timed(run)).ms);
      return out;
    };
    const big = (await library.word(BIG))?.summary.lookups;
    if (big !== shape.big) throw new Error(`the big word has ${big} candidates, not ${shape.big}`);
    report('page with big word', await repeat(() => library.words({ sort: 'most_looked', cursor: null, limit: PAGE })));
    report('word(big)', await repeat(() => library.word(BIG)));
    let cursor: string | null = null;
    report('lookups({ lemma: big })', await repeat(async () => {
      cursor = (await library.lookups({ hidden: 'exclude', lemma: BIG, cursor, limit: PAGE })).next;
    }));
  }
  const over = args.big ? [] : [pageP99 > BUDGET.pageP99 && `page p99 ${pageP99.toFixed(2)} > ${BUDGET.pageP99} ms`, searchP99 > BUDGET.searchP99 && `search p99 ${searchP99.toFixed(2)} > ${BUDGET.searchP99} ms`].filter(Boolean);
  if (over.length > 0) {
    console.error(`over budget: ${over.join('; ')}`);
    process.exitCode = 1;
  }
} finally {
  store.close();
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
}
