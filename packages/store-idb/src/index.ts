import type { ChangeNotice, HistoryItem, HistoryQuery, MarkView, PageMarks, PendingSummary } from '@meng/client';
import { draftItem } from '@meng/client';
import type { DeviceSession, DeviceStore, Owner, QueuedChange, StoredDraft } from '@meng/client/extension';
import type {
  Answer, Change, ChangeId, Digest, DictionaryEntry, DraftResult, Entity, EntityFamily, EntityRef, ErrorCode, IgnoreRule, ImportEntity, LemmaKey, LibraryReads, Lookup,
  LookupId, LookupKeys, Open, PageKey, RecallCandidate, Rev, SyncCursor, Timestamp, UsageReport, UserId, Word, WordKey, WordStats, WordStatus, WordSummary,
} from '@meng/domain';
import {
  DIGEST_MODULUS, KEYS_VERSION, LIMITS, bestPerPlace, captureOf, deriveKeys, draftToImportEntity, entityStamp, ignoreRulesFor, moveDigest, newChangeId, pageKeyOf, refOf, replacesEntry, revOf, toImportEntity,
} from '@meng/domain';
import {
  compareCodePoints, foldSearch, ignoreRulePage, includesFolded, isCandidate, keepsStatus, latestMeaning, lookupCursor, lookupFilter, pageKeyOfQuery, pageLimit, takePage,
  wordOrDefault, wordPage, wordStats,
} from '@meng/domain';

export async function openIdbStore(indexedDB: IDBFactory = globalThis.indexedDB): Promise<DeviceStore> {
  const db = await connect(indexedDB);
  // Close so a newer build can upgrade the schema instead of being blocked.
  db.onversionchange = () => db.close();
  await rebuildKeys(db);
  return storeOn(db);
}

/** Where a file the PDF viewer opened came from: a URL on the web, a file on this computer that the viewer may ask again to read (`FileSystemFileHandle`),
 *  or a file on this computer that Chrome showed at a `file://` URL, which the viewer reads again by that URL. */
export type RecentSource<Handle> = { kind: 'web'; url: string } | { kind: 'local'; handle: Handle } | { kind: 'path'; url: string };
/** A file the PDF viewer opened. Device only: not vault data, not synced, not exported, and kept after sign-out, like the PDF notes. */
export interface RecentFile<Handle> {
  /** `web:` and the URL, or `local:` and the fingerprint of a file on this computer however it was opened, so opening the same file again moves its row to the top. */
  id: string;
  name: string;
  source: RecentSource<Handle>;
  fingerprint: string | null;
  pages: number;
  openedAt: number;
}
/** The viewer keeps the files it opened last, newest first. */
export interface RecentFiles<Handle> {
  /** At most `RECENT_FILES_CAP` rows, newest first. */
  list(): Promise<RecentFile<Handle>[]>;
  /** Adds or replaces the row with the same id, then drops the oldest rows past the cap. */
  put(file: RecentFile<Handle>): Promise<void>;
  remove(id: string): Promise<void>;
  close(): void;
}
export const RECENT_FILES_CAP = 20;

/** The PDF viewer's list of files it opened. It lives in the same database as the rest, in its own object store, and shares no transaction with the vault. */
export async function openRecentFiles<Handle>(indexedDB: IDBFactory = globalThis.indexedDB): Promise<RecentFiles<Handle>> {
  const db = await connect(indexedDB);
  db.onversionchange = () => db.close();
  const newest = (store: IDBObjectStore, visit: (row: RecentFile<Handle>, cursor: IDBCursorWithValue) => void): Promise<void> => new Promise((resolve, reject) => {
    const request = store.index('openedAt').openCursor(null, 'prev');
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor === null) return resolve();
      visit(cursor.value as RecentFile<Handle>, cursor);
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
  });
  return {
    list: () => transact(db, ['recentFiles'], 'readonly', async (tx) => {
      const rows: RecentFile<Handle>[] = [];
      await newest(tx.objectStore('recentFiles'), (row) => { if (rows.length < RECENT_FILES_CAP) rows.push(row); });
      return rows;
    }),
    put: (file) => transact(db, ['recentFiles'], 'readwrite', async (tx) => {
      const store = tx.objectStore('recentFiles');
      await ask(store.put(file));
      let kept = 0;
      await newest(store, (_row, cursor) => {
        kept += 1;
        if (kept > RECENT_FILES_CAP) cursor.delete();
      });
    }),
    remove: (id) => transact(db, ['recentFiles'], 'readwrite', async (tx) => { await ask(tx.objectStore('recentFiles').delete(id)); }),
    close: () => db.close(),
  };
}

export async function dumpIdbStore(indexedDB: IDBFactory = globalThis.indexedDB): Promise<Record<string, Array<{ key: IDBValidKey; value: unknown }>>> {
  let db: IDBDatabase;
  try {
    db = await opened(indexedDB.open(NAME), (request) => request.transaction?.abort());
  } catch {
    return {};
  }
  try {
    const names = [...db.objectStoreNames];
    if (names.length === 0) return {};
    return await transact(db, names, 'readonly', async (tx) => {
      const out: Record<string, Array<{ key: IDBValidKey; value: unknown }>> = {};
      for (const name of names) {
        const store = tx.objectStore(name);
        const keys = await ask(store.getAllKeys());
        const values = await ask(store.getAll());
        out[name] = keys.map((key, i) => ({ key, value: values[i] }));
      }
      return out;
    });
  } finally {
    db.close();
  }
}

export async function seedReplica(entities: Entity[], indexedDB: IDBFactory = globalThis.indexedDB): Promise<void> {
  const db = await connect(indexedDB);
  try {
    await transact(db, [...REPLICA], 'readwrite', async (tx) => {
      for (const entity of entities) {
        switch (entity.type) {
          case 'lookup': await ask(tx.objectStore('lookups').put({ entity, gen: 0, keys: deriveKeys(captureOf(entity.value)) } satisfies LookupRow)); break;
          case 'lookup.erased': await ask(tx.objectStore('lookups').put({ entity, gen: 0 } satisfies LookupRow)); break;
          case 'word': await ask(tx.objectStore('words').put({ entity, gen: 0 } satisfies WordRow)); break;
          case 'dictionary': await ask(tx.objectStore('dictionary').put({ entity, gen: 0 } satisfies DictionaryRow)); break;
          case 'ignore': await ask(tx.objectStore('ignore').put({ entity, gen: 0 } satisfies IgnoreRow)); break;
        }
      }
    });
  } finally {
    db.close();
  }
}

export async function skewReplicaDigest(by: number, gen: number | null = null, indexedDB: IDBFactory = globalThis.indexedDB): Promise<number | null> {
  const db = await connect(indexedDB);
  try {
    return await transact(db, ['meta'], 'readwrite', async (tx) => {
      const held = await get<ReplicaState>(tx.objectStore('meta'), REPLICA_STATE);
      if (held === undefined || (gen !== null && held.gen !== gen)) return null;
      const lookup = moveDigest(held.digests.lookup, null, ((by % DIGEST_MODULUS) + DIGEST_MODULUS) % DIGEST_MODULUS);
      await ask(tx.objectStore('meta').put({ ...held, digests: { ...held.digests, lookup } } satisfies ReplicaState, REPLICA_STATE));
      return held.gen;
    });
  } finally {
    db.close();
  }
}

const NAME = 'meng';
const VERSION = 5;
const SESSION = 'current';
const KEYS = 'keysVersion';
/** Equals `BATCH.page` of `@meng/wire`, which this package may not import. */
const PAGE_ROWS = 500;
type StoreName = 'session' | 'lookups' | 'words' | 'dictionary' | 'ignore' | 'local' | 'drafts' | 'changes' | 'usage' | 'meta' | 'recentFiles';
const REPLICA = ['lookups', 'words', 'dictionary', 'ignore'] as const satisfies readonly StoreName[];
const RETURN_ORDER = ['words', 'dictionary', 'ignore', 'lookups'] as const satisfies ReadonlyArray<typeof REPLICA[number]>;
const sameOrigin = (a: string, b: string): boolean => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

interface Kept { gen: number; strikes?: number; parked?: boolean; requeued?: boolean; error?: Open<ErrorCode> | null }
/** A tombstone has no `keys`, so IndexedDB leaves it out of every key index. */
interface LookupRow extends Kept { entity: Extract<Entity, { type: 'lookup' | 'lookup.erased' }>; keys?: LookupKeys }
interface WordRow extends Kept { entity: { type: 'word'; value: Word }; passed?: { gen: number; rev: Rev } }
interface DictionaryRow extends Kept { entity: { type: 'dictionary'; value: DictionaryEntry } }
interface IgnoreRow extends Kept { entity: { type: 'ignore'; value: IgnoreRule } }
type ReplicaRow = LookupRow | WordRow | DictionaryRow | IgnoreRow;
type LocalEntity = Extract<ImportEntity, { type: 'dictionary' | 'ignore' }>;
interface LocalRow { entity: LocalEntity; key: IDBValidKey; attempts: number; late?: true }
interface DraftRow extends StoredDraft { keys: LookupKeys }

