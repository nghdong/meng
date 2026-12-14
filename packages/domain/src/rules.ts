import type {
  Answer, Change, DictionaryEntry, Entity, ErasedLookup, ErrorCode, IgnoreRule, ImportEntity, LemmaKey, Lookup, LookupId, LookupKeys, PageKey, PageRef, PlaceKey,
  Timestamp, Word, WordKey,
} from './model.ts';
import { LIMITS, isLemmaKey, lemmaKey, pageKeyOf } from './model.ts';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type Unstamped<E extends Entity = Entity> = E extends { type: infer T; value: infer V } ? { type: T; value: DistributiveOmit<V, 'rev'> } : never;

export interface RecallCandidate { id: LookupId; keys: LookupKeys; answer: Answer | null; hidden: boolean; lemma: LemmaKey | null }
export type Recall = { kind: 'replay'; id: LookupId } | { kind: 'reuse'; from: LookupId; answer: Answer } | { kind: 'none' };
export function decideRecall(candidates: RecallCandidate[], keys: LookupKeys, opts: { force: boolean; aiAvailable: boolean }): Recall {
  if (opts.force) return { kind: 'none' };
  const here = candidates.filter((c) => c.keys.placeKey === keys.placeKey && !c.hidden);
  const replay = newest(here.filter((c) => c.answer !== null)) ?? (opts.aiAvailable ? undefined : newest(here));
  if (replay) return { kind: 'replay', id: replay.id };
  if (keys.mode === 'word') {
    const reuse = newest(candidates.filter((c) => c.keys.spotKey === keys.spotKey && c.answer !== null));
    if (reuse?.answer) return { kind: 'reuse', from: reuse.id, answer: reuse.answer };
  }
  return { kind: 'none' };
}
const newest = <T extends { id: LookupId }>(items: T[]): T | undefined =>
  items.reduce<T | undefined>((best, item) => (best === undefined || item.id > best.id ? item : best), undefined);

export function assignLemma(word: WordKey, answer: Answer | null, sameWord: RecallCandidate[]): LemmaKey {
  const prior = newest(sameWord.filter((c) => c.keys.mode === 'word' && c.keys.wordKey === word && c.lemma !== null));
  return usableAnswerLemma(answer) ?? prior?.lemma ?? lemmaKey(word);
}
function usableAnswerLemma(answer: Answer | null): LemmaKey | null {
  const lemma = answer?.kind === 'word' && answer.lemma !== null ? lemmaKey(answer.lemma) : '';
  return isLemmaKey(lemma) && [...lemma].length <= LIMITS.lemma && lemma.split(' ').length <= 4 ? lemma : null;
}

export interface ChangeScope { word: Word | null; lookup: Lookup | ErasedLookup | null; rule: IgnoreRule | null }
export type Reduction = { status: 'applied'; put: Unstamped[] } | { status: 'rejected'; code: ErrorCode };
export function reduceChange(scope: ChangeScope, change: Change): Reduction {
  switch (change.kind) {
    case 'word.status': {
      const { word } = scope;
      if (word === null) return { status: 'rejected', code: 'not_found' };
      return applied(word.status === change.status ? [] : [{ type: 'word', value: { lemma: word.lemma, status: change.status } }]);
    }
    case 'lookup.lemma': {
      if (!isLemmaKey(change.lemma)) return { status: 'rejected', code: 'invalid_request' };
      const lookup = liveLookup(scope);
      if (lookup === null) return { status: 'rejected', code: 'not_found' };
      if (lookup.mode === 'passage') return { status: 'rejected', code: 'invalid_request' };
      const { rev, ...value } = lookup;
      const put: Unstamped[] = [];
      if (lookup.lemma !== change.lemma) put.push({ type: 'lookup', value: { ...value, lemma: change.lemma } });
      if (scope.word === null) put.push({ type: 'word', value: { lemma: change.lemma, status: 'learning' } });
      return applied(put);
    }
    case 'lookup.hidden': {
      const lookup = liveLookup(scope);
      if (lookup === null) return { status: 'rejected', code: 'not_found' };
      const { rev, ...value } = lookup;
      return applied(lookup.hidden === change.hidden ? [] : [{ type: 'lookup', value: { ...value, hidden: change.hidden } }]);
    }
    case 'lookup.erase':
      if (scope.lookup !== null && 'erasedAt' in scope.lookup) return applied([]);
      return applied([{ type: 'lookup.erased', value: { id: change.lookupId, erasedAt: change.at } }]);
    case 'ignore.rule': {
      const { rule } = scope;
      if (rule !== null && rule.subdomains === change.subdomains && rule.ignored === change.ignored) return applied([]);
      return applied([{ type: 'ignore', value: { scope: change.scope, value: change.value, subdomains: change.subdomains, ignored: change.ignored } }]);
    }
  }
}
const applied = (put: Unstamped[]): Reduction => ({ status: 'applied', put });
const liveLookup = ({ lookup }: ChangeScope): Lookup | null => (lookup === null || 'erasedAt' in lookup ? null : lookup);

