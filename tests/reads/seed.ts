import { parseArgs } from 'node:util';
import type { Store } from '@meng/core';
import { quotaKeyOf } from '@meng/core/accounts';
import type { Answer, DictionaryEntry, Entity, IgnoreRule, LemmaKey, Lookup, LookupId, PageRef, Rev, Timestamp, UserId, Word, WordKey } from '@meng/domain';
import { WORD_STATUSES, captureOf, deriveKeys, lemmaKey, newLookupId } from '@meng/domain';
import { openSqliteStore } from '@meng/store-sqlite';

/** Usage: `bun tests/reads/seed.ts --db <file> --lookups 50000 [--lemmas 8000] [--big 50000] [--answered 0.95] [--page <url> --on-page 500]`.
 *  Seeds the vault of the Google identity 'tester', the account the fake Google signs in to by default.
 *  `--big N`: N of the `--lookups` lookups belong to the word 'big'.
 *  `--answered F`: the share of lookups that have an answer.
 *  `--page <url> --on-page N`: the first N lookups are on the web page `url`. */

export const TESTER = { provider: 'google', subject: 'tester' } as const;
export function testerOf(store: Store): UserId {
  return store.write((tx) => tx.accounts.findOrCreateUser(TESTER, quotaKeyOf(tx.accounts.quotaSalt(), TESTER), 'tester@example.test').user);
}

export function putEntities(store: Store, user: UserId, entities: Entity[]): void {
  for (let start = 0; start < entities.length; start += 1000) {
    store.write((tx) => {
      const vault = tx.vault(user);
      for (const entity of entities.slice(start, start + 1000)) {
        switch (entity.type) {
          case 'lookup': vault.putLookup(entity.value, { keys: deriveKeys(captureOf(entity.value)), raw: null, keptAt: entity.value.capturedAt }); break;
          case 'lookup.erased': vault.eraseLookup(entity.value); break;
          case 'word': vault.putWord(entity.value); break;
          case 'dictionary': vault.putDictionary(entity.value); break;
          case 'ignore': vault.putIgnoreRule(entity.value); break;
        }
      }
    });
  }
}

export interface VaultShape { lookups: number; lemmas: number; big: number; answered?: number; onPage?: { url: string; lookups: number } }
export const BIG = lemmaKey('big');
const T0 = Date.UTC(2024, 0, 1);
const SPAN_MS = 2 * 365 * 86_400_000;
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
const SYLLABLES = ['ba', 'ch', 'đi', 'kh', 'lo', 'mư', 'ng', 'ph', 'qu', 'ră', 'so', 'th', 'tr', 'vê', 'xu', 'yê', 'an', 'em', 'ôi', 'ưu'];
const nameOf = (rank: number): string => {
  let name = '';
  for (let n = rank + SYLLABLES.length; n > 0; n = Math.floor(n / SYLLABLES.length)) name += SYLLABLES[n % SYLLABLES.length];
  return name;
};
const filler = (words: number, next: () => number): string =>
  Array.from({ length: words }, () => SYLLABLES[Math.floor(next() * SYLLABLES.length)] + SYLLABLES[Math.floor(next() * SYLLABLES.length)]).join(' ');