function createV1(db: IDBDatabase): void {
  db.createObjectStore('session');
  const lookups = db.createObjectStore('lookups', { keyPath: 'entity.value.id' });
  lookups.createIndex('rev', 'entity.value.rev');
  lookups.createIndex('pageKey', 'keys.pageKey');
  lookups.createIndex('placeKey', 'keys.placeKey');
  lookups.createIndex('spotKey', 'keys.spotKey');
  lookups.createIndex('lemma', 'entity.value.lemma');
  db.createObjectStore('words', { keyPath: 'entity.value.lemma' }).createIndex('rev', 'entity.value.rev');
  db.createObjectStore('dictionary', { keyPath: 'entity.value.wordKey' });
  db.createObjectStore('ignore', { keyPath: ['entity.value.scope', 'entity.value.value'] });
  db.createObjectStore('local', { keyPath: ['entity.type', 'key'] });
  const drafts = db.createObjectStore('drafts', { keyPath: 'draft.capture.id' });
  drafts.createIndex('pageKey', 'keys.pageKey');
  drafts.createIndex('placeKey', 'keys.placeKey');
  drafts.createIndex('spotKey', 'keys.spotKey');
  db.createObjectStore('changes', { keyPath: 'seq', autoIncrement: true });
  db.createObjectStore('usage', { autoIncrement: true });
  db.createObjectStore('meta');
}

async function connect(factory: IDBFactory): Promise<IDBDatabase> {
  try {
    return await opened(factory.open(NAME, VERSION), (request, oldVersion) => {
      if (oldVersion < 1) createV1(request.result);
      if (oldVersion < 2) request.transaction!.objectStore('changes').createIndex('lookupId', 'change.lookupId');
      if (oldVersion < 3) for (const name of REPLICA) request.transaction!.objectStore(name).createIndex('gen', 'gen');
      if (oldVersion < 4) request.transaction!.objectStore('lookups').createIndex('lemmaForm', ['entity.value.lemma', 'keys.wordKey']);
      if (oldVersion < 5) request.result.createObjectStore('recentFiles', { keyPath: 'id' }).createIndex('openedAt', 'openedAt');
    });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'VersionError')) throw error;
    return opened(factory.open(NAME), (request) => request.transaction?.abort());
  }
}
function opened(request: IDBOpenDBRequest, upgrade: (request: IDBOpenDBRequest, oldVersion: number) => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    request.onupgradeneeded = (event) => upgrade(request, event.oldVersion);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function rebuildKeys(db: IDBDatabase): Promise<void> {
  await transact(db, ['lookups', 'drafts', 'meta'], 'readwrite', async (tx) => {
    if (await ask(tx.objectStore('meta').get(KEYS)) === KEYS_VERSION) return;
    await each<LookupRow>(tx.objectStore('lookups'), null, 'next', (row, cursor) => {
      if (row.entity.type === 'lookup') cursor.update({ ...row, keys: deriveKeys(captureOf(row.entity.value)) });
      return true;
    });
    await each<DraftRow>(tx.objectStore('drafts'), null, 'next', (row, cursor) => {
      cursor.update({ ...row, keys: deriveKeys(row.draft.capture) });
      return true;
    });
    await ask(tx.objectStore('meta').put(KEYS_VERSION, KEYS));
  });
}

/** `body` may await only this transaction's requests, or IndexedDB commits the transaction early. */
function transact<T>(db: IDBDatabase, names: string[], mode: IDBTransactionMode, body: (tx: IDBTransaction) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(names, mode);
    let value: T;
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
    body(tx).then((result) => { value = result; }, (error: unknown) => {
      reject(error);
      try {
        tx.abort();
      } catch {
        // The transaction already ended, so abort() throws.
      }
    });
  });
}
function ask<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function each<V>(source: IDBObjectStore | IDBIndex, query: IDBValidKey | IDBKeyRange | null, direction: IDBCursorDirection, visit: (value: V, cursor: IDBCursorWithValue) => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = source.openCursor(query, direction);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor === null || !visit(cursor.value as V, cursor)) resolve();
      else cursor.continue();
    };
  });
}
const get = <V>(source: IDBObjectStore | IDBIndex, key: IDBValidKey): Promise<V | undefined> => ask(source.get(key)) as Promise<V | undefined>;
const all = <V>(source: IDBObjectStore | IDBIndex, query: IDBValidKey | IDBKeyRange | null): Promise<V[]> => ask(source.getAll(query)) as Promise<V[]>;
async function newest<V>(index: IDBIndex, key: IDBValidKey, limit: number): Promise<V[]> {
  const rows: V[] = [];
  await each<V>(index, key, 'prev', (row) => rows.push(row) < limit);
  return rows;
}

const sessionIn = async (tx: IDBTransaction): Promise<DeviceSession | null> => (await get<DeviceSession>(tx.objectStore('session'), SESSION)) ?? null;
const ownerOf = (session: DeviceSession | null): Owner => (session !== null && !session.leaving ? session.user : 'guest');
const sees = (session: DeviceSession | null, owner: Owner): boolean => owner === 'guest' || owner === session?.user;
const holds = (session: DeviceSession | null, user: Owner): boolean => session?.user === user && !session.leaving;
const lateOf = (session: DeviceSession | null): { late?: true } => (session?.leaving === true ? { late: true } : {});
async function lookupOwner(tx: IDBTransaction, session: DeviceSession | null, id: LookupId): Promise<Owner | null> {
  const draft = await get<DraftRow>(tx.objectStore('drafts'), id);
  if (draft !== undefined) return draft.owner;
  return session !== null && (await get<LookupRow>(tx.objectStore('lookups'), id)) !== undefined ? session.user : null;
}
const replicaOf = (session: DeviceSession | null): boolean => session !== null;

const OPEN_RESULT: DraftResult = { kind: 'none', aiError: null };
const INTERRUPTED: DraftResult = { kind: 'none', aiError: 'interrupted' };
const answerOf = ({ draft, status }: StoredDraft): Answer | null => (status === 'open' || draft.result.kind === 'none' ? null : draft.result.answer);
const meaningOf = (answer: Answer | null): string | null => (answer?.kind === 'word' ? answer.meaning : answer?.kind === 'passage' ? answer.translation : null);
const sectionsOf = (answer: Answer | null): MarkView['sections'] => (answer === null || answer.kind === 'unparsed' ? [] : answer.sections);
const rest = <T extends { rev: Rev }>({ rev, ...value }: T): Omit<T, 'rev'> => value;
function winner(replica: DictionaryEntry | null, local: Omit<DictionaryEntry, 'rev'> | null): Omit<DictionaryEntry, 'rev'> | null {
  if (local !== null && (replica === null || replacesEntry(rest(replica), local))) return local;
  return replica === null ? local : rest(replica);
}

const EXPORT_ORDER = ['lookup', 'word', 'dictionary', 'ignore'] as const satisfies readonly EntityFamily[];
type ExportFamily = (typeof EXPORT_ORDER)[number];
interface Exported { family: ExportFamily; key: IDBValidKey; entity: ImportEntity }
/** The dictionary entry of `word` on this device: the replica's and the one kept in `local`, merged. */
async function entryIn(tx: IDBTransaction, session: DeviceSession | null, word: WordKey): Promise<Omit<DictionaryEntry, 'rev'> | null> {
  const [held, replica] = await Promise.all([
    get<LocalRow>(tx.objectStore('local'), ['dictionary', word]),
    replicaOf(session) ? get<DictionaryRow>(tx.objectStore('dictionary'), word) : undefined,
  ]);
  return winner(replica?.entity.value ?? null, held?.entity.type === 'dictionary' ? held.entity.value : null);
}
/** Up to `LIMITS.forms` surface forms of `lemma`, by the index `lemmaForm`: a 'nextunique' key cursor, one step per form, and no row is read. */
function formsIn(lookups: IDBObjectStore, lemma: LemmaKey): Promise<WordKey[]> {
  return new Promise<WordKey[]>((resolve, reject) => {
    const found: WordKey[] = [];
    const request = lookups.index('lemmaForm').openKeyCursor(IDBKeyRange.bound([lemma], [lemma, []]), 'nextunique');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor !== null) found.push((cursor.key as [LemmaKey, WordKey])[1]);
      if (cursor === null || found.length >= LIMITS.forms) resolve(found);
      else cursor.continue();
    };
  });
}
function exportCursorOf(cursor: string | null): [ExportFamily, IDBValidKey | null] {
  if (cursor === null) return ['lookup', null];
  let parsed: unknown;
  try { parsed = JSON.parse(cursor); } catch { parsed = null; }
  const family = Array.isArray(parsed) && parsed.length === 2 ? EXPORT_ORDER.find((name) => name === parsed[0]) : undefined;
  const key: unknown = Array.isArray(parsed) ? parsed[1] : undefined;
  const fits = family === 'ignore' ? Array.isArray(key) && key.length === 2 && key.every((part) => typeof part === 'string') : typeof key === 'string';
  if (family === undefined || !fits) throw { code: 'invalid_request', message: `invalid export cursor ${cursor}` };
  return [family, key as IDBValidKey];
}
/** IndexedDB key order for the keys an export meets: strings by UTF-16 code unit, arrays element by element. */
function compareKeys(a: IDBValidKey, b: IDBValidKey): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const order = compareKeys(a[i] as IDBValidKey, b[i] as IDBValidKey);
      if (order !== 0) return order;
    }
    return a.length - b.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}
