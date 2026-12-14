import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants, Database } from 'bun:sqlite';
import type { Store } from '@meng/core';
import { quotaKeyOf } from '@meng/core/accounts';
import type { Account } from '@meng/core/accounts';
import type { Answer, Capture, LemmaKey, Lookup, LookupKeys, PageRef, Rev, Timestamp } from '@meng/domain';
import { deriveKeys, lemmaKey, newLookupId } from '@meng/domain';
import { openSqliteStore } from '../src/index.ts';

export const T0 = Date.UTC(2026, 10, 22, 10, 0, 0) as Timestamp;

export function tempFile(name = 'meng.sqlite'): { file: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'meng-store-'));
  return { file: join(dir, name), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
export function withStore(run: (store: Store, file: string) => void): void {
  const { file, cleanup } = tempFile();
  const store = openSqliteStore(file);
  try { run(store, file); } finally { store.close(); cleanup(); }
}
/** The system SQLite of macOS refuses a read-only connection on a closed store, whose `-shm` file is gone, so a test reads through a read-write one that cannot create the file. */
export function openToRead(file: string): Database {
  const db = new Database(file, { readwrite: true, create: false });
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  return db;
}
export function rowsOf<R>(file: string, sql: string, ...params: Array<string | number>): R[] {
  const db = openToRead(file);
  try { return db.prepare(sql).all(...params) as R[]; } finally { db.close(); }
}

export function signUp(store: Store, subject: string): Account {
  return store.write((tx) => {
    const identity = { provider: 'google', subject } as const;
    return tx.accounts.findOrCreateUser(identity, quotaKeyOf(tx.accounts.quotaSalt(), identity), null);
  });
}

export function capture(text: string, sentence: string, page: PageRef = { kind: 'web', url: 'https://example.com/a', title: 'A' }, at = T0): Capture {
  return {
    id: newLookupId(at), text, context: { sentence, paragraph: sentence, before: '', after: '' }, page,
    anchor: { exact: text, prefix: sentence.slice(0, 8), suffix: '' }, capturedAt: at,
  };
}
const answerOf = (keys: LookupKeys, text: string): Answer =>
  (keys.mode === 'word'
    ? { kind: 'word', contract: 'word@1', meaning: `meaning of ${text}`, lemma: lemmaKey(text), sections: [] }
    : { kind: 'passage', contract: 'passage@1', translation: `translation of ${text}`, sections: [] });
export function lookupFor(source: Capture, rev: Rev, extra: { hidden?: boolean; lemma?: LemmaKey; answered?: boolean } = {}): { lookup: Lookup; keys: LookupKeys } {
  const keys = deriveKeys(source);
  const answer = extra.answered === false ? null : answerOf(keys, source.text);
  const base = { ...source, committedAt: (source.capturedAt + 1) as Timestamp, answer, aiError: null, receipt: null, reusedFrom: null, rev, hidden: extra.hidden ?? false };
  const lookup: Lookup = keys.mode === 'word'
    ? { ...base, mode: 'word', lemma: extra.lemma ?? lemmaKey(source.text) }
    : { ...base, mode: 'passage', lemma: null };
  return { lookup, keys };
}