export function vaultEntities(shape: VaultShape): Entity[] {
  const next = random(0x5eed);
  const entities: Entity[] = [];
  let rev = 0;
  const push = (entity: Entity) => entities.push(entity);
  const nextRev = (): Rev => ++rev as Rev;
  const normal = shape.lookups - shape.big;
  const weights = Array.from({ length: shape.lemmas }, (_, i) => 1 / (i + 1));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const plan: LemmaKey[] = [];
  for (const [i, weight] of weights.entries()) for (let n = Math.max(1, Math.round((weight / total) * normal)); n > 0 && plan.length < normal; n--) plan.push(lemmaKey(nameOf(i)));
  while (plan.length < normal) plan.push(lemmaKey(nameOf(Math.floor(next() * shape.lemmas))));
  for (let i = 0; i < shape.big; i++) plan.push(BIG);
  for (let i = plan.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [plan[i], plan[j]] = [plan[j], plan[i]];
  }
  const forms = new Set<WordKey>();
  const onPage = (i: number, drawn: PageRef): PageRef =>
    (shape.onPage !== undefined && i < shape.onPage.lookups ? { kind: 'web', url: shape.onPage.url, title: 'Trang đo' } : drawn);
  const pages: PageRef[] = Array.from({ length: 2000 }, (_, i) =>
    (i % 10 === 0 ? { kind: 'pdf', fingerprint: `fp${i}`, url: null, title: `Tài liệu ${i}`, pageIndex: i % 7 } : { kind: 'web', url: `https://bao.example/bai-${i}?utm_source=feed`, title: `Bài báo ${i}` }));
  for (const [i, lemma] of plan.entries()) {
    const at = (T0 + Math.floor((i / plan.length) * SPAN_MS)) as Timestamp;
    const id: LookupId = newLookupId(at);
    const isBig = lemma === BIG;
    const passage = next() < 0.05 && !isBig;
    const form = passage ? '' : next() < 0.7 ? lemma : `${lemma}${['s', 'ed', 'ing'][Math.floor(next() * 3)]}`;
    const text = passage ? filler(12, next) : form;
    const sentence = `${filler(8, next)} ${text} ${filler(8, next)} câu ${Math.floor(next() * 40)}.`;
    const paragraph = `${filler(40, next)} ${sentence} ${filler(40, next)}`;
    const answer: Answer | null = next() >= (shape.answered ?? 0.95) ? null : passage
      ? { kind: 'passage', contract: 'passage@1', translation: filler(30, next), sections: [{ key: 'notes', label: 'Ghi chú', text: filler(60, next) }] }
      : { kind: 'word', contract: 'word@1', meaning: `nghĩa của ${form}`, lemma, sections: [{ key: 'explanation', label: 'Giải thích', text: filler(60, next) }, { key: 'example', label: 'Ví dụ', text: filler(30, next) }] };
    const base = {
      id, capturedAt: at, committedAt: (at + 500) as Timestamp, text, context: { sentence, paragraph, before: filler(25, next), after: filler(25, next) },
      page: onPage(i, pages[Math.floor(next() * pages.length)]!), anchor: { exact: text, prefix: filler(4, next), suffix: filler(4, next) }, answer, aiError: null,
      receipt: answer === null ? null : { payer: 'personal_quota', provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 900, output: 300, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: 120 },
      reusedFrom: null, rev: nextRev(), hidden: next() < 0.03 && !isBig,
    } as const;
    const lookup: Lookup = passage ? { ...base, mode: 'passage', lemma: null } : { ...base, mode: 'word', lemma };
    push({ type: 'lookup', value: lookup });
    if (next() < 0.01 && !isBig) push({ type: 'lookup.erased', value: { id, rev: nextRev(), erasedAt: (at + 1000) as Timestamp } });
    if (!passage) forms.add(form as WordKey);
  }
  for (let i = 0; i < shape.lemmas; i += 2) {
    push({ type: 'word', value: { lemma: lemmaKey(nameOf(i)), rev: nextRev(), status: WORD_STATUSES[i % 3] } satisfies Word });
  }
  for (const form of forms) {
    push({ type: 'dictionary', value: {
      wordKey: form, rev: nextRev(), sources: ['google_gtx'], translation: `dịch ${form}`, phonetic: `/${form}/`,
      senses: [{ pos: 'verb', terms: [form] }], definitions: [], fetchedAt: T0 as Timestamp,
    } satisfies DictionaryEntry });
  }
  for (let i = 0; i < 40; i++) {
    push({ type: 'ignore', value: { scope: i % 2 === 0 ? 'host' : 'page', value: i % 2 === 0 ? `host${i}.example` : `https://bao.example/bai-${i}`, subdomains: i % 4 === 0, ignored: i % 3 !== 0, rev: nextRev() } satisfies IgnoreRule });
  }
  return entities;
}

export function seedVault(file: string, shape: VaultShape): UserId {
  const store = openSqliteStore(file);
  try {
    const user = testerOf(store);
    putEntities(store, user, vaultEntities(shape));
    return user;
  } finally {
    store.close();
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    db: { type: 'string' }, lookups: { type: 'string', default: '50000' }, lemmas: { type: 'string' }, big: { type: 'string', default: '0' }, answered: { type: 'string', default: '0.95' },
    page: { type: 'string' }, 'on-page': { type: 'string', default: '0' },
  } });
  if (values.db === undefined) throw new Error('usage: bun tests/reads/seed.ts --db <file> --lookups 50000 [--lemmas 8000] [--big 50000] [--answered 0.95]');
  const lookups = Number(values.lookups);
  const big = Number(values.big);
  if (!(big >= 0 && big <= lookups)) throw new Error('--big must be between 0 and --lookups');
  const lemmas = Number(values.lemmas ?? Math.max(1, Math.round((lookups - big) / 6)));
  const started = performance.now();
  const answered = Number(values.answered);
  const onPage = values.page === undefined ? undefined : { url: values.page, lookups: Number(values['on-page']) };
  const user = seedVault(values.db, { lookups, lemmas, big, answered, ...(onPage === undefined ? {} : { onPage }) });
  console.log(JSON.stringify({ db: values.db, user, lookups, lemmas, big, answered, onPage, ms: Math.round(performance.now() - started) }));
}