async function rowsAfter<V, T>(source: IDBObjectStore, range: IDBKeyRange | null, limit: number, take: (value: V, key: IDBValidKey) => T | null): Promise<Array<{ key: IDBValidKey; value: T }>> {
  const rows: Array<{ key: IDBValidKey; value: T }> = [];
  if (limit < 1) return rows;
  await each<V>(source, range, 'next', (value, cursor) => {
    const taken = take(value, cursor.primaryKey);
    if (taken !== null) rows.push({ key: cursor.primaryKey, value: taken });
    return rows.length < limit;
  });
  return rows;
}
function mergeByKey<A, B>(left: Array<{ key: IDBValidKey; value: A }>, right: Array<{ key: IDBValidKey; value: B }>, limit: number,
  only: { left: (a: A) => ImportEntity; right: (b: B) => ImportEntity; both: (a: A, b: B) => ImportEntity }): Array<{ key: IDBValidKey; entity: ImportEntity }> {
  const out: Array<{ key: IDBValidKey; entity: ImportEntity }> = [];
  let i = 0;
  let j = 0;
  while (out.length < limit && (i < left.length || j < right.length)) {
    const a = left[i];
    const b = right[j];
    const order = a === undefined ? 1 : b === undefined ? -1 : compareKeys(a.key, b.key);
    if (order < 0 && a !== undefined) { out.push({ key: a.key, entity: only.left(a.value) }); i++; }
    else if (order > 0 && b !== undefined) { out.push({ key: b.key, entity: only.right(b.value) }); j++; }
    else if (a !== undefined && b !== undefined) { out.push({ key: a.key, entity: only.both(a.value, b.value) }); i++; j++; }
  }
  return out;
}
const afterKey = (after: IDBValidKey | null): IDBKeyRange | null => (after === null ? null : IDBKeyRange.lowerBound(after, true));
const localAfter = (type: LocalEntity['type'], after: IDBValidKey | null): IDBKeyRange =>
  IDBKeyRange.bound(after === null ? [type] : [type, after], [`${type}\u0000`], after !== null, true);
async function exportRows(tx: IDBTransaction, session: DeviceSession | null, family: ExportFamily, after: IDBValidKey | null, limit: number): Promise<Exported[]> {
  const replica = replicaOf(session);
  const tag = (rows: Array<{ key: IDBValidKey; entity: ImportEntity }>): Exported[] => rows.map((row) => ({ family, ...row }));
  switch (family) {
    case 'lookup': {
      const saved = replica ? await rowsAfter<LookupRow, ImportEntity>(tx.objectStore('lookups'), afterKey(after), limit, (row) => toImportEntity(row.entity)) : [];
      const drafts = await rowsAfter<DraftRow, ImportEntity>(tx.objectStore('drafts'), afterKey(after), limit,
        (row) => (sees(session, row.owner) ? draftToImportEntity(row.draft) : null));
      return tag(mergeByKey(saved, drafts, limit, { left: (a) => a, right: (b) => b, both: (a) => a }));
    }
    case 'word': {
      const words = replica ? await rowsAfter<WordRow, ImportEntity>(tx.objectStore('words'), afterKey(after), limit, (row) => toImportEntity(row.entity)) : [];
      return tag(words.map(({ key, value }) => ({ key, entity: value })));
    }
    case 'dictionary': {
      const saved = replica ? await rowsAfter<DictionaryRow, DictionaryEntry>(tx.objectStore('dictionary'), afterKey(after), limit, (row) => row.entity.value) : [];
      const local = (await rowsAfter<LocalRow, LocalRow>(tx.objectStore('local'), localAfter('dictionary', after), limit, (row) => row))
        .flatMap(({ value }) => (value.entity.type === 'dictionary' ? [{ key: value.key, value: value.entity.value }] : []));
      const entry = (value: Omit<DictionaryEntry, 'rev'>): ImportEntity => ({ type: 'dictionary', value });
      return tag(mergeByKey(saved, local, limit, { left: (a) => entry(rest(a)), right: entry, both: (a, b) => entry(winner(a, b) ?? b) }));
    }
    case 'ignore': {
      const saved = replica ? await rowsAfter<IgnoreRow, ImportEntity>(tx.objectStore('ignore'), afterKey(after), limit, (row) => toImportEntity(row.entity)) : [];
      const local = (await rowsAfter<LocalRow, LocalRow>(tx.objectStore('local'), localAfter('ignore', after), limit, (row) => row))
        .map(({ value }) => ({ key: value.key, value: value.entity as ImportEntity }));
      return tag(mergeByKey(saved, local, limit, { left: (a) => a, right: (b) => b, both: (a) => a }));
    }
  }
}

function savedItem(lookup: Lookup, status: Open<WordStatus> | null): HistoryItem {
  const { id, mode, text, context, page, capturedAt, answer, aiError, receipt, lemma, hidden } = lookup;
  return { id, mode, text, context, page, capturedAt, answer, aiError, receipt, at: 'server', lemma, status, hidden };
}
const deviceItem = (row: DraftRow): HistoryItem => draftItem(row.draft, row.keys.mode, row.status, row.error);

const STRIKES = 5;
const strikeOf = <R extends ReplicaRow>(row: R, error: Open<ErrorCode>): R => {
  const strikes = (row.strikes ?? 0) + 1;
  return { ...row, strikes, ...(strikes < STRIKES ? {} : { parked: true, error }) };
};

interface ReplicaState {
  cursor: SyncCursor | null; gen: number; highest: Rev; digests: Record<EntityFamily, Digest>; last: 'match' | 'mismatch' | null; diverged: string | null;
  pulled: boolean;
  /** When a `compare` last returned 'equal', the end of a whole pull. It outlives the service worker and a new generation, and `pending` reports it. */
  pulledAt: Timestamp | null;
}
const REPLICA_STATE = 'replica';
const NO_DIGESTS: Record<EntityFamily, Digest> = { lookup: 0 as Digest, word: 0 as Digest, dictionary: 0 as Digest, ignore: 0 as Digest };
const FRESH_STATE: ReplicaState = { cursor: null, gen: 0, highest: 0 as Rev, digests: NO_DIGESTS, last: null, diverged: null, pulled: false, pulledAt: null };
const replicaStateIn = async (tx: IDBTransaction): Promise<ReplicaState> => ({ ...structuredClone(FRESH_STATE), ...await get<ReplicaState>(tx.objectStore('meta'), REPLICA_STATE) });
const nextGeneration = (state: ReplicaState): void => {
  Object.assign(state, { cursor: null, gen: state.gen + 1, highest: 0 as Rev, digests: { ...NO_DIGESTS }, pulled: false });
};
function placeOf(ref: EntityRef): { store: typeof REPLICA[number]; key: IDBValidKey } {
  switch (ref.family) {
    case 'lookup': return { store: 'lookups', key: ref.id };
    case 'word': return { store: 'words', key: ref.lemma };
    case 'dictionary': return { store: 'dictionary', key: ref.wordKey };
    case 'ignore': return { store: 'ignore', key: [ref.scope, ref.value] };
  }
}
const owed = (row: ReplicaRow): boolean => row.parked !== true && !(row.entity.type === 'lookup.erased' && row.requeued === true);
async function older(tx: IDBTransaction, gen: number, visit: (row: ReplicaRow, cursor: IDBCursorWithValue) => boolean): Promise<void> {
  let going = true;
  for (const name of RETURN_ORDER) {
    if (!going) return;
    await each<ReplicaRow>(tx.objectStore(name).index('gen'), IDBKeyRange.upperBound(gen, true), 'next', (row, cursor) => (going = visit(row, cursor)));
  }
}
const COPY_STORES = [...REPLICA, 'meta', 'drafts', 'local', 'changes'] as const satisfies readonly StoreName[];

async function queueErase(tx: IDBTransaction, change: Extract<Change, { kind: 'lookup.erase' }>): Promise<void> {
  const changes = tx.objectStore('changes');
  let held: QueuedChange | null = null;
  await each<QueuedChange>(changes.index('lookupId'), change.lookupId, 'next', (row) => {
    if (row.change.kind === 'lookup.erase') held = row;
    return held === null;
  });
  const found = held as QueuedChange | null;
  if (found !== null && !found.parked) return;
  if (found !== null) await ask(changes.delete(found.seq));
  await ask(changes.add(queued(found?.change ?? change)));
}
async function aimsAtDraft(tx: IDBTransaction, session: DeviceSession | null, change: Change): Promise<boolean> {
  if (change.kind !== 'lookup.hidden' && change.kind !== 'lookup.lemma' && change.kind !== 'lookup.erase') return false;
  if (replicaOf(session) && (await get<LookupRow>(tx.objectStore('lookups'), change.lookupId)) !== undefined) return false;
  const draft = await get<DraftRow>(tx.objectStore('drafts'), change.lookupId);
  return draft !== undefined && sees(session, draft.owner);
}
async function reclaim(tx: IDBTransaction, user: UserId): Promise<void> {
  await each<DraftRow>(tx.objectStore('drafts'), null, 'next', (row, cursor) => {
    if (row.owner === 'guest') cursor.update({ ...row, owner: user });
    return true;
  });
  await settleLocal(tx, false);
  await ask(tx.objectStore('usage').clear());
}
async function settleLocal(tx: IDBTransaction, discard: boolean): Promise<void> {
  await each<LocalRow>(tx.objectStore('local'), null, 'next', (row, cursor) => {
    if (row.late === true) cursor.update({ entity: row.entity, key: row.key, attempts: row.attempts } satisfies LocalRow);
    else if (discard) cursor.delete();
    return true;
  });
}
const queued = (change: Change): Omit<QueuedChange, 'seq'> => ({ change, attempts: 0, parked: false, error: null });