export type Merge = { status: 'put'; entity: Unstamped } | { status: 'kept' } | { status: 'rejected'; code: ErrorCode };
export function mergeImported(existing: Entity | null, incoming: ImportEntity, now: Timestamp): Merge {
  switch (incoming.type) {
    case 'lookup': {
      const { value } = incoming;
      if (value.mode === 'word' && !isLemmaKey(lemmaKey(value.text))) return INVALID;
      if (value.mode === 'word' && value.lemma !== null && value.lemma !== '' && !isLemmaKey(value.lemma)) return INVALID;
      if (existing !== null) return KEPT;
      if (value.mode === 'passage') return put({ type: 'lookup', value: { ...value, committedAt: now, mode: 'passage', lemma: null } });
      const lemma = (value.lemma === '' ? null : value.lemma) ?? usableAnswerLemma(value.answer) ?? lemmaKey(value.text);
      return put({ type: 'lookup', value: { ...value, committedAt: now, mode: 'word', lemma } });
    }
    case 'word':
      if (!isLemmaKey(incoming.value.lemma)) return INVALID;
      if (existing === null) return put({ type: 'word', value: incoming.value });
      if (existing.type !== 'word' || existing.value.status !== 'learning' || incoming.value.status === 'learning') return KEPT;
      return put({ type: 'word', value: { lemma: existing.value.lemma, status: incoming.value.status } });
    case 'ignore':
      return existing === null ? put({ type: 'ignore', value: incoming.value }) : KEPT;
    case 'dictionary': {
      const clamped = { ...incoming.value, fetchedAt: Math.min(incoming.value.fetchedAt, now) as Timestamp };
      if (existing === null) return put({ type: 'dictionary', value: clamped });
      if (existing.type !== 'dictionary' || !replacesEntry(existing.value, clamped)) return KEPT;
      return put({ type: 'dictionary', value: clamped });
    }
  }
}
const put = (entity: Unstamped): Merge => ({ status: 'put', entity });
const KEPT: Merge = { status: 'kept' };
const INVALID: Merge = { status: 'rejected', code: 'invalid_request' };
function sameContentApartFromFetchedAt(a: Omit<DictionaryEntry, 'rev'>, b: Omit<DictionaryEntry, 'rev'>): boolean {
  const canonical = (entry: Omit<DictionaryEntry, 'rev'>): string => JSON.stringify(entry, (key, value: unknown) => {
    if (key === 'rev' || key === 'fetchedAt') return undefined;
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1))) : value;
  });
  return canonical(a) === canonical(b);
}

/** The page is off when this returns any rule. Turning it back on sends `ignored: false` for each rule returned. */
export function ignoreRulesFor(rules: IgnoreRule[], page: PageRef): IgnoreRule[] {
  const pageKey = pageKeyOf(page);
  const host = page.url === null ? null : hostOf(page.url);
  const matches = (rule: IgnoreRule): boolean => rule.scope === 'page'
    ? pageKeyOfRule(rule.value) === pageKey
    : host !== null && (host === rule.value || (rule.subdomains && host.endsWith(`.${rule.value}`)));
  return rules.filter((rule) => rule.ignored && matches(rule));
}
/** `new URL`, not `URL.parse`: `URL.parse` needs Chrome 126 or Node 22.1. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}
const pageKeyOfRule = (value: string): PageKey => pageKeyOf(value.startsWith('pdf:')
  ? { kind: 'pdf', fingerprint: value.slice('pdf:'.length), url: null, title: '', pageIndex: 0 }
  : { kind: 'web', url: value, title: '' });

export function replacesEntry(existing: Omit<DictionaryEntry, 'rev'>, incoming: Omit<DictionaryEntry, 'rev'>): boolean {
  return incoming.fetchedAt > existing.fetchedAt && existing.sources.every((source) => incoming.sources.includes(source))
    && !sameContentApartFromFetchedAt(existing, incoming);
}

export function bestPerPlace<T extends { id: LookupId; placeKey: PlaceKey; answered: boolean }>(items: T[]): T[] {
  const best = new Map<PlaceKey, T>();
  for (const item of items) {
    const held = best.get(item.placeKey);
    if (held === undefined || (item.answered === held.answered ? item.id > held.id : item.answered)) best.set(item.placeKey, item);
  }
  return [...best.values()];
}
