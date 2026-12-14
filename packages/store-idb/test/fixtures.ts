import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import type { DeviceSession } from '@meng/client/extension';
import type { Answer, Capture, DictionaryEntry, DraftResult, ImportEntity, Lookup, LookupId, PageRef, Rev, TextQuoteAnchor, Timestamp, UserId, WordKey } from '@meng/domain';
import { captureOf, deriveKeys, lemmaKey, newLookupId } from '@meng/domain';

export const T0 = Date.UTC(2026, 10, 22, 10, 0, 0) as Timestamp;
export const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story?utm_source=feed', title: 'Story' };
export const fresh = (): IDBFactory => new IDBFactory();

let clock = 0;
export function capture(text: string, options: { page?: PageRef; sentence?: string; anchor?: TextQuoteAnchor | null; id?: LookupId } = {}): Capture {
  const sentence = options.sentence ?? `The dog ${text} home.`;
  return {
    id: options.id ?? newLookupId((T0 + clock++) as Timestamp), text,
    context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' },
    page: options.page ?? PAGE, anchor: options.anchor === undefined ? { exact: text, prefix: 'The dog ', suffix: ' home.' } : options.anchor,
    capturedAt: T0,
  };
}
export const wordAnswer = (meaning: string, lemma: string | null = null): Answer =>
  ({ kind: 'word', contract: 'word@1', meaning, lemma: lemma === null ? null : lemmaKey(lemma), sections: [{ key: 'explanation', label: 'Giải thích', text: meaning }] });
export const explained = (meaning: string): DraftResult => ({
  kind: 'explained', raw: `Nghĩa: ${meaning}`, contract: 'word@1', answer: wordAnswer(meaning),
  receipt: { payer: 'byok', provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: 10 },
});
export const entry = (word: string, fetchedAt: number, translation: string | null, sources: DictionaryEntry['sources'] = ['google_gtx']): Omit<DictionaryEntry, 'rev'> => ({
  wordKey: word as WordKey, sources, translation, phonetic: `/${word}/`, senses: [{ pos: 'verb', terms: [translation ?? word] }], definitions: [],
  fetchedAt: fetchedAt as Timestamp,
});
export function saved(from: Capture, rev: number, options: { answer?: Answer | null; hidden?: boolean; lemma?: string } = {}): Lookup {
  const { id, text, context, page, anchor, capturedAt } = from;
  return {
    id, mode: 'word', capturedAt, committedAt: T0, text, context, page, anchor, answer: options.answer === undefined ? wordAnswer(`saved ${text}`) : options.answer,
    aiError: null, receipt: null, reusedFrom: null, rev: rev as Rev, hidden: options.hidden ?? false, lemma: lemmaKey(options.lemma ?? text),
  };
}
export const session = (user: string, extra: Partial<DeviceSession> = {}): DeviceSession =>
  ({ user: user as UserId, origin: 'http://127.0.0.1:1', grant: null, leaving: false, expired: false, ...extra });

export function rawOpen(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open('meng');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function plantLocal(factory: IDBFactory, entities: Array<Extract<ImportEntity, { type: 'dictionary' | 'ignore' }>>): Promise<void> {
  await rawPut(factory, 'local', entities.map((entity) => ({
    value: { entity, key: entity.type === 'dictionary' ? entity.value.wordKey : [entity.value.scope, entity.value.value], attempts: 0 },
  })));
}
export async function rawPut(factory: IDBFactory, store: string, rows: Array<{ value: unknown; key?: IDBValidKey }>): Promise<void> {
  const db = await rawOpen(factory);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([store], 'readwrite');
    for (const { value, key } of rows) tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  db.close();
}
export const seedSession = (factory: IDBFactory, value: DeviceSession): Promise<void> => rawPut(factory, 'session', [{ value, key: 'current' }]);
export const seedLookup = (factory: IDBFactory, lookup: Lookup, gen = 1): Promise<void> =>
  rawPut(factory, 'lookups', [{ value: { entity: { type: 'lookup', value: lookup }, gen, keys: deriveKeys(captureOf(lookup)) } }]);