type Via = 'lookup' | 'pull' | 'answer';

async function copyIn(tx: IDBTransaction, user: Owner, entity: Entity, state: ReplicaState, via: Via = 'answer'): Promise<PageKey | 'all' | null> {
  const ref = refOf(entity);
  const rev = revOf(entity);
  const GEN = state.gen;
  const yields = (held: ReplicaRow | undefined): boolean => held === undefined || held.gen < GEN || revOf(held.entity) < rev;
  const moved = (held: ReplicaRow | undefined, kept: Entity): void => {
    const counted = held !== undefined && held.gen === GEN ? entityStamp(ref, revOf(held.entity)) : null;
    state.digests[ref.family] = moveDigest(state.digests[ref.family], counted, entityStamp(ref, revOf(kept)));
    if (rev > state.highest) state.highest = rev;
  };
  switch (entity.type) {
    case 'lookup':
    case 'lookup.erased': {
      const lookups = tx.objectStore('lookups');
      const held = await get<LookupRow>(lookups, entity.value.id);
      if (!yields(held)) return null;
      const drafts = tx.objectStore('drafts');
      const draft = await get<DraftRow>(drafts, entity.value.id);
      const pages: Array<PageKey | null> = [];
      if (draft?.owner === user) {
        await ask(drafts.delete(entity.value.id));
        pages.push(draft.keys.pageKey);
      }
      if (entity.type === 'lookup' && held?.entity.type === 'lookup.erased') {
        const kept: Entity = { type: 'lookup.erased', value: { ...held.entity.value, rev } };
        await ask(lookups.put({ entity: kept, gen: GEN } satisfies LookupRow));
        const at = Date.now() as Timestamp;
        await queueErase(tx, { id: newChangeId(at), at, kind: 'lookup.erase', lookupId: entity.value.id });
        moved(held, kept);
        return pages[0] ?? null;
      }
      if (entity.type === 'lookup.erased') {
        await ask(lookups.put({ entity, gen: GEN } satisfies LookupRow));
        pages.push(held?.keys?.pageKey ?? null);
      } else {
        const keys = deriveKeys(captureOf(entity.value));
        await ask(lookups.put({ entity, gen: GEN, keys } satisfies LookupRow));
        pages.push(keys.pageKey);
      }
      moved(held, entity);
      return pages.find((page) => page !== null) ?? null;
    }
    case 'word': {
      const words = tx.objectStore('words');
      const held = await get<WordRow>(words, entity.value.lemma);
      if (!yields(held)) return null;
      if (held !== undefined && held.gen < GEN && owed(held)) {
        if (via === 'lookup') {
          await ask(words.put({ ...held, passed: { gen: GEN, rev } } satisfies WordRow));
          return null;
        }
        if (via === 'pull' && held.passed?.gen === GEN && held.passed.rev === rev) return null;
      }
      await ask(words.put({ entity, gen: GEN } satisfies WordRow));
      moved(held, entity);
      return held === undefined && entity.value.status === 'learning' ? null : 'all';
    }
    case 'dictionary': {
      const entries = tx.objectStore('dictionary');
      const held = await get<DictionaryRow>(entries, entity.value.wordKey);
      const newer = yields(held);
      if (newer) {
        await ask(entries.put({ entity, gen: GEN } satisfies DictionaryRow));
        moved(held, entity);
      }
      const kept = newer || held === undefined ? entity.value : held.entity.value;
      const local = tx.objectStore('local');
      const mine = await get<LocalRow>(local, ['dictionary', entity.value.wordKey]);
      const dropped = mine?.entity.type === 'dictionary' && !replacesEntry(rest(kept), mine.entity.value);
      if (dropped) await ask(local.delete(['dictionary', entity.value.wordKey]));
      return newer || dropped ? 'all' : null;
    }
    case 'ignore': {
      const rules = tx.objectStore('ignore');
      const key = [entity.value.scope, entity.value.value];
      const held = await get<IgnoreRow>(rules, key);
      const local = tx.objectStore('local');
      const mine = await get<LocalRow>(local, ['ignore', key]);
      if (mine !== undefined) await ask(local.delete(['ignore', key]));
      if (!yields(held)) return mine === undefined ? null : 'all';
      await ask(rules.put({ entity, gen: GEN } satisfies IgnoreRow));
      moved(held, entity);
      return 'all';
    }
  }
}
const noticeOf = (pages: Set<PageKey | 'all'>): PageKey[] | 'all' => (pages.has('all') ? 'all' : [...pages].filter((page): page is PageKey => page !== 'all'));

type Live = { lookup: Lookup; keys: LookupKeys };
const liveOf = (rows: LookupRow[]): Live[] => rows.flatMap((row) => (row.entity.type === 'lookup' && row.keys !== undefined ? [{ lookup: row.entity.value, keys: row.keys }] : []));
const statsOf = (lemma: LemmaKey, candidates: Live[]): WordStats =>
  wordStats(lemma, candidates.map(({ lookup, keys }) => ({ spotKey: keys.spotKey, capturedAt: lookup.capturedAt })));
const summaryOf = ({ lemma, spots, lookups, lastLookupAt }: WordStats, candidates: Live[], held: WordRow | undefined): WordSummary =>
  ({ word: wordOrDefault(lemma, held?.entity.value), spots, lookups, lastLookupAt, meaning: latestMeaning(candidates.map(({ lookup }) => lookup)) });
function libraryOn(read: <T>(names: StoreName[], body: (tx: IDBTransaction) => Promise<T>) => Promise<T>): LibraryReads {
  const empty = <T>() => ({ items: [] as T[], next: null });
  return {
    words: (query) => read(['session', 'lookups', 'words'], async (tx) => {
      if (!replicaOf(await sessionIn(tx))) return empty();
      const groups = new Map<LemmaKey, Live[]>();
      for (const live of liveOf(await all<LookupRow>(tx.objectStore('lookups').index('lemma'), null))) {
        if (!isCandidate(live.lookup)) continue;
        const group = groups.get(live.lookup.lemma);
        if (group === undefined) groups.set(live.lookup.lemma, [live]);
        else group.push(live);
      }
      const held = new Map((await all<WordRow>(tx.objectStore('words'), null)).map((row) => [row.entity.value.lemma, row]));
      const folded = foldSearch(query.search);
      const stats = [...groups].map(([lemma, candidates]) => statsOf(lemma, candidates));
      const page = wordPage(stats, query, pageLimit(query.limit, PAGE_ROWS), (row) =>
        keepsStatus(query.statuses, wordOrDefault(row.lemma, held.get(row.lemma)?.entity.value))
        && (folded === null || includesFolded(folded, row.lemma) || (groups.get(row.lemma) ?? []).some(({ lookup }) => includesFolded(folded, lookup.text))));
      return { items: page.rows.map((row) => summaryOf(row, groups.get(row.lemma) ?? [], held.get(row.lemma))), next: page.next };
    }),
    word: (lemma) => read(['session', 'lookups', 'words', 'dictionary'], async (tx) => {
      if (!replicaOf(await sessionIn(tx))) return null;
      const rows = liveOf(await all<LookupRow>(tx.objectStore('lookups').index('lemma'), lemma));
      const candidates = rows.filter(({ lookup }) => isCandidate(lookup));
      if (candidates.length === 0) return null;
      const forms = new Set<WordKey>();
      for (const { keys } of rows.sort((a, b) => compareCodePoints(b.lookup.id, a.lookup.id))) {
        if (keys.mode === 'word') forms.add(keys.wordKey);
        if (forms.size === LIMITS.forms) break;
      }
      const dictionary: DictionaryEntry[] = [];
      for (const form of forms) {
        const row = await get<DictionaryRow>(tx.objectStore('dictionary'), form);
        if (row !== undefined) dictionary.push(row.entity.value);
      }
      return { summary: summaryOf(statsOf(lemma, candidates), candidates, await get<WordRow>(tx.objectStore('words'), lemma)), forms: [...forms], dictionary };
    }),
    lookups: (query) => read(['session', 'lookups'], async (tx) => {
      if (!replicaOf(await sessionIn(tx))) return empty();
      const cursor = lookupCursor(query.cursor);
      const limit = pageLimit(query.limit, PAGE_ROWS);
      const keep = lookupFilter(query);
      const lookups = tx.objectStore('lookups');
      const [source, range] = query.page !== undefined ? [lookups.index('pageKey'), pageKeyOfQuery(query.page)]
        : query.lemma !== undefined ? [lookups.index('lemma'), query.lemma]
          : [lookups, cursor === null ? null : IDBKeyRange.upperBound(cursor, true)];
      const taken: Lookup[] = [];
      await each<LookupRow>(source, range, 'prev', (row) => {
        if (row.entity.type === 'lookup' && (cursor === null || compareCodePoints(row.entity.value.id, cursor) < 0) && keep(row.entity.value)) taken.push(row.entity.value);
        return taken.length <= limit;
      });
      return takePage(taken, limit, (lookup) => lookup.id);
    }),
    ignoreRules: (query) => read(['session', 'ignore'], async (tx) => {
      if (!replicaOf(await sessionIn(tx))) return empty();
      return ignoreRulePage((await all<IgnoreRow>(tx.objectStore('ignore'), null)).map((row) => row.entity.value), query.cursor, pageLimit(query.limit, PAGE_ROWS));
    }),
  };
}

function storeOn(db: IDBDatabase): DeviceStore {
  const listeners: Array<(notice: ChangeNotice) => void> = [];
  const read = <T>(names: StoreName[], body: (tx: IDBTransaction) => Promise<T>): Promise<T> => transact(db, names, 'readonly', body);
  const write = async <T>(names: StoreName[], body: (tx: IDBTransaction) => Promise<{ value: T; pages: PageKey[] | 'all' }>): Promise<T> => {
    const { value, pages } = await transact(db, names, 'readwrite', body);
    if (pages === 'all' || pages.length > 0) for (const listener of listeners) queueMicrotask(() => listener({ pages }));
    return value;
  };

  return {
    session: {
      current: () => read(['session'], sessionIn),
      signIn: (user, origin, grant) => write(['session', ...REPLICA, 'drafts', 'local', 'usage', 'meta'], async (tx) => {
        const session = await sessionIn(tx);
        const sessions = tx.objectStore('session');
        if (session !== null) {
          if (session.user !== user || !sameOrigin(session.origin, origin) || !session.expired || session.leaving) return { value: false, pages: [] };
          await ask(sessions.put({ ...session, grant, expired: false } satisfies DeviceSession, SESSION));
          return { value: true, pages: 'all' };
        }
        await ask(sessions.put({ user, origin, grant, leaving: false, expired: false } satisfies DeviceSession, SESSION));
        for (const name of REPLICA) await ask(tx.objectStore(name).clear());
        const meta = tx.objectStore('meta');
        for (const key of await ask(meta.getAllKeys())) if (key !== KEYS) await ask(meta.delete(key));
        await reclaim(tx, user);
        return { value: true, pages: 'all' };
      }),
      expire: (user, grant) => write(['session'], async (tx) => {
        const session = await sessionIn(tx);
        if (session?.user !== user || session.grant !== grant || session.expired) return { value: undefined, pages: [] };
        await ask(tx.objectStore('session').put({ ...session, expired: true } satisfies DeviceSession, SESSION));
        return { value: undefined, pages: 'all' };
      }),
      beginSignOut: () => write(['session'], async (tx) => {
        const session = await sessionIn(tx);
        if (session === null || session.leaving) return { value: null, pages: [] };
        await ask(tx.objectStore('session').put({ ...session, leaving: true } satisfies DeviceSession, SESSION));
        return { value: { user: session.user, grant: session.grant }, pages: 'all' };
      }),
      endSignOut: (user, leftover) => write<Awaited<ReturnType<DeviceStore['session']['endSignOut']>>>(['session', ...REPLICA, 'drafts', 'changes', 'local', 'meta', 'usage'], async (tx) => {
        const session = await sessionIn(tx);
        if (session?.user !== user) return { value: { done: true }, pages: [] };
        const drafts = tx.objectStore('drafts');
        let held = 0;
        let late = 0;
        await each<DraftRow>(drafts, null, 'next', (row) => {
          if (row.owner === user) held++;
          else if (row.owner === 'guest') late++;
          return true;
        });
        const changes = await ask(tx.objectStore('changes').count());
        if (!session.leaving) return { value: { done: false, drafts: held, changes }, pages: [] };
        if (leftover === null && held + changes > 0) {
          await reclaim(tx, session.user);
          await ask(tx.objectStore('session').put({ ...session, leaving: false } satisfies DeviceSession, SESSION));
          return { value: { done: false, drafts: held + late, changes }, pages: 'all' };
        }
        await each<DraftRow>(drafts, null, 'next', (row, cursor) => {
          if (row.owner === user) {
            if (leftover === 'keep') cursor.update({ ...row, owner: 'guest' });
            else cursor.delete();
          }
          return true;
        });
        await settleLocal(tx, leftover !== 'keep');
        await ask(tx.objectStore('changes').clear());
        for (const name of REPLICA) await ask(tx.objectStore(name).clear());
        const meta = tx.objectStore('meta');
        for (const key of await ask(meta.getAllKeys())) if (key !== KEYS) await ask(meta.delete(key));
        await ask(tx.objectStore('session').delete(SESSION));
        return { value: { done: true }, pages: 'all' };
      }),
      recover: (held) => write(['session', 'drafts', 'local', 'usage'], async (tx) => {
        const session = await sessionIn(tx);
        if (session === null) return { value: { dropSecret: held !== null }, pages: [] };
        const next = { ...session };
        if (session.leaving) await reclaim(tx, session.user);
        const ours = held !== null && held.user === session.user && sameOrigin(held.origin, session.origin);
        if (ours) next.grant = held.grant;
        else next.expired = true;
        const changed = session.leaving || next.grant !== session.grant || next.expired !== session.expired;
        if (changed) await ask(tx.objectStore('session').put({ ...next, leaving: false } satisfies DeviceSession, SESSION));
        return { value: { dropSecret: held !== null && !ours }, pages: changed ? 'all' : [] };
      }),
    },
    drafts: {
      open: (capture) => write(['session', 'drafts'], async (tx) => {
        const owner = ownerOf(await sessionIn(tx));
        const drafts = tx.objectStore('drafts');
        const held = await get<DraftRow>(drafts, capture.id);
        if (held !== undefined) return { value: held.owner, pages: [] };
        const keys = deriveKeys(capture);
        const row: DraftRow = { draft: { capture, result: OPEN_RESULT }, owner, status: 'open', error: null, attempts: 0, keys };
        await ask(drafts.add(row));
        return { value: owner, pages: [keys.pageKey] };
      }),
      finish: (id, result) => write(['drafts'], async (tx) => {
        const drafts = tx.objectStore('drafts');
        const row = await get<DraftRow>(drafts, id);
        if (row?.status !== 'open') return { value: undefined, pages: [] };
        await ask(drafts.put({ ...row, draft: { ...row.draft, result }, status: 'ready' }));
        return { value: undefined, pages: [row.keys.pageKey] };
      }),
      discard: (id, erase) => write(['session', 'drafts', 'changes', 'lookups'], async (tx) => {
        const owner = ownerOf(await sessionIn(tx));
        const drafts = tx.objectStore('drafts');
        const row = await get<DraftRow>(drafts, id);
        if (row === undefined && owner !== 'guest') {
          const saved = await get<LookupRow>(tx.objectStore('lookups'), id);
          if (saved?.entity.type === 'lookup') await queueErase(tx, erase);
          return { value: undefined, pages: [] };
        }
        if (row === undefined || row.owner !== owner) return { value: undefined, pages: [] };
        await ask(drafts.delete(id));
        if (owner !== 'guest') await queueErase(tx, erase);
        return { value: undefined, pages: [row.keys.pageKey] };
      }),
      sweep: (before, running) => write(['session', 'drafts'], async (tx) => {
        const session = await sessionIn(tx);
        const alive = new Set(running);
        const pages = new Set<PageKey>();
        await each<DraftRow>(tx.objectStore('drafts'), null, 'next', (row, cursor) => {
          if (row.status === 'open' && sees(session, row.owner) && row.draft.capture.capturedAt < before && !alive.has(row.draft.capture.id)) {
            cursor.update({ ...row, draft: { ...row.draft, result: INTERRUPTED }, status: 'ready' });
            pages.add(row.keys.pageKey);
          }
          return true;
        });
        return { value: undefined, pages: [...pages] };
      }),
      ready: (user, final, limit) => read(['session', 'drafts'], async (tx) => {
        const session = await sessionIn(tx);
        const taken: StoredDraft[] = [];
        if (session?.user !== user || (session.leaving && !final) || !(limit >= 1)) return taken;
        await each<DraftRow>(tx.objectStore('drafts'), null, 'next', (row) => {
          if (row.owner === user && row.status === 'ready') taken.push(row);
          return taken.length < Math.min(limit, PAGE_ROWS);
        });
        return taken;
      }),
      settle: (user, result) => write(['session', ...COPY_STORES], async (tx) => {
        if ((await sessionIn(tx))?.user !== user) return { value: undefined, pages: [] };
        const state = await replicaStateIn(tx);
        const drafts = tx.objectStore('drafts');
        const pages = new Set<PageKey | 'all'>();
        const gone = new Set<LookupId>();
        for (const verdict of result.verdicts) {
          const row = await get<DraftRow>(drafts, verdict.id);
          if (row?.owner !== user) {
            gone.add(verdict.id);
            continue;
          }
          switch (verdict.status) {
            case 'saved':
            case 'replayed':
              await ask(drafts.delete(verdict.id));
              break;
            case 'rejected':
              await ask(drafts.put({ ...row, status: 'rejected', error: verdict.code }));
              break;
            case 'in_progress':
              continue;
          }
          pages.add(row.keys.pageKey);
        }
        for (const entity of result.entities) {
          if ((entity.type === 'lookup' || entity.type === 'lookup.erased') && gone.has(entity.value.id)) continue;
          const page = await copyIn(tx, user, entity, state, 'lookup');
          if (page !== null) pages.add(page);
        }
        await ask(tx.objectStore('meta').put(state, REPLICA_STATE));
        return { value: undefined, pages: noticeOf(pages) };
      }),
      strike: (id, error) => write(['session', 'drafts'], async (tx) => {
        const session = await sessionIn(tx);
        const drafts = tx.objectStore('drafts');
        const row = await get<DraftRow>(drafts, id);
        if (session === null || row?.owner !== session.user || row.status !== 'ready') return { value: undefined, pages: [] };
        const attempts = row.attempts + 1;
        if (attempts < STRIKES) {
          await ask(drafts.put({ ...row, attempts }));
          return { value: undefined, pages: [] };
        }
        await ask(drafts.put({ ...row, attempts, status: 'rejected', error }));
        return { value: undefined, pages: [row.keys.pageKey] };
      }),
      resend: (id) => write(['session', 'drafts'], async (tx) => {
        const session = await sessionIn(tx);
        const drafts = tx.objectStore('drafts');
        const row = await get<DraftRow>(drafts, id);
        if (session === null || row?.owner !== session.user || row.status !== 'rejected') return { value: undefined, pages: [] };
        await ask(drafts.put({ ...row, status: 'ready', attempts: 0, error: null }));
        return { value: undefined, pages: [row.keys.pageKey] };
      }),
    },
    replica: {
      adopt: (user, entities, from) => write(['session', ...COPY_STORES], async (tx) => {
        if (!holds(await sessionIn(tx), user)) return { value: false, pages: [] };
        const state = await replicaStateIn(tx);
        const pages = new Set<PageKey | 'all'>();
        const via: Via = from === undefined ? 'answer' : from === 'lookup' ? 'lookup' : 'pull';
        for (const entity of entities) {
          const page = await copyIn(tx, user, entity, state, via);
          if (page !== null) pages.add(page);
        }
        if (from !== undefined && from !== 'lookup') state.cursor = from.cursor;
        await ask(tx.objectStore('meta').put(state, REPLICA_STATE));
        return { value: true, pages: noticeOf(pages) };
      }),
      state: (user) => read(['session', 'meta', ...REPLICA], async (tx) => {
        if (!holds(await sessionIn(tx), user)) return null;
        const { cursor, highest, gen } = await replicaStateIn(tx);
        let owing = false;
        await older(tx, gen, (row) => !(owing = owed(row)));
        return { cursor, highestRev: highest, owing };
      }),
      compare: (user, highestBefore, head, client) => write(['session', 'meta', ...REPLICA], async (tx) => {
        type Verdict = 'equal' | 'again' | 'offer' | 'stop';
        const done = (value: Verdict) => ({ value, pages: [] as PageKey[] });
        if (!holds(await sessionIn(tx), user)) return done('stop');
        const state = await replicaStateIn(tx);
        let offer = false;
        await older(tx, state.gen, (row) => !(offer = owed(row)));
        if (offer) return done('offer');
        const meta = tx.objectStore('meta');
        const again = async (): Promise<{ value: Verdict; pages: PageKey[] }> => {
          nextGeneration(state);
          await ask(meta.put(state, REPLICA_STATE));
          return done('again');
        };
        if (highestBefore > head.rev) return again();
        if (state.diverged === client || state.highest > head.rev) {
          await ask(meta.put({ ...state, pulled: true, pulledAt: Date.now() as Timestamp }, REPLICA_STATE));
          return done('equal');
        }
        const known = Object.keys(state.digests) as EntityFamily[];
        const match = known.every((family) => head.digests[family] === undefined || head.digests[family] === state.digests[family]);
        if (match || state.last === 'mismatch') {
          Object.assign(state, match ? { last: 'match', diverged: null } : { last: null, diverged: client }, { pulled: true, pulledAt: Date.now() as Timestamp });
          await ask(meta.put(state, REPLICA_STATE));
          return done('equal');
        }
        state.last = 'mismatch';
        return again();
      }),
      unconfirmed: (user, limit) => write(['session', 'meta', 'changes', ...REPLICA], async (tx) => {
        if (!holds(await sessionIn(tx), user)) return { value: null, pages: [] };
        const { gen } = await replicaStateIn(tx);
        const taken: Array<{ ref: EntityRef; entity: ImportEntity }> = [];
        if (!(limit >= 1)) return { value: taken, pages: [] };
        const erased: LookupRow[] = [];
        let wordOwed = false;
        await older(tx, gen, (row) => {
          if (!owed(row)) return true;
          if (row.entity.type === 'word') wordOwed = true;
          else if (wordOwed && refOf(row.entity).family === 'lookup') return false;
          const entity = toImportEntity(row.entity);
          if (entity === null) erased.push(row as LookupRow);
          else taken.push({ ref: refOf(row.entity), entity });
          return taken.length < Math.min(limit, PAGE_ROWS);
        });
        for (const row of erased) {
          const at = Date.now() as Timestamp;
          await queueErase(tx, { id: newChangeId(at), at, kind: 'lookup.erase', lookupId: row.entity.value.id });
          await ask(tx.objectStore('lookups').put({ ...row, requeued: true } satisfies LookupRow));
        }
        return { value: taken, pages: [] };
      }),
      confirm: (user, offered, result) => write(['session', ...COPY_STORES], async (tx) => {
        if (!holds(await sessionIn(tx), user)) return { value: undefined, pages: [] };
        const state = await replicaStateIn(tx);
        const pages = new Set<PageKey | 'all'>();
        const sent = new Set(offered.map((ref) => JSON.stringify(ref)));
        for (const entity of result.entities) {
          const ref = refOf(entity);
          if (!sent.has(JSON.stringify(ref))) {
            const { store, key } = placeOf(ref);
            const held = await get<ReplicaRow>(tx.objectStore(store), key);
            if (held !== undefined && held.gen < state.gen && owed(held)) continue;
          }
          const page = await copyIn(tx, user, entity, state);
          if (page !== null) pages.add(page);
        }
        await ask(tx.objectStore('meta').put(state, REPLICA_STATE));
        const refused = new Map(result.rejected.map(({ index, code }) => [index, code]));
        for (const [index, ref] of offered.entries()) {
          const { store, key } = placeOf(ref);
          const source = tx.objectStore(store);
          const row = await get<ReplicaRow>(source, key);
          if (row === undefined || row.gen === state.gen || !owed(row)) continue;
          const code = refused.get(index);
          await ask(source.put(code === undefined ? strikeOf(row, 'internal') : { ...row, parked: true, error: code }));
        }
        return { value: undefined, pages: noticeOf(pages) };
      }),
      strike: (user, ref, error) => write(['session', 'meta', ...REPLICA], async (tx) => {
        if (!holds(await sessionIn(tx), user)) return { value: undefined, pages: [] };
        const { gen } = await replicaStateIn(tx);
        const { store, key } = placeOf(ref);
        const source = tx.objectStore(store);
        const row = await get<ReplicaRow>(source, key);
        if (row !== undefined && row.gen < gen && owed(row)) await ask(source.put(strikeOf(row, error)));
        return { value: undefined, pages: [] };
      }),
      retry: (user) => write(['session', 'meta', ...REPLICA], async (tx) => {
        if (!holds(await sessionIn(tx), user)) return { value: undefined, pages: [] };
        const { gen } = await replicaStateIn(tx);
        await older(tx, gen, (row, cursor) => {
          if (row.parked === true) cursor.update({ ...row, parked: false, strikes: 0, error: null });
          return true;
        });
        return { value: undefined, pages: [] };
      }),
    },
    changes: {
      enqueue: (changes) => write(['session', 'changes', 'local', 'lookups', 'drafts'], async (tx) => {
        const session = await sessionIn(tx);
        const owner = ownerOf(session);
        const local = tx.objectStore('local');
        const drafted: ChangeId[] = [];
        let ruled = false;
        for (const change of changes) {
          if (await aimsAtDraft(tx, session, change)) {
            drafted.push(change.id);
            continue;
          }
          if (change.kind === 'ignore.rule') {
            const { scope, value, subdomains, ignored } = change;
            if (owner === 'guest') await ask(local.put({ entity: { type: 'ignore', value: { scope, value, subdomains, ignored } }, key: [scope, value], attempts: 0, ...lateOf(session) } satisfies LocalRow));
            else await ask(local.delete(['ignore', [scope, value]]));
            ruled = true;
          }
          if (owner === 'guest') continue;
          if (change.kind === 'lookup.erase') await queueErase(tx, change);
          else await ask(tx.objectStore('changes').add(queued(change)));
        }
        return { value: { owner, drafted }, pages: owner === 'guest' && ruled ? 'all' : [] };
      }),
      next: (user, final, limit) => read(['session', 'changes'], async (tx) => {
        const session = await sessionIn(tx);
        const taken: QueuedChange[] = [];
        if (session?.user !== user || (session.leaving && !final) || !(limit >= 1)) return taken;
        await each<QueuedChange>(tx.objectStore('changes'), null, 'next', (row) => {
          if (!row.parked) taken.push(row);
          return taken.length < Math.min(limit, PAGE_ROWS);
        });
        return taken;
      }),
      settle: (user, seqs, result) => write(['session', ...COPY_STORES], async (tx) => {
        if ((await sessionIn(tx))?.user !== user) return { value: undefined, pages: [] };
        const changes = tx.objectStore('changes');
        for (const [i, verdict] of result.results.entries()) {
          const seq = seqs[i];
          const row = seq === undefined ? undefined : await get<QueuedChange>(changes, seq);
          if (row === undefined || row.change.id !== verdict.id) continue;
          if (verdict.status === 'rejected') await ask(changes.put({ ...row, parked: true, error: verdict.code }));
          else await ask(changes.delete(row.seq));
        }
        const state = await replicaStateIn(tx);
        const pages = new Set<PageKey | 'all'>();
        for (const entity of result.entities) {
          const page = await copyIn(tx, user, entity, state);
          if (page !== null) pages.add(page);
        }
        await ask(tx.objectStore('meta').put(state, REPLICA_STATE));
        return { value: undefined, pages: noticeOf(pages) };
      }),
      strike: (seq, error) => write(['session', 'changes'], async (tx) => {
        const changes = tx.objectStore('changes');
        const session = await sessionIn(tx);
        const row = await get<QueuedChange>(changes, seq);
        if (session === null || row === undefined || row.parked) return { value: undefined, pages: [] };
        const attempts = row.attempts + 1;
        await ask(changes.put(attempts < STRIKES ? { ...row, attempts } : { ...row, attempts, parked: true, error }));
        return { value: undefined, pages: [] };
      }),
      parked: () => read(['session', 'changes'], async (tx) => {
        const taken: QueuedChange[] = [];
        if ((await sessionIn(tx)) === null) return taken;
        await each<QueuedChange>(tx.objectStore('changes'), null, 'next', (row) => {
          if (row.parked) taken.push(row);
          return taken.length < PAGE_ROWS;
        });
        return taken;
      }),
      unpark: (seq) => write(['session', 'changes'], async (tx) => {
        const changes = tx.objectStore('changes');
        const session = await sessionIn(tx);
        const row = await get<QueuedChange>(changes, seq);
        if (session === null || row?.parked !== true) return { value: undefined, pages: [] };
        await ask(changes.delete(seq));
        await ask(changes.add(queued(row.change)));
        return { value: undefined, pages: [] };
      }),
      drop: (seq) => write(['session', 'changes'], async (tx) => {
        const changes = tx.objectStore('changes');
        const session = await sessionIn(tx);
        const row = await get<QueuedChange>(changes, seq);
        if (session !== null && row?.parked === true) await ask(changes.delete(seq));
        return { value: undefined, pages: [] };
      }),
    },
    local: {
      put: (lookup, entities) => write(['session', 'drafts', 'lookups', 'dictionary', 'local'], async (tx) => {
        const session = await sessionIn(tx);
        const owner = await lookupOwner(tx, session, lookup);
        if (owner === null || !sees(session, owner)) return { value: undefined, pages: [] };
        const local = tx.objectStore('local');
        let changed = false;
        for (const entity of entities) {
          const key: IDBValidKey = entity.type === 'dictionary' ? entity.value.wordKey : [entity.value.scope, entity.value.value];
          if (entity.type === 'dictionary') {
            const held = await get<LocalRow>(local, ['dictionary', key]);
            const replica = replicaOf(session) ? await get<DictionaryRow>(tx.objectStore('dictionary'), key) : undefined;
            const current = winner(replica?.entity.value ?? null, held?.entity.type === 'dictionary' ? held.entity.value : null);
            if (current !== null && !replacesEntry(current, entity.value)) continue;
          }
          const row: LocalRow = { entity, key, attempts: 0, ...(owner === 'guest' ? lateOf(session) : {}) };
          await ask(local.put(row));
          changed = true;
        }
        return { value: undefined, pages: changed ? 'all' : [] };
      }),
      dictionary: (word) => read(['session', 'dictionary', 'local'], async (tx) => entryIn(tx, await sessionIn(tx), word)),
      unsent: (user, limit) => read(['session', 'local'], async (tx) => {
        const taken: ImportEntity[] = [];
        if (!holds(await sessionIn(tx), user) || !(limit >= 1)) return taken;
        await each<LocalRow>(tx.objectStore('local'), null, 'next', (row) => {
          if (row.attempts < STRIKES) taken.push(row.entity);
          return taken.length < Math.min(limit, PAGE_ROWS);
        });
        return taken;
      }),
      strike: (entity) => write(['session', 'local'], async (tx) => {
        const local = tx.objectStore('local');
        const session = await sessionIn(tx);
        const key: IDBValidKey = entity.type === 'dictionary' ? ['dictionary', entity.value.wordKey] : ['ignore', [entity.value.scope, entity.value.value]];
        const row = await get<LocalRow>(local, key);
        if (session === null || row === undefined) return { value: undefined, pages: [] };
        await ask(local.put({ ...row, attempts: row.attempts + 1 }));
        return { value: undefined, pages: [] };
      }),
    },
    usage: {
      push: (report) => write(['session', 'usage'], async (tx) => {
        if (ownerOf(await sessionIn(tx)) === 'guest') await ask(tx.objectStore('usage').add(report));
        return { value: undefined, pages: [] };
      }),
      take: (limit) => write(['session', 'usage'], async (tx) => {
        const taken: UsageReport[] = [];
        if (ownerOf(await sessionIn(tx)) !== 'guest' || !(limit >= 1)) return { value: taken, pages: [] };
        await each<UsageReport>(tx.objectStore('usage'), null, 'next', (report, cursor) => {
          taken.push(report);
          cursor.delete();
          return taken.length < Math.min(limit, PAGE_ROWS);
        });
        return { value: taken, pages: [] };
      }),
      queued: () => read(['session', 'usage'], async (tx) => ownerOf(await sessionIn(tx)) === 'guest' && (await ask(tx.objectStore('usage').count())) > 0),
      clear: () => write(['session', 'usage'], async (tx) => {
        if (ownerOf(await sessionIn(tx)) === 'guest') await ask(tx.objectStore('usage').clear());
        return { value: undefined, pages: [] };
      }),
    },
    reads: {
      ...libraryOn(read),
      exportPage: (cursor, limit) => read(['session', 'meta', 'drafts', 'local', ...REPLICA], async (tx) => {
        const session = await sessionIn(tx);
        const [from, after] = exportCursorOf(cursor);
        const size = Math.max(1, Math.min(limit, PAGE_ROWS));
        const entities: ImportEntity[] = [];
        let last: Exported | null = null;
        for (const family of EXPORT_ORDER.slice(EXPORT_ORDER.indexOf(from))) {
          for (const row of await exportRows(tx, session, family, family === from ? after : null, size - entities.length)) {
            entities.push(row.entity);
            last = row;
          }
          if (entities.length === size) break;
        }
        const next = entities.length === size && last !== null ? JSON.stringify([last.family, last.key]) : null;
        return { entities, next, complete: !replicaOf(session) || (await replicaStateIn(tx)).pulled };
      }),
      pageMarks: (page, options) => read(['session', 'ignore', 'local', 'lookups', 'drafts', 'words', 'dictionary'], async (tx): Promise<PageMarks> => {
        const details = options?.details ?? true;
        const session = await sessionIn(tx);
        const pageKey = pageKeyOf(page);
        const lookups = tx.objectStore('lookups');

        const accountRules = replicaOf(session) ? (await all<IgnoreRow>(tx.objectStore('ignore'), null)).map((row) => row.entity.value) : [];
        const taken = new Set(accountRules.map((rule) => `${rule.scope}\n${rule.value}`));
        const localRules = (await all<LocalRow>(tx.objectStore('local'), IDBKeyRange.bound(['ignore'], ['ignore\u0000'], false, true)))
          .flatMap((row) => (row.entity.type === 'ignore' && !taken.has(`${row.entity.value.scope}\n${row.entity.value.value}`) ? [{ ...row.entity.value, rev: 0 as Rev }] : []));
        const ignoredBy = ignoreRulesFor([...accountRules, ...localRules], page).slice(0, PAGE_ROWS);

        type Placed = { id: LookupId; placeKey: LookupKeys['placeKey']; answered: boolean; build: () => Promise<MarkView> };
        const placed: Placed[] = [];
        const saved = replicaOf(session) ? await all<LookupRow>(lookups.index('pageKey'), pageKey) : [];
        for (const row of saved) {
          const { entity, keys } = row;
          if (entity.type !== 'lookup' || entity.value.hidden || keys === undefined) continue;
          const lookup = entity.value;
          placed.push({ id: lookup.id, placeKey: keys.placeKey, answered: lookup.answer !== null, build: async () => mark(lookup, keys, false) });
        }
        for (const row of await all<DraftRow>(tx.objectStore('drafts').index('pageKey'), pageKey)) {
          if (!sees(session, row.owner) || (replicaOf(session) && await get<LookupRow>(lookups, row.draft.capture.id) !== undefined)) continue;
          placed.push({ id: row.draft.capture.id, placeKey: row.keys.placeKey, answered: answerOf(row) !== null, build: async () => draftMark(row) });
        }

        const forms = new Map<LemmaKey, Promise<WordKey[]>>();
        const formsOf = (lemma: LemmaKey): Promise<WordKey[]> => {
          const known = forms.get(lemma);
          if (known !== undefined) return known;
          const walked = formsIn(lookups, lemma);
          forms.set(lemma, walked);
          return walked;
        };
        const base = (id: LookupId, keys: LookupKeys, capture: { text: string; anchor: MarkView['anchor']; page: Lookup['page']; context: Lookup['context'] }, answer: Answer | null) => ({
          lookupId: id, mode: keys.mode, text: capture.text, anchor: capture.anchor, pageIndex: capture.page.kind === 'pdf' ? capture.page.pageIndex : null,
          sentence: capture.context.sentence, meaning: meaningOf(answer), sections: sectionsOf(answer), answerLemma: answer?.kind === 'word' ? answer.lemma : null,
        });
        const dictionaryOf = async (keys: LookupKeys): Promise<Pick<MarkView, 'phonetic' | 'senses'>> => {
          const entry = details && keys.mode === 'word' ? await entryIn(tx, session, keys.wordKey) : null;
          return { phonetic: entry?.phonetic ?? null, senses: entry?.senses ?? [] };
        };
        const mark = async (lookup: Lookup, keys: LookupKeys, pending: boolean): Promise<MarkView> => {
          const [word, lemmaForms, dictionary] = await Promise.all([
            !details || lookup.lemma === null ? undefined : get<WordRow>(tx.objectStore('words'), lookup.lemma),
            !details || lookup.lemma === null ? [] : formsOf(lookup.lemma),
            dictionaryOf(keys),
          ]);
          return { ...base(lookup.id, keys, lookup, lookup.answer), pending, waiting: false, lemma: lookup.lemma, status: word?.entity.value.status ?? null, forms: lemmaForms, ...dictionary };
        };
        const draftMark = async (row: DraftRow): Promise<MarkView> => ({
          ...base(row.draft.capture.id, row.keys, row.draft.capture, answerOf(row)), pending: true, waiting: row.status === 'open', lemma: null, status: null,
          forms: row.keys.mode === 'word' ? [row.keys.wordKey] : [], ...await dictionaryOf(row.keys),
        });

        const kept = bestPerPlace(placed).sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).slice(0, PAGE_ROWS);
        return { pageKey, ignoredBy, marks: await Promise.all(kept.map((best) => best.build())) };
      }),
      formsOf: (lemmas) => read(['session', 'lookups'], async (tx) => {
        const session = await sessionIn(tx);
        const asked = [...new Set(lemmas)].slice(0, PAGE_ROWS);
        if (!replicaOf(session)) return asked.map((lemma) => ({ lemma, forms: [] }));
        const lookups = tx.objectStore('lookups');
        return Promise.all(asked.map(async (lemma) => ({ lemma, forms: await formsIn(lookups, lemma) })));
      }),
      markDictionary: (id) => read(['session', 'lookups', 'drafts', 'local', 'dictionary'], async (tx) => {
        const session = await sessionIn(tx);
        const saved = replicaOf(session) ? await get<LookupRow>(tx.objectStore('lookups'), id) : undefined;
        const draft = saved === undefined ? await get<DraftRow>(tx.objectStore('drafts'), id) : undefined;
        const keys = saved?.entity.type === 'lookup' ? saved.keys : draft !== undefined && sees(session, draft.owner) ? draft.keys : undefined;
        return keys?.mode === 'word' ? entryIn(tx, session, keys.wordKey) : null;
      }),
      recall: (keys) => read(['session', 'lookups', 'drafts'], async (tx): Promise<RecallCandidate[]> => {
        const session = await sessionIn(tx);
        const lookups = tx.objectStore('lookups');
        const found = new Map<LookupId, RecallCandidate>();
        const share = PAGE_ROWS / 4;
        if (replicaOf(session)) {
          for (const index of ['placeKey', 'spotKey'] as const) {
            for (const row of await newest<LookupRow>(lookups.index(index), keys[index], share)) {
              if (row.entity.type !== 'lookup' || row.keys === undefined) continue;
              const { id, answer, hidden, lemma } = row.entity.value;
              found.set(id, { id, keys: row.keys, answer, hidden, lemma });
            }
          }
        }
        const drafts = tx.objectStore('drafts');
        for (const index of ['placeKey', 'spotKey'] as const) {
          for (const row of await newest<DraftRow>(drafts.index(index), keys[index], share)) {
            const id = row.draft.capture.id;
            if (row.status === 'open' || !sees(session, row.owner) || found.has(id) || (replicaOf(session) && await get<LookupRow>(lookups, id) !== undefined)) continue;
            found.set(id, { id, keys: row.keys, answer: answerOf(row), hidden: false, lemma: null });
          }
        }
        return [...found.values()];
      }),
      history: (query) => read(['session', 'lookups', 'words', 'drafts'], async (tx) => {
        const session = await sessionIn(tx);
        const limit = Math.min(query.limit, PAGE_ROWS);
        const pageKey = query.page === undefined ? null : pageKeyOfQuery(query.page);
        const search = query.search?.toLowerCase() ?? null;
        const before = (id: LookupId): boolean => query.cursor === null || id < query.cursor;
        const matches = (item: { mode: 'word' | 'passage'; hidden: boolean; text: string; sentence: string; answer: Answer | null }): boolean =>
          (query.mode === undefined || item.mode === query.mode)
          && (query.hidden === 'include' || (query.hidden === 'only') === item.hidden)
          && (search === null || [item.text, item.sentence, meaningOf(item.answer) ?? ''].some((text) => text.toLowerCase().includes(search)));
        const range = query.cursor === null ? null : IDBKeyRange.upperBound(query.cursor, true);
        const scan = <V>(store: IDBObjectStore, keep: (row: V) => boolean, out: V[]): Promise<void> =>
          each<V>(pageKey === null ? store : store.index('pageKey'), pageKey ?? range, 'prev', (row) => {
            if (keep(row)) out.push(row);
            return out.length <= limit;
          });

        const saved: Lookup[] = [];
        if (replicaOf(session)) {
          const rows: LookupRow[] = [];
          await scan<LookupRow>(tx.objectStore('lookups'), (row) => {
            if (row.entity.type !== 'lookup' || !before(row.entity.value.id)) return false;
            const lookup = row.entity.value;
            return matches({ mode: lookup.mode, hidden: lookup.hidden, text: lookup.text, sentence: lookup.context.sentence, answer: lookup.answer });
          }, rows);
          for (const row of rows) if (row.entity.type === 'lookup') saved.push(row.entity.value);
        }
        const drafts: DraftRow[] = [];
        await scan<DraftRow>(tx.objectStore('drafts'), (row) => sees(session, row.owner) && before(row.draft.capture.id)
          && matches({ mode: row.keys.mode, hidden: false, text: row.draft.capture.text, sentence: row.draft.capture.context.sentence, answer: answerOf(row) }), drafts);

        const items = new Map<LookupId, HistoryItem>();
        for (const lookup of saved) {
          const word = lookup.lemma === null ? undefined : await get<WordRow>(tx.objectStore('words'), lookup.lemma);
          items.set(lookup.id, savedItem(lookup, word?.entity.value.status ?? null));
        }
        for (const row of drafts) if (!items.has(row.draft.capture.id)) items.set(row.draft.capture.id, deviceItem(row));
        const ordered = [...items.values()].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
        const page = ordered.slice(0, limit);
        return { items: page, next: ordered.length > limit && page.length > 0 ? page[page.length - 1].id : null };
      }),
      item: (id) => read(['session', 'lookups', 'words', 'drafts'], async (tx) => {
        const session = await sessionIn(tx);
        if (replicaOf(session)) {
          const row = await get<LookupRow>(tx.objectStore('lookups'), id);
          if (row?.entity.type === 'lookup.erased') return null;
          if (row?.entity.type === 'lookup') {
            const lookup = row.entity.value;
            const word = lookup.lemma === null ? undefined : await get<WordRow>(tx.objectStore('words'), lookup.lemma);
            return savedItem(lookup, word?.entity.value.status ?? null);
          }
        }
        const draft = await get<DraftRow>(tx.objectStore('drafts'), id);
        return draft !== undefined && sees(session, draft.owner) ? deviceItem(draft) : null;
      }),
      pending: () => read(['session', 'drafts', 'changes', 'meta', ...REPLICA], async (tx): Promise<PendingSummary> => {
        const session = await sessionIn(tx);
        const drafts = { open: 0, ready: 0, rejected: 0 };
        await each<DraftRow>(tx.objectStore('drafts'), null, 'next', (row) => {
          if (sees(session, row.owner)) drafts[row.status]++;
          return true;
        });
        const changes = { queued: 0, parked: 0 };
        await each<QueuedChange>(tx.objectStore('changes'), null, 'next', (row) => {
          changes[row.parked ? 'parked' : 'queued']++;
          return true;
        });
        if (session === null) return { session: 'none', drafts, changes, unreturned: 0, replica: 'none', syncedAt: null };
        const { gen, diverged, pulled, pulledAt } = await replicaStateIn(tx);
        let unreturned = 0;
        await older(tx, gen, (row) => {
          if (row.parked === true) unreturned++;
          return true;
        });
        return { session: session.expired ? 'expired' : 'active', drafts, changes, unreturned, replica: diverged !== null ? 'diverged' : pulled ? 'complete' : 'partial', syncedAt: pulledAt };
      }),
    },
    onChange: (listener) => { listeners.push(listener); },
    close: () => db.close(),
  };
}
