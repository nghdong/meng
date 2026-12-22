/// <reference types="bun-types/sqlite.d.ts" />
import { randomBytes } from 'node:crypto';
import { renameSync, rmSync } from 'node:fs';
import { constants, Database, type SQLQueryBindings, type Statement } from 'bun:sqlite';
import type { LookupIndex, Reads, Store, Tx, VaultTx } from '@meng/core';
import { userIdOf } from '@meng/core/accounts';
import type { Account, AccountsTx, AgentGrant, Grant } from '@meng/core/accounts';
import { heldFund, monthOf } from '@meng/core/billing';
import type { LedgerTx } from '@meng/core/billing';
import type { ActivityReads, ActivityRow, ActivityTx, LedgerPeople } from '@meng/core/activity';
import type { AdminReads, AdminWindow, LedgerTotals } from '@meng/core/admin';
import type { GroupReads, GroupsTx, KeyGroup, Membership } from '@meng/core/group';
import type { HeldKey, HeldReads, HeldTx } from '@meng/core/held';
import type { ReportReads, ReportSummary, ReportsTx, StoredReport } from '@meng/core/reports';
import { SENDER_DETAIL } from '@meng/core/reports';
import type {
  ChangeBody, ChangeId, ClientId, ContractId, Digest, DictionaryEntry, Entity, EntityFamily, ErasedLookup, GrantId, GroupId, GuestId, IgnoreRule, ImportEntity,
  LedgerEntry, LedgerPrincipal, LemmaKey, LibraryReads, LoggedChange, Lookup, LookupFacts, LookupId, LookupKeys, LookupQuery, MemberId, MengError, PageKey, PayerSource, PlaceKey, QuotaKey,
  RecallCandidate, ReportId, ReportImageType, ReportKind, Rev, SpotKey, Timestamp, TokenUsage, UserId, VaultHead, Word, WordKey, WordStats, WordSummary,
} from '@meng/domain';
import {
  ADMIN_EXCERPT, GROUP, KEYS_VERSION, LIFETIME, LIMITS, captureOf, deriveKeys, entityBytes, entityStamp, foldSearch, ignoreRulePage, includesFolded, keepsStatus, lookupCursor, moveDigest,
  pageLimit, refOf, revOf, takePage, toImportEntity, wordOrDefault, wordPage,
} from '@meng/domain';
import { INCLUDES, LIBRARY_SQL } from './library-sql.ts';

export function openSqliteStore(file: string): Store {
  const db = new Database(file);
  try {
    dropWalOnClose(db);
    db.exec('PRAGMA busy_timeout = 5000');
    refuseNewer(db, file);
    enterWal(db);
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db, file);
    transaction(db, () => prepareSettings(db));
  } catch (error) {
    db.close();
    throw error;
  }
  return storeOn(db);
}
/**
 * `VACUUM INTO` refuses to overwrite, so the copy goes to a temporary path, cleared first, and is then renamed over `target`.
 * The connection is read-write because the system SQLite of macOS refuses a read-only one on a stopped store, whose `-shm` file is gone.
 * `VACUUM INTO` writes only to the temporary path, and `create: false` keeps a wrong `file` an error.
 * The copy must pass `checkIntegrity` before it takes the place of `target`.
 */
export function backupSqlite(file: string, target: string): void {
  const temporary = `${target}.tmp`;
  rmSync(temporary, { force: true });
  const db = new Database(file, { readwrite: true, create: false });
  try {
    dropWalOnClose(db);
    db.exec('PRAGMA busy_timeout = 5000');
    db.run('VACUUM INTO ?', [temporary]);
  } finally {
    db.close(true);
  }
  try {
    checkIntegrity(temporary);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  renameSync(temporary, target);
}

/** Throws unless `PRAGMA integrity_check` of the closed file `file` answers `ok`. `backupSqlite` runs it on the copy before the rename, so a bad copy never replaces a good backup. */
export function checkIntegrity(file: string): void {
  let answer: string[];
  try {
    const db = new Database(file, { readwrite: true, create: false });
    try {
      answer = db.query<{ integrity_check: string }, []>('PRAGMA integrity_check').all().map((row) => row.integrity_check);
    } finally {
      db.close(true);
    }
  } catch (error) {
    throw new Error(`${file} is not a readable SQLite file: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (answer.length !== 1 || answer[0] !== 'ok') throw new Error(`${file} fails the integrity check: ${answer.slice(0, 5).join('; ')}`);
}

export const MIGRATIONS: readonly string[] = [`
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;

  CREATE TABLE users (
    id TEXT PRIMARY KEY, quota_key TEXT NOT NULL, email TEXT, created_at INTEGER NOT NULL,
    rev INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0,
    digest_lookup INTEGER NOT NULL DEFAULT 0, digest_word INTEGER NOT NULL DEFAULT 0,
    digest_dictionary INTEGER NOT NULL DEFAULT 0, digest_ignore INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE identities (
    provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (provider, subject)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE grants (
    id TEXT PRIMARY KEY, secret_hash TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    client TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL, revoked_at INTEGER
  ) STRICT;
  CREATE INDEX ix_grants_user ON grants (user_id);

  CREATE TABLE lookups (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE, id TEXT NOT NULL, rev INTEGER NOT NULL,
    erased_at INTEGER,
    mode TEXT, lemma TEXT, hidden INTEGER, captured_at INTEGER,
    page_key TEXT, place_key TEXT, spot_key TEXT,
    facts TEXT, raw TEXT,
    PRIMARY KEY (user_id, id)
  ) STRICT;
  CREATE INDEX ix_lookups_rev ON lookups (user_id, rev);
  CREATE INDEX ix_lookups_place ON lookups (user_id, place_key) WHERE erased_at IS NULL;
  CREATE INDEX ix_lookups_spot ON lookups (user_id, spot_key) WHERE erased_at IS NULL;
  CREATE INDEX ix_lookups_lemma ON lookups (user_id, lemma, hidden, spot_key, captured_at) WHERE lemma IS NOT NULL;
  CREATE INDEX ix_lookups_page ON lookups (user_id, page_key, id) WHERE erased_at IS NULL;
  CREATE INDEX ix_lookups_hidden ON lookups (user_id, id) WHERE hidden = 1;
  CREATE INDEX ix_lookups_passage ON lookups (user_id, id) WHERE mode = 'passage';

  CREATE TABLE words (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE, lemma TEXT NOT NULL, rev INTEGER NOT NULL, status TEXT NOT NULL,
    PRIMARY KEY (user_id, lemma)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX ix_words_rev ON words (user_id, rev);
  CREATE TABLE dictionary (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE, word_key TEXT NOT NULL, rev INTEGER NOT NULL, entry TEXT NOT NULL,
    PRIMARY KEY (user_id, word_key)
  ) STRICT;
  CREATE INDEX ix_dictionary_rev ON dictionary (user_id, rev);
  CREATE TABLE ignore_rules (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE, scope TEXT NOT NULL, value TEXT NOT NULL, rev INTEGER NOT NULL,
    subdomains INTEGER NOT NULL, ignored INTEGER NOT NULL,
    PRIMARY KEY (user_id, scope, value)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX ix_ignore_rev ON ignore_rules (user_id, rev);
  CREATE TABLE changes (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE, id TEXT NOT NULL, kind TEXT NOT NULL, actor_client TEXT NOT NULL,
    at INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (user_id, id)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE ledger (
    lookup_id TEXT PRIMARY KEY, day TEXT NOT NULL, at INTEGER NOT NULL,
    principal_kind TEXT NOT NULL, principal_id TEXT NOT NULL,
    payer TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, contract TEXT NOT NULL,
    outcome TEXT NOT NULL, units INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL, cache_write_tokens INTEGER NOT NULL,
    cost_micro_usd INTEGER
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX ix_ledger_day ON ledger (day, payer, model);
  CREATE INDEX ix_ledger_principal ON ledger (principal_kind, principal_id, day);
  CREATE INDEX ix_ledger_reserved ON ledger (at) WHERE outcome = 'reserved';
  CREATE TABLE funds (owner TEXT NOT NULL, period TEXT NOT NULL, used INTEGER NOT NULL, PRIMARY KEY (owner, period)) STRICT, WITHOUT ROWID;
  CREATE TABLE usage_daily (
    day TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, lookups INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL, cache_write_tokens INTEGER NOT NULL,
    PRIMARY KEY (day, provider, model)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE closed_accounts (quota_key TEXT PRIMARY KEY, count INTEGER NOT NULL) STRICT, WITHOUT ROWID;
`,
`CREATE INDEX ix_lookups_lemma_id ON lookups (user_id, lemma, id, spot_key) WHERE lemma IS NOT NULL;
CREATE INDEX ix_lookups_meaning ON lookups (user_id, lemma, id) WHERE lemma IS NOT NULL AND hidden = 0 AND facts ->> '$.answer.kind' = 'word';`,
`CREATE TABLE reports (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, sender TEXT NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL, reply_to TEXT,
  details TEXT NOT NULL, bytes INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_reports_at ON reports (at);
CREATE INDEX ix_reports_sender ON reports (sender);
CREATE TABLE report_images (
  report_id TEXT NOT NULL REFERENCES reports (id) ON DELETE CASCADE, position INTEGER NOT NULL, type TEXT NOT NULL, name TEXT NOT NULL, data BLOB NOT NULL,
  PRIMARY KEY (report_id, position)
) STRICT;`,
`CREATE TABLE activity (
  period TEXT PRIMARY KEY, seen_users INTEGER NOT NULL, seen_guests INTEGER NOT NULL, lookup_users INTEGER NOT NULL, lookup_guests INTEGER NOT NULL,
  runs INTEGER NOT NULL
) STRICT, WITHOUT ROWID;`,
`ALTER TABLE grants ADD COLUMN agent TEXT;`,
"CREATE INDEX ix_lookups_live ON lookups (user_id, facts ->> '$.committedAt', id) WHERE erased_at IS NULL;",
`CREATE TABLE activity_keys (period TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (period, kind, key)) STRICT, WITHOUT ROWID;`,
`ALTER TABLE lookups ADD COLUMN kept_at INTEGER;
UPDATE lookups SET kept_at = facts ->> '$.committedAt' WHERE erased_at IS NULL;
DROP INDEX ix_lookups_live;
CREATE INDEX ix_lookups_kept ON lookups (user_id, kept_at, id) WHERE erased_at IS NULL;`,
`CREATE TABLE held_keys (
  user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE, id TEXT NOT NULL UNIQUE, provider TEXT NOT NULL, model TEXT NOT NULL,
  sealed BLOB NOT NULL, hint TEXT NOT NULL, cap_micro_usd INTEGER NOT NULL, paused_by TEXT, trouble TEXT, rest_until INTEGER, created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;`,
`CREATE TABLE key_groups (
  id TEXT PRIMARY KEY, lead_id TEXT NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE, name TEXT NOT NULL, lead_name TEXT NOT NULL,
  size INTEGER NOT NULL, per_day INTEGER NOT NULL, paused_by TEXT, code TEXT NOT NULL UNIQUE, code_until INTEGER NOT NULL, created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TABLE group_members (
  user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE, id TEXT NOT NULL UNIQUE, group_id TEXT NOT NULL REFERENCES key_groups (id) ON DELETE CASCADE,
  name TEXT NOT NULL, uses INTEGER NOT NULL, joined_at INTEGER NOT NULL, removed_at INTEGER
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_group_members ON group_members (group_id, joined_at, id);
CREATE TABLE group_blocks (quota_key TEXT PRIMARY KEY, group_id TEXT NOT NULL UNIQUE) STRICT, WITHOUT ROWID;
ALTER TABLE ledger ADD COLUMN group_id TEXT;
ALTER TABLE ledger ADD COLUMN group_lead TEXT;
ALTER TABLE held_keys ADD COLUMN fingerprint TEXT;
CREATE UNIQUE INDEX ix_held_keys_fingerprint ON held_keys (fingerprint);`,
];

/** On macOS, Bun uses the system SQLite, which keeps the `-wal` and `-shm` files after the last close unless this is off. */
const dropWalOnClose = (db: Database): void => {
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
};
const userVersion = (db: Database): number => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
function refuseNewer(db: Database, file: string): void {
  const version = userVersion(db);
  if (version > MIGRATIONS.length) {
    throw new Error(`${file} has user_version ${version}, but this server knows only ${MIGRATIONS.length}: run a newer server on this file`);
  }
}
/** When several processes switch a new file to WAL at once, SQLite returns `SQLITE_BUSY` to the losers at once, without waiting for `busy_timeout`. */
function enterWal(db: Database): void {
  for (const deadline = Date.now() + 5000; ;) {
    try {
      db.exec('PRAGMA journal_mode = WAL');
      return;
    } catch (error) {
      if ((error as { errno?: number }).errno !== SQLITE_BUSY || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}
const SQLITE_BUSY = 5;
function migrate(db: Database, file: string): void {
  for (;;) {
    const done = transaction(db, () => {
      refuseNewer(db, file);
      const version = userVersion(db);
      if (version === MIGRATIONS.length) return true;
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      return false;
    });
    if (done) return;
  }
}
function prepareSettings(db: Database): void {
  db.query("INSERT INTO settings (key, value) VALUES ('quota_salt', ?) ON CONFLICT (key) DO NOTHING").run(randomBytes(32).toString('base64url'));
  const stored = db.query("SELECT value FROM settings WHERE key = 'keys_version'").get() as { value: string } | null;
  if (stored?.value === String(KEYS_VERSION)) return;
  rebuildKeys(db);
  db.query("INSERT INTO settings (key, value) VALUES ('keys_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(KEYS_VERSION));
}
function rebuildKeys(db: Database): void {
  const page = db.query('SELECT rowid, facts FROM lookups WHERE rowid > ? AND facts IS NOT NULL ORDER BY rowid LIMIT 1000');
  const update = db.query('UPDATE lookups SET page_key = ?, place_key = ?, spot_key = ? WHERE rowid = ?');
  for (let after = 0; ;) {
    const rows = page.all(after) as Array<{ rowid: number; facts: string }>;
    if (rows.length === 0) return;
    for (const row of rows) {
      const keys = deriveKeys(captureOf(JSON.parse(row.facts) as LookupFacts));
      update.run(keys.pageKey, keys.placeKey, keys.spotKey, row.rowid);
    }
    after = rows[rows.length - 1].rowid;
  }
}
function transaction<T>(db: Database, work: () => T, begin = 'BEGIN IMMEDIATE'): T {
  db.exec(begin);
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.inTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

interface Sql {
  get<R>(sql: string, ...params: SQLQueryBindings[]): R | undefined;
  all<R>(sql: string, ...params: SQLQueryBindings[]): R[];
  run(sql: string, ...params: SQLQueryBindings[]): void;
}
const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  (typeof value === 'object' || typeof value === 'function') && value !== null && typeof (value as { then?: unknown }).then === 'function';

function storeOn(db: Database): Store {
  db.function(INCLUDES, { deterministic: true, varargs: true }, (folded, ...texts) =>
    (texts.some((text) => includesFolded(folded as string, text as string | null)) ? 1 : 0));
  const statements = new Map<string, Statement>();
  const prepared = (sql: string): Statement => {
    let statement = statements.get(sql);
    if (statement === undefined) statements.set(sql, (statement = db.prepare(sql)));
    return statement;
  };
  /** `bun:sqlite` binds `undefined` as `NULL`, where `node:sqlite` threw, so a missing field would be stored silently. */
  const bound = (params: SQLQueryBindings[]): SQLQueryBindings[] => {
    if ((params as unknown[]).includes(undefined)) throw new Error('a SQL parameter is undefined');
    return params;
  };
  const sqlOn = (guard: () => void): Sql => ({
    get: <R>(sql: string, ...params: SQLQueryBindings[]) => { guard(); return (prepared(sql).get(...bound(params)) ?? undefined) as R | undefined; },
    all: <R>(sql: string, ...params: SQLQueryBindings[]) => { guard(); return prepared(sql).all(...bound(params)) as R[]; },
    run: (sql, ...params) => { guard(); prepared(sql).run(...bound(params)); },
  });
  let writing = false;
  const tx = txOn(sqlOn(() => {
    if (!writing) throw new Error('Store.write has already ended: its work must be synchronous, with no await (law 1)');
  }));
  return {
    write<T>(work: (tx: Tx) => T): T {
      return transaction(db, () => {
        writing = true;
        try {
          const result = work(tx);
          if (isThenable(result)) {
            Promise.resolve(result).catch(() => {});
            throw new Error('Store.write got work that returned a thenable: it must be synchronous, with no await (law 1)');
          }
          return result;
        } finally {
          writing = false;
        }
      });
    },
    read: readsOn(sqlOn(() => {}), (read) => (db.inTransaction ? read() : transaction(db, read, 'BEGIN'))),
    close() {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      for (const statement of statements.values()) statement.finalize();
      statements.clear();
      db.close(true);
    },
  };
}

function txOn(sql: Sql): Tx {
  return { vault: (owner) => vaultOn(sql, owner), ledger: ledgerOn(sql), accounts: accountsOn(sql), reports: reportsOn(sql), activity: activityOn(sql), held: heldOn(sql), groups: groupsOn(sql) };
}

interface LedgerRow {
  lookup_id: string; day: string; at: number; principal_kind: string; principal_id: string; payer: string; provider: string; model: string;
  contract: string; outcome: string; units: number; input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number;
  cost_micro_usd: number | null; group_id: string | null; group_lead: string | null;
}
const ledgerOf = (row: LedgerRow): LedgerEntry => ({
  lookupId: row.lookup_id as LookupId, at: row.at as Timestamp, day: row.day,
  principal: row.principal_kind === 'guest' ? { kind: 'guest', guest: row.principal_id as GuestId } : { kind: 'user', quota: row.principal_id as QuotaKey },
  receipt: {
    payer: row.payer, provider: row.provider, model: row.model, costMicroUsd: row.cost_micro_usd,
    usage: { input: row.input_tokens, output: row.output_tokens, cacheRead: row.cache_read_tokens, cacheWrite: row.cache_write_tokens },
  },
  contract: row.contract as ContractId, outcome: row.outcome as LedgerEntry['outcome'], units: row.units,
  ...(row.group_id === null || row.group_lead === null ? {} : { group: { id: row.group_id as GroupId, lead: row.group_lead as QuotaKey } }),
});
const principalColumns = (principal: LedgerPrincipal): [string, string] =>
  (principal.kind === 'guest' ? ['guest', principal.guest] : ['user', principal.quota]);
const usageColumns = ({ input, output, cacheRead, cacheWrite }: TokenUsage): number[] => [input, output, cacheRead, cacheWrite];
const usedOf = (sql: Sql, owner: string, period: string): number =>
  sql.get<{ used: number }>('SELECT used FROM funds WHERE owner = ? AND period = ?', owner, period)?.used ?? 0;

function ledgerOn(sql: Sql): LedgerTx {
  return {
    entry(lookupId) {
      const row = sql.get<LedgerRow>('SELECT * FROM ledger WHERE lookup_id = ?', lookupId);
      return row === undefined ? null : ledgerOf(row);
    },
    insert(entry) {
      const { receipt } = entry;
      sql.run(`INSERT INTO ledger (lookup_id, day, at, principal_kind, principal_id, payer, provider, model, contract, outcome, units,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micro_usd, group_id, group_lead)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      entry.lookupId, entry.day, entry.at, ...principalColumns(entry.principal), receipt.payer, receipt.provider, receipt.model, entry.contract,
      entry.outcome, entry.units, ...usageColumns(receipt.usage), receipt.costMicroUsd, entry.group?.id ?? null, entry.group?.lead ?? null);
    },
    close(lookupId, { outcome, receipt, units }) {
      sql.run(`UPDATE ledger SET outcome = ?, units = ?, payer = ?, provider = ?, model = ?,
        input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?, cost_micro_usd = ? WHERE lookup_id = ?`,
      outcome, units, receipt.payer, receipt.provider, receipt.model, ...usageColumns(receipt.usage), receipt.costMicroUsd, lookupId);
    },
    remove: (lookupId) => sql.run('DELETE FROM ledger WHERE lookup_id = ?', lookupId),
    used: (key) => usedOf(sql, key.owner, key.period),
    add(key, delta) {
      sql.run('INSERT INTO funds (owner, period, used) VALUES (?, ?, ?) ON CONFLICT (owner, period) DO UPDATE SET used = used + excluded.used',
        key.owner, key.period, delta);
      sql.run('DELETE FROM funds WHERE owner = ? AND period = ? AND used = 0', key.owner, key.period);
    },
    reserved: (olderThan) => sql.all<LedgerRow>("SELECT * FROM ledger WHERE outcome = 'reserved' AND at < ? ORDER BY at, lookup_id LIMIT ?",
      olderThan, BATCH_PAGE).map(ledgerOf),
    byokRows: (principal, day) => (sql.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM ledger WHERE principal_kind = ? AND principal_id = ? AND day = ? AND payer = 'byok'", ...principalColumns(principal), day,
    ) as { n: number }).n,
    addGuestUsage(day, provider, model, usage) {
      sql.run(`INSERT INTO usage_daily (day, provider, model, lookups, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
        VALUES (?, ?, ?, 1, ?, ?, ?, ?) ON CONFLICT (day, provider, model) DO UPDATE SET lookups = lookups + 1,
        input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens,
        cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens, cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens`,
      day, provider, model, ...usageColumns(usage));
    },
  };
}

interface AccountRow { id: string; quota_key: string; email: string | null }
interface GrantRow { id: string; user_id: string; client: string; agent: string | null; created_at: number; last_used_at: number; revoked_at: number | null }
const GRANT_COLUMNS = 'id, user_id, client, agent, created_at, last_used_at, revoked_at';
const BATCH_PAGE = 500;
const grantOf = (row: GrantRow): Grant => ({
  id: row.id as GrantId, user: row.user_id as UserId, client: row.client as ClientId, agent: row.agent === null ? null : JSON.parse(row.agent) as AgentGrant,
  createdAt: row.created_at as Timestamp, lastUsedAt: row.last_used_at as Timestamp, revokedAt: row.revoked_at as Timestamp | null,
});
function accountOf(sql: Sql, user: UserId): Account | null {
  const row = sql.get<AccountRow>('SELECT id, quota_key, email FROM users WHERE id = ?', user);
  return row === undefined ? null : { user: row.id as UserId, quota: row.quota_key as QuotaKey, email: row.email };
}

function accountsOn(sql: Sql): AccountsTx {
  const quotaSalt = (): string => (sql.get<{ value: string }>("SELECT value FROM settings WHERE key = 'quota_salt'") as { value: string }).value;
  const closedAccounts = (quota: QuotaKey): number =>
    sql.get<{ count: number }>('SELECT count FROM closed_accounts WHERE quota_key = ?', quota)?.count ?? 0;
  return {
    quotaSalt,
    closedAccounts,
    findOrCreateUser(identity, quota, email) {
      const found = sql.get<{ user_id: string }>('SELECT user_id FROM identities WHERE provider = ? AND subject = ?', identity.provider, identity.subject);
      if (found !== undefined) return accountOf(sql, found.user_id as UserId) as Account;
      const user = userIdOf(quotaSalt(), identity, closedAccounts(quota));
      sql.run('INSERT INTO users (id, quota_key, email, created_at) VALUES (?, ?, ?, ?)', user, quota, email, Date.now());
      sql.run('INSERT INTO identities (provider, subject, user_id) VALUES (?, ?, ?)', identity.provider, identity.subject, user);
      return { user, quota, email };
    },
    account: (user) => accountOf(sql, user),
    deleteUser(user) {
      const found = accountOf(sql, user);
      if (found === null) return;
      sql.run('DELETE FROM users WHERE id = ?', user);
      sql.run('DELETE FROM reports WHERE sender = ?', `u:${user}`);
      sql.run('INSERT INTO closed_accounts (quota_key, count) VALUES (?, 1) ON CONFLICT (quota_key) DO UPDATE SET count = count + 1', found.quota);
    },
    createGrant(grant, secretHash) {
      sql.run(`INSERT INTO grants (${GRANT_COLUMNS}, secret_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        grant.id, grant.user, grant.client, grant.agent === null ? null : JSON.stringify(grant.agent), grant.createdAt, grant.lastUsedAt, grant.revokedAt, secretHash);
    },
    grant(id) {
      const row = sql.get<GrantRow>(`SELECT ${GRANT_COLUMNS} FROM grants WHERE id = ?`, id);
      return row === undefined ? null : grantOf(row);
    },
    touchGrant: (id, at) => sql.run('UPDATE grants SET last_used_at = ? WHERE id = ?', at, id),
    rotateGrant: (id, secretHash) => sql.run('UPDATE grants SET secret_hash = ? WHERE id = ?', secretHash, id),
    revokeGrant: (id, at) => sql.run('UPDATE grants SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?', at, id),
  };
}

interface ReportRow { id: string; at: number; sender: string; kind: string; message: string; reply_to: string | null; details: string; bytes: number }
const REPORT_COLUMNS = 'id, at, sender, kind, message, reply_to, details, bytes';
function reportsOn(sql: Sql): ReportsTx {
  return {
    has: (id) => sql.get('SELECT 1 FROM reports WHERE id = ?', id) !== undefined,
    add(report, bytes) {
      sql.run(`INSERT INTO reports (${REPORT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        report.id, report.at, report.sender, report.kind, report.message, report.replyTo, JSON.stringify(report.details), bytes);
      report.images.forEach((image, position) => {
        sql.run('INSERT INTO report_images (report_id, position, type, name, data) VALUES (?, ?, ?, ?, ?)', report.id, position, image.type, image.name, image.bytes);
      });
    },
    remove: (id, sender) => sql.get('DELETE FROM reports WHERE id = ? AND sender = ? RETURNING id', id, sender) !== undefined,
    purge: (before) => sql.all('DELETE FROM reports WHERE at < ? RETURNING id', before).length,
    bytes: (since) => sql.get<{ total: number | null }>('SELECT SUM(bytes) AS total FROM reports WHERE at >= ?', since ?? 0)?.total ?? 0,
    trim: (keep) => sql.all(
      `DELETE FROM reports WHERE id IN (SELECT id FROM (SELECT id, SUM(bytes) OVER (ORDER BY at DESC, id DESC) AS running FROM reports) WHERE running > ?)
       RETURNING id`, keep).length,
  };
}
function activityOn(sql: Sql): ActivityTx {
  return {
    add: (period, counts) => sql.run(
      `INSERT INTO activity (period, seen_users, seen_guests, lookup_users, lookup_guests, runs) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (period) DO UPDATE SET seen_users = seen_users + excluded.seen_users, seen_guests = seen_guests + excluded.seen_guests,
         lookup_users = lookup_users + excluded.lookup_users, lookup_guests = lookup_guests + excluded.lookup_guests, runs = runs + excluded.runs`,
      period, counts.seenUsers, counts.seenGuests, counts.lookupUsers, counts.lookupGuests, counts.runs),
    remember({ period, kind, keys }) {
      for (const key of keys) sql.run('INSERT INTO activity_keys (period, kind, key) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', period, kind, key);
    },
    forget: (current) => sql.run(`DELETE FROM activity_keys WHERE period NOT IN (${current.map(() => '?').join(', ')})`, ...current),
  };
}
function activityReadsOn(sql: Sql): ActivityReads {
  interface ActivityDbRow { period: string; seen_users: number; seen_guests: number; lookup_users: number; lookup_guests: number; runs: number }
  return {
    activity(periods) {
      const asked = periods.slice(0, BATCH_PAGE);
      if (asked.length === 0) return [];
      const rows = sql.all<ActivityDbRow>(`SELECT period, seen_users, seen_guests, lookup_users, lookup_guests, runs FROM activity
        WHERE period IN (${asked.map(() => '?').join(', ')})`, ...asked);
      const byPeriod = new Map(rows.map((row) => [row.period, row]));
      return asked.flatMap((period): ActivityRow[] => {
        const row = byPeriod.get(period);
        return row === undefined ? [] : [{ period, seenUsers: row.seen_users, seenGuests: row.seen_guests, lookupUsers: row.lookup_users, lookupGuests: row.lookup_guests, runs: row.runs }];
      });
    },
    ledgerPeople: (firstDay, lastDay) => sql.get<LedgerPeople>(
      `SELECT COUNT(DISTINCT CASE WHEN principal_kind = 'user' THEN principal_id END) AS users,
              COUNT(DISTINCT CASE WHEN principal_kind = 'guest' THEN principal_id END) AS guests
       FROM ledger INDEXED BY ix_ledger_day WHERE day BETWEEN ? AND ?`, firstDay, lastDay) ?? { users: 0, guests: 0 },
    activityKeys: (period, kind, after) => sql.all<{ key: string }>(
      'SELECT key FROM activity_keys WHERE period = ? AND kind = ? AND key > ? ORDER BY key LIMIT ?', period, kind, after ?? '', BATCH_PAGE).map((row) => row.key),
  };
}

interface HeldRow {
  user_id: string; id: string; provider: string; model: string; sealed: Uint8Array; fingerprint: string | null; hint: string; cap_micro_usd: number; paused_by: string | null; trouble: string | null;
  rest_until: number | null; created_at: number;
}
const heldKeyOf = (sql: Sql, user: UserId): HeldKey | null => {
  const row = sql.get<HeldRow>('SELECT * FROM held_keys WHERE user_id = ?', user);
  return row === undefined ? null : {
    id: row.id, user, provider: row.provider, model: row.model, sealed: row.sealed, fingerprint: row.fingerprint ?? '', hint: row.hint, capMicroUsd: row.cap_micro_usd,
    pausedBy: row.paused_by as HeldKey['pausedBy'], trouble: row.trouble as HeldKey['trouble'], restUntil: row.rest_until as Timestamp | null, createdAt: row.created_at as Timestamp,
  };
};
const changesOf = (sql: Sql): number => (sql.get<{ n: number }>('SELECT changes() AS n') as { n: number }).n;
function heldOn(sql: Sql): HeldTx {
  return {
    key: (user) => heldKeyOf(sql, user),
    ownerOf: (fingerprint) => (sql.get<{ user_id: string }>('SELECT user_id FROM held_keys WHERE fingerprint = ?', fingerprint)?.user_id ?? null) as UserId | null,
    count: () => (sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM held_keys') as { n: number }).n,
    put: (key) => sql.run(
      `INSERT OR REPLACE INTO held_keys (user_id, id, provider, model, sealed, hint, cap_micro_usd, paused_by, trouble, rest_until, created_at, fingerprint)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      key.user, key.id, key.provider, key.model, key.sealed, key.hint, key.capMicroUsd, key.pausedBy, key.trouble, key.restUntil, key.createdAt, key.fingerprint),
    change: (id, to) => sql.run('UPDATE held_keys SET paused_by = ?, cap_micro_usd = ?, trouble = ?, rest_until = ? WHERE id = ?',
      to.pausedBy, to.capMicroUsd, to.trouble, to.restUntil, id),
    delete: (user) => sql.run('DELETE FROM held_keys WHERE user_id = ?', user),
    pauseAll() {
      sql.run("UPDATE held_keys SET paused_by = 'operator' WHERE paused_by IS NULL");
      return changesOf(sql);
    },
  };
}
function heldReadsOn(sql: Sql, snapshot: <T>(read: () => T) => T): HeldReads {
  return {
    heldKey: (user) => heldKeyOf(sql, user),
    heldSpend: (owner, now) => snapshot(() => {
      const month = monthOf(now);
      const days = sql.get<{ lookups: number | null }>('SELECT SUM(used) AS lookups FROM funds WHERE owner = ? AND period > ? AND period < ?',
        heldFund(owner), `${month}-`, `${month}-~`);
      return { microUsd: usedOf(sql, heldFund(owner), month), lookups: days?.lookups ?? 0, today: usedOf(sql, heldFund(owner), dayOf(now)) };
    }),
    heldKeyCounts(now) {
      const row = sql.get<{ total: number; paused: number | null; resting: number | null; groups: number }>(
        `SELECT COUNT(*) AS total, SUM(paused_by IS NOT NULL) AS paused, SUM(paused_by IS NULL AND rest_until > ?) AS resting,
           (SELECT COUNT(*) FROM key_groups) AS groups FROM held_keys`, now);
      return { total: row?.total ?? 0, paused: row?.paused ?? 0, resting: row?.resting ?? 0, groups: row?.groups ?? 0 };
    },
    heldKeyOwners: (after, limit) => sql.all<{ user_id: string; email: string | null; hint: string; paused_by: string | null; created_at: number }>(
      `SELECT user_id, email, hint, paused_by, held_keys.created_at FROM held_keys JOIN users ON users.id = held_keys.user_id
       WHERE user_id > ? ORDER BY user_id LIMIT ?`, after ?? '', pageLimit(limit, BATCH_PAGE)).map((row) => ({
      user: row.user_id as UserId, email: row.email, hint: row.hint, pausedBy: row.paused_by as HeldKey['pausedBy'], createdAt: row.created_at as Timestamp,
    })),
  };
}

interface GroupRow {
  id: string; lead_id: string; name: string; lead_name: string; size: number; per_day: number; paused_by: string | null; code: string; code_until: number; created_at: number;
}
interface MemberRow { user_id: string; id: string; group_id: string; name: string; uses: number; joined_at: number; removed_at: number | null }
const groupOf = (row: GroupRow): KeyGroup => ({
  id: row.id as GroupId, lead: row.lead_id as UserId, name: row.name, leadName: row.lead_name, size: row.size, perDay: row.per_day,
  pausedBy: row.paused_by as KeyGroup['pausedBy'], code: row.code, codeUntil: row.code_until as Timestamp, createdAt: row.created_at as Timestamp,
});
const memberOf = (row: MemberRow): Membership => ({
  id: row.id as MemberId, user: row.user_id as UserId, group: row.group_id as GroupId, name: row.name, uses: row.uses === 1,
  joinedAt: row.joined_at as Timestamp, removedAt: row.removed_at as Timestamp | null,
});
function groupLookupsOn(sql: Sql): Pick<GroupsTx, 'group' | 'ledGroup' | 'invitedGroup' | 'membership' | 'memberCount'> {
  const one = (column: 'id' | 'lead_id' | 'code', value: string): KeyGroup | null => {
    const row = sql.get<GroupRow>(`SELECT * FROM key_groups WHERE ${column} = ?`, value);
    return row === undefined ? null : groupOf(row);
  };
  return {
    group: (id) => one('id', id), ledGroup: (lead) => one('lead_id', lead), invitedGroup: (code) => one('code', code),
    membership(user) {
      const row = sql.get<MemberRow>('SELECT * FROM group_members WHERE user_id = ?', user);
      return row === undefined ? null : memberOf(row);
    },
    memberCount: (group) => (sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM group_members WHERE group_id = ? AND removed_at IS NULL', group) as { n: number }).n,
  };
}
function groupsOn(sql: Sql): GroupsTx {
  return {
    ...groupLookupsOn(sql),
    add: (group) => sql.run(`INSERT INTO key_groups (id, lead_id, name, lead_name, size, per_day, paused_by, code, code_until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      group.id, group.lead, group.name, group.leadName, group.size, group.perDay, group.pausedBy, group.code, group.codeUntil, group.createdAt),
    change: (id, to) => sql.run('UPDATE key_groups SET size = ?, per_day = ?, paused_by = ?, code = ?, code_until = ? WHERE id = ?',
      to.size, to.perDay, to.pausedBy, to.code, to.codeUntil, id),
    delete: (id) => sql.run('DELETE FROM key_groups WHERE id = ?', id),
    putMember: (member) => sql.run('INSERT OR REPLACE INTO group_members (user_id, id, group_id, name, uses, joined_at, removed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      member.user, member.id, member.group, member.name, member.uses ? 1 : 0, member.joinedAt, member.removedAt),
    dropMember: (user) => sql.run('DELETE FROM group_members WHERE user_id = ?', user),
    memberById(group, id) {
      const row = sql.get<MemberRow>('SELECT * FROM group_members WHERE id = ? AND group_id = ?', id, group);
      return row === undefined ? null : memberOf(row);
    },
    block: (lead, group) => sql.run('INSERT OR REPLACE INTO group_blocks (quota_key, group_id) VALUES (?, ?)', lead, group),
    isBlocked: (lead) => sql.get('SELECT 1 FROM group_blocks WHERE quota_key = ?', lead) !== undefined,
    unblock(group) {
      const stood = sql.get('SELECT 1 FROM group_blocks WHERE group_id = ?', group) !== undefined;
      sql.run('DELETE FROM group_blocks WHERE group_id = ?', group);
      return stood;
    },
  };
}
const LARGEST_GROUP = Math.max(...GROUP.sizes);
function groupReadsOn(sql: Sql): GroupReads {
  return {
    ...groupLookupsOn(sql),
    groupMembers: (group) => sql.all<MemberRow & { email: string | null; quota_key: string }>(
      `SELECT group_members.*, email, quota_key FROM group_members JOIN users ON users.id = group_members.user_id
       WHERE group_id = ? AND removed_at IS NULL ORDER BY joined_at, group_members.id LIMIT ?`, group, LARGEST_GROUP)
      .map((row) => ({ ...memberOf(row), email: row.email, quota: row.quota_key as QuotaKey })),
    used: (key) => usedOf(sql, key.owner, key.period),
    groups: (after, limit) => sql.all<GroupRow & { email: string | null; members: number }>(
      `SELECT key_groups.*, email, (SELECT COUNT(*) FROM group_members WHERE group_id = key_groups.id AND removed_at IS NULL) AS members
       FROM key_groups JOIN users ON users.id = lead_id WHERE key_groups.id > ? ORDER BY key_groups.id LIMIT ?`, after ?? '', pageLimit(limit, BATCH_PAGE))
      .map((row) => ({ ...groupOf(row), email: row.email, members: row.members })),
    blockedGone: (after, limit) => sql.all<{ group_id: string }>(
      `SELECT group_id FROM group_blocks WHERE group_id > ? AND NOT EXISTS (SELECT 1 FROM key_groups WHERE id = group_id) ORDER BY group_id LIMIT ?`,
      after ?? '', pageLimit(limit, BATCH_PAGE)).map((row) => row.group_id as GroupId),
  };
}

/** The ledger rows of a window: the day range keeps the read on `ix_ledger_day`, the times cut it exactly. */
const IN_WINDOW = 'day BETWEEN ? AND ? AND at >= ? AND at < ?';
const windowParams = (window: AdminWindow): SQLQueryBindings[] => [window.firstDay, window.lastDay, window.from, window.to];
/** The lookups that cost Meng nothing: a key on the device, the person's key held at Meng, or the key of their group's lead. */
const ON_OWN_KEY = "payer IN ('byok', 'held_key', 'group_key')";
const LEDGER_SUMS = `SUM(principal_kind = 'user') AS lookup_users, SUM(principal_kind = 'guest') AS lookup_guests,
  COUNT(DISTINCT CASE WHEN principal_kind = 'user' THEN principal_id END) AS people_users,
  COUNT(DISTINCT CASE WHEN principal_kind = 'guest' THEN principal_id END) AS people_guests,
  SUM(units) AS units, SUM(CASE WHEN ${ON_OWN_KEY} THEN NULL ELSE cost_micro_usd END) AS cost`;
interface LedgerSumRow { lookup_users: number | null; lookup_guests: number | null; people_users: number; people_guests: number; units: number | null; cost: number | null }
const totalsOf = (row: LedgerSumRow | undefined): LedgerTotals => ({
  lookups: { users: row?.lookup_users ?? 0, guests: row?.lookup_guests ?? 0 }, people: { users: row?.people_users ?? 0, guests: row?.people_guests ?? 0 },
  units: row?.units ?? 0, costMicroUsd: row?.cost ?? 0,
});
function adminReadsOn(sql: Sql, snapshot: <T>(read: () => T) => T): AdminReads {
  return {
    ledgerBuckets: (window) => sql.all<LedgerSumRow & { bucket: number }>(
      `SELECT (at - ?) / ? AS bucket, ${LEDGER_SUMS} FROM ledger INDEXED BY ix_ledger_day WHERE ${IN_WINDOW} GROUP BY bucket ORDER BY bucket`,
      window.from, window.bucketMs, ...windowParams(window)).map((row) => ({ bucket: row.bucket, ...totalsOf(row) })),
    ledgerTotals: (window) => totalsOf(sql.get<LedgerSumRow>(`SELECT ${LEDGER_SUMS} FROM ledger INDEXED BY ix_ledger_day WHERE ${IN_WINDOW}`, ...windowParams(window))),
    guestsOwnKey: (firstDay, lastDay) => sql.all<{ day: string; lookups: number }>(
      'SELECT day, SUM(lookups) AS lookups FROM usage_daily WHERE day BETWEEN ? AND ? GROUP BY day ORDER BY day', firstDay, lastDay),
    accounts(joinedSince) {
      const row = sql.get<{ total: number; joined: number | null }>('SELECT COUNT(*) AS total, SUM(created_at >= ?) AS joined FROM users', joinedSince);
      return { total: row?.total ?? 0, joined: row?.joined ?? 0 };
    },
    allTime: ({ monthStart, extensionsSince }) => snapshot(() => {
      const accounts = sql.get<{ total: number; joined: number | null }>('SELECT COUNT(*) AS total, SUM(created_at >= ?) AS joined FROM users', monthStart);
      const extensions = sql.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM grants WHERE client = 'extension' AND revoked_at IS NULL AND last_used_at >= ?", extensionsSince);
      const guests = sql.get<{ guests: number; lookups: number }>(
        "SELECT COUNT(DISTINCT principal_id) AS guests, COUNT(*) AS lookups FROM ledger INDEXED BY ix_ledger_principal WHERE principal_kind = 'guest'");
      return {
        accounts: accounts?.total ?? 0, joinedThisMonth: accounts?.joined ?? 0, extensions: extensions?.count ?? 0,
        guestsLookedUp: guests?.guests ?? 0, guestLookups: guests?.lookups ?? 0,
      };
    }),
    adminUsers: (window, { cursor, limit, liveSince, now }) => snapshot(() => {
      const take = pageLimit(limit, BATCH_PAGE);
      const offset = cursor === null ? 0 : /^[0-9]{1,9}$/.test(cursor) ? Number(cursor) : invalidCursor(cursor);
      interface UserDbRow {
        id: string; quota_key: string; email: string | null; created_at: number; bytes: number; lookups: number; own_key: number; units: number; cost: number;
        last_active: number | null; extension: number; web: number; saved: number; used_today: number | null;
      }
      const rows = sql.all<UserDbRow>(
        `WITH counts AS (
           SELECT principal_id, COUNT(*) AS lookups, SUM(${ON_OWN_KEY}) AS own_key, SUM(units) AS units, SUM(CASE WHEN ${ON_OWN_KEY} THEN NULL ELSE cost_micro_usd END) AS cost
           FROM ledger INDEXED BY ix_ledger_day WHERE ${IN_WINDOW} AND principal_kind = 'user' GROUP BY principal_id
         ), people AS (
           SELECT users.id, users.quota_key, users.email, users.created_at, users.bytes,
             COALESCE(counts.lookups, 0) AS lookups, COALESCE(counts.own_key, 0) AS own_key, COALESCE(counts.units, 0) AS units, COALESCE(counts.cost, 0) AS cost,
             (SELECT MAX(last_used_at) FROM grants WHERE user_id = users.id) AS last_active
           FROM users LEFT JOIN counts ON counts.principal_id = users.quota_key
         )
         SELECT people.*,
           (SELECT COUNT(*) FROM grants WHERE user_id = people.id AND client = 'extension' AND revoked_at IS NULL AND last_used_at >= ?) AS extension,
           (SELECT COUNT(*) FROM grants WHERE user_id = people.id AND client = 'web' AND revoked_at IS NULL AND last_used_at >= ?) AS web,
           (SELECT COUNT(*) FROM lookups WHERE user_id = people.id AND erased_at IS NULL) AS saved,
           (SELECT used FROM funds WHERE owner = 'q_' || people.quota_key AND period = ?) AS used_today
         FROM people ORDER BY lookups DESC, COALESCE(last_active, 0) DESC, created_at DESC, id LIMIT ? OFFSET ?`,
        ...windowParams(window), liveSince, liveSince, dayOf(now), take, offset);
      const series = new Map<string, number[]>(rows.map((row) => [row.quota_key, Array<number>(window.buckets).fill(0)]));
      if (rows.length > 0) {
        const keys = [...series.keys()];
        const counted = sql.all<{ principal_id: string; bucket: number; lookups: number }>(
          `SELECT principal_id, (at - ?) / ? AS bucket, COUNT(*) AS lookups FROM ledger INDEXED BY ix_ledger_day
           WHERE ${IN_WINDOW} AND principal_kind = 'user' AND principal_id IN (${keys.map(() => '?').join(', ')}) GROUP BY principal_id, bucket`,
          window.from, window.bucketMs, ...windowParams(window), ...keys);
        for (const row of counted) {
          const line = series.get(row.principal_id);
          if (line !== undefined && row.bucket >= 0 && row.bucket < line.length) line[row.bucket] = row.lookups;
        }
      }
      const items = rows.map((row) => ({
        user: row.id as UserId, email: row.email, joinedAt: row.created_at as Timestamp, lastActiveAt: row.last_active as Timestamp | null,
        devices: { extension: row.extension, web: row.web }, lookups: row.lookups, ownKey: row.own_key, units: row.units, costMicroUsd: row.cost,
        usedToday: row.used_today ?? 0, saved: row.saved, bytes: row.bytes, series: [...(series.get(row.quota_key) ?? [])],
      }));
      return { items, next: items.length === take ? String(offset + take) : null };
    }),
  };
}
function invalidCursor(cursor: string): never {
  const invalid: MengError = { code: 'invalid_request', message: `invalid page cursor ${cursor}` };
  throw invalid;
}
function reportReadsOn(sql: Sql): ReportReads {
  const images = (id: ReportId) => sql.all<{ type: string; name: string; bytes: number }>(
    'SELECT type, name, length(data) AS bytes FROM report_images WHERE report_id = ? ORDER BY position', id);
  const head = (id: ReportId) => sql.get<ReportRow>(`SELECT ${REPORT_COLUMNS} FROM reports WHERE id = ?`, id);
  return {
    reports(cursor, limit) {
      const take = pageLimit(limit, BATCH_PAGE);
      const [at, id] = reportCursorOf(cursor);
      const rows = sql.all<SummaryRow>(
        `SELECT id, at, sender, kind, substr(message, 1, ?) AS excerpt, reply_to, bytes,
           EXISTS (SELECT 1 FROM json_each(reports.details) WHERE json_extract(json_each.value, '$.key') = ?) AS named,
           (SELECT COUNT(*) FROM report_images WHERE report_id = reports.id) AS images
         FROM reports WHERE (at, id) < (?, ?) ORDER BY at DESC, id DESC LIMIT ?`, ADMIN_EXCERPT, SENDER_DETAIL, at, id, take);
      const items = rows.map((row): ReportSummary => ({
        id: row.id as ReportId, at: row.at as Timestamp, sender: row.sender, kind: row.kind as ReportKind, excerpt: row.excerpt, named: row.named === 1,
        replyTo: row.reply_to, images: row.images, bytes: row.bytes,
      }));
      const last = items.at(-1);
      return { items, next: items.length === take && last !== undefined ? `${last.at}:${last.id}` : null };
    },
    report(id) {
      const row = head(id);
      if (row === undefined) return null;
      const all = sql.all<{ type: string; name: string; data: Uint8Array }>('SELECT type, name, data FROM report_images WHERE report_id = ? ORDER BY position', id);
      return {
        ...reportOf(row),
        images: all.map((image) => ({ type: image.type as ReportImageType, name: image.name, bytes: new Uint8Array(image.data) })),
      };
    },
    reportOutline(id) {
      const row = head(id);
      if (row === undefined) return null;
      return { ...reportOf(row), images: images(id).map((image) => ({ type: image.type as ReportImageType, name: image.name, bytes: image.bytes })) };
    },
    reportImage(id, index) {
      const image = sql.get<{ type: string; name: string; data: Uint8Array }>('SELECT type, name, data FROM report_images WHERE report_id = ? AND position = ?', id, index);
      return image === undefined ? null : { type: image.type as ReportImageType, name: image.name, bytes: new Uint8Array(image.data) };
    },
  };
}
function reportCursorOf(cursor: string | null): [number, string] {
  if (cursor === null) return [Number.MAX_SAFE_INTEGER, ''];
  const match = /^([0-9]+):(.+)$/.exec(cursor);
  if (match === null) {
    const invalid: MengError = { code: 'invalid_request', message: `invalid report cursor ${cursor}` };
    throw invalid;
  }
  return [Number(match[1]), match[2] as string];
}
const reportOf = (row: ReportRow) => ({
  id: row.id as ReportId, at: row.at as Timestamp, sender: row.sender, kind: row.kind as ReportKind, message: row.message, replyTo: row.reply_to,
  details: JSON.parse(row.details) as StoredReport['details'],
});
interface SummaryRow { id: string; at: number; sender: string; kind: string; excerpt: string; reply_to: string | null; bytes: number; named: number; images: number }

const dayOf = (at: Timestamp): string => new Date(at).toISOString().slice(0, 10);
const nextUtcMidnight = (at: Timestamp): Timestamp => ((Math.floor(at / 86_400_000) + 1) * 86_400_000) as Timestamp;

type Family = (typeof FAMILIES)[number];
const FAMILIES = ['lookup', 'word', 'dictionary', 'ignore'] as const satisfies readonly EntityFamily[];
const KEY_COLUMNS = { lookup: ['id'], word: ['lemma'], dictionary: ['word_key'], ignore: ['scope', 'value'] } as const satisfies Record<Family, readonly string[]>;
type ExportCursor = [Family, ...string[]];
function exportCursorOf(cursor: string | null): ExportCursor {
  if (cursor === null) return ['lookup'];
  let parsed: unknown;
  try { parsed = JSON.parse(cursor); } catch { parsed = null; }
  const valid = Array.isArray(parsed) && parsed.every((part) => typeof part === 'string')
    && Object.hasOwn(KEY_COLUMNS, parsed[0]) && parsed.length === 1 + KEY_COLUMNS[parsed[0] as Family].length;
  if (!valid) {
    const invalid: MengError = { code: 'invalid_request', message: `invalid export cursor ${cursor}` };
    throw invalid;
  }
  return parsed as ExportCursor;
}
function exportKeyOf(entity: Entity): ExportCursor {
  const ref = refOf(entity);
  switch (ref.family) {
    case 'lookup': return ['lookup', ref.id];
    case 'word': return ['word', ref.lemma];
    case 'dictionary': return ['dictionary', ref.wordKey];
    case 'ignore': return ['ignore', ref.scope, ref.value];
  }
}
const EMPTY_HEAD: UserRow = { rev: 0, bytes: 0, digest_lookup: 0, digest_word: 0, digest_dictionary: 0, digest_ignore: 0 };

function readsOn(sql: Sql, snapshot: <T>(read: () => T) => T): Reads {
  const rows = (owner: UserId, family: Family, where: string, order: string, limit: number, params: SQLQueryBindings[]): Entity[] => {
    const select = (columns: string, table: string) =>
      `SELECT ${columns} FROM ${table} WHERE user_id = ? AND ${where} ORDER BY ${order} LIMIT ?`;
    switch (family) {
      case 'lookup': return sql.all<LookupRow>(select(LOOKUP_COLUMNS, 'lookups'), owner, ...params, limit).map(lookupEntity);
      case 'word': return sql.all<WordRow>(select('lemma, rev, status', 'words'), owner, ...params, limit).map(wordEntity);
      case 'dictionary': return sql.all<DictionaryRow>(select('word_key, rev, entry', 'dictionary'), owner, ...params, limit).map(dictionaryEntity);
      case 'ignore': return sql.all<IgnoreRow>(select('scope, value, rev, subdomains, ignored', 'ignore_rules'), owner, ...params, limit).map(ignoreEntity);
    }
  };
  return {
    ...reportReadsOn(sql),
    ...activityReadsOn(sql),
    ...adminReadsOn(sql, snapshot),
    ...heldReadsOn(sql, snapshot),
    ...groupReadsOn(sql),
    account: (user) => accountOf(sql, user),
    grant(id) {
      const row = sql.get<GrantRow>(`SELECT ${GRANT_COLUMNS} FROM grants WHERE id = ?`, id);
      return row === undefined ? null : grantOf(row);
    },
    grantBySecret(secretHash) {
      const row = sql.get<GrantRow>(`SELECT ${GRANT_COLUMNS} FROM grants WHERE secret_hash = ?`, secretHash);
      return row === undefined ? null : grantOf(row);
    },
    grants: (user) => sql.all<GrantRow>(`SELECT ${GRANT_COLUMNS} FROM grants WHERE user_id = ? ORDER BY created_at DESC, id LIMIT ?`, user, BATCH_PAGE).map(grantOf),
    changedSince: (owner, after, limit) => snapshot(() => {
      const entities = FAMILIES.flatMap((family) => rows(owner, family, 'rev > ?', 'rev', limit, [after]))
        .sort((a, b) => revOf(a) - revOf(b)).slice(0, limit);
      return { entities, head: headOf(sql.get<UserRow>(USER, owner) ?? EMPTY_HEAD) };
    }),
    library: (owner) => libraryOn(sql, snapshot, owner),
    exportPage: (owner, cursor, limit) => snapshot(() => {
      const [from, ...key] = exportCursorOf(cursor);
      const entities: ImportEntity[] = [];
      let last: Entity | null = null;
      for (const family of FAMILIES.slice(FAMILIES.indexOf(from))) {
        const columns = KEY_COLUMNS[family].join(', ');
        const after = family === from && key.length > 0 ? `(${columns}) > (${KEY_COLUMNS[family].map(() => '?').join(', ')})` : '1';
        const where = family === 'lookup' ? `erased_at IS NULL AND ${after}` : after;
        for (const entity of rows(owner, family, where, columns, limit - entities.length, family === from ? key : [])) {
          entities.push(toImportEntity(entity) as ImportEntity);
          last = entity;
        }
        if (entities.length === limit) break;
      }
      return { entities, next: entities.length === limit && last !== null ? JSON.stringify(exportKeyOf(last)) : null, complete: true };
    }),
    funds(principal, quota, now) {
      if (principal.kind === 'guest') {
        return [{ owner: 'guest', used: usedOf(sql, `g_${principal.guest}`, LIFETIME), limit: quota.guestLifetime, resetsAt: null }];
      }
      return [{ owner: 'personal', used: usedOf(sql, `q_${principal.quota}`, dayOf(now)), limit: quota.personalPerDay, resetsAt: nextUtcMidnight(now) }];
    },
    budget: (quota, now) => ({ period: monthOf(now), used: usedOf(sql, 'project', monthOf(now)), limit: quota.projectPerMonth }),
    usage: (day) => snapshot(() => {
      interface UsageRow { payer: string; model: string; lookups: number; input: number; output: number; cache_read: number; cache_write: number; cost: number | null }
      const sums = 'SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cache_read_tokens) AS cache_read, SUM(cache_write_tokens) AS cache_write';
      const billed = sql.all<UsageRow>(`SELECT payer, model, COUNT(*) AS lookups, ${sums}, SUM(cost_micro_usd) AS cost
        FROM ledger WHERE day = ? GROUP BY payer, model ORDER BY payer, model`, day);
      const guests = sql.all<UsageRow>(`SELECT 'byok' AS payer, model, SUM(lookups) AS lookups, ${sums}, NULL AS cost
        FROM usage_daily WHERE day = ? GROUP BY model ORDER BY model`, day);
      return [...billed, ...guests].map((row) => ({
        payer: row.payer as PayerSource, model: row.model, lookups: row.lookups, costMicroUsd: row.cost,
        usage: { input: row.input, output: row.output, cacheRead: row.cache_read, cacheWrite: row.cache_write },
      }));
    }),
  };
}

interface StatsRow { lemma: string; spots: number; lookups: number; last_lookup_at: number }
const statsOf = (row: StatsRow): WordStats =>
  ({ lemma: row.lemma as LemmaKey, spots: row.spots, lookups: row.lookups, lastLookupAt: row.last_lookup_at as Timestamp });
const wordsBy = (rows: WordRow[]): Map<string, Word> => new Map(rows.map((row) => [row.lemma, wordOf(row)]));

function libraryOn(sql: Sql, snapshot: <T>(read: () => T) => T, owner: UserId): LibraryReads {
  const meaningOf = (lemma: LemmaKey): string | null => sql.get<{ meaning: string | null }>(LIBRARY_SQL.meaning, owner, lemma)?.meaning ?? null;
  const summaryOf = (stats: WordStats, word: Word): WordSummary => ({
    word, spots: stats.spots, lookups: stats.lookups, lastLookupAt: stats.lastLookupAt, meaning: meaningOf(stats.lemma),
  });
  return {
    words: async (query) => snapshot(() => {
      const stats = sql.all<StatsRow>(LIBRARY_SQL.wordStats, owner).map(statsOf);
      const held = query.statuses === undefined ? null : wordsBy(sql.all<WordRow>(LIBRARY_SQL.allWords, owner));
      const folded = foldSearch(query.search);
      const hits = folded === null ? null : new Set(sql.all<{ lemma: string }>(LIBRARY_SQL.searchedLemmas, owner, folded).map((row) => row.lemma));
      const page = wordPage(stats, query, pageLimit(query.limit, BATCH_PAGE), (row) =>
        (held === null || keepsStatus(query.statuses, wordOrDefault(row.lemma, held.get(row.lemma))))
        && (folded === null || includesFolded(folded, row.lemma) || hits?.has(row.lemma) === true));
      const words = held ?? wordsBy(sql.all<WordRow>(LIBRARY_SQL.wordsByKey, owner, JSON.stringify(page.rows.map((row) => row.lemma))));
      return { items: page.rows.map((row) => summaryOf(row, wordOrDefault(row.lemma, words.get(row.lemma)))), next: page.next };
    }),
    word: async (lemma) => snapshot(() => {
      const stats = sql.get<StatsRow>(LIBRARY_SQL.oneWordStats, owner, lemma);
      if (stats === undefined) return null;
      const held = sql.get<WordRow>(LIBRARY_SQL.word, owner, lemma);
      const forms = new Set<WordKey>();
      for (const row of sql.all<{ spot_key: SpotKey }>(LIBRARY_SQL.forms, owner, lemma)) {
        const form = wordKeyOf(row.spot_key);
        if (form !== null) forms.add(form);
        if (forms.size === LIMITS.forms) break;
      }
      const entries = new Map(sql.all<DictionaryRow>(LIBRARY_SQL.dictionaryByKey, owner, JSON.stringify([...forms])).map((row) => [row.word_key, dictionaryOf(row)]));
      return {
        summary: summaryOf(statsOf(stats), wordOrDefault(lemma, held === undefined ? null : wordOf(held))),
        forms: [...forms], dictionary: [...forms].flatMap((form) => entries.get(form) ?? []),
      };
    }),
    lookups: async (query) => snapshot(() => {
      const limit = pageLimit(query.limit, BATCH_PAGE);
      const { sql: text, params } = LIBRARY_SQL.lookups(owner, { ...query, cursor: lookupCursor(query.cursor) }, limit);
      const rows = sql.all<LookupRow>(text, ...params).map((row) => lookupOf(row) as Lookup);
      return takePage(rows, limit, (lookup) => lookup.id);
    }),
    ignoreRules: async (query) => snapshot(() =>
      ignoreRulePage(sql.all<IgnoreRow>(LIBRARY_SQL.ignoreRules, owner).map(ignoreOf), query.cursor, pageLimit(query.limit, BATCH_PAGE))),
  };
}

interface UserRow { rev: number; bytes: number; digest_lookup: number; digest_word: number; digest_dictionary: number; digest_ignore: number }
interface LookupRow {
  id: string; rev: number; erased_at: number | null; mode: string | null; lemma: string | null; hidden: number | null; captured_at: number | null;
  page_key: string | null; place_key: string | null; spot_key: string | null; facts: string | null; raw: string | null;
}
interface WordRow { lemma: string; rev: number; status: string }
interface DictionaryRow { word_key: string; rev: number; entry: string }
interface IgnoreRow { scope: string; value: string; rev: number; subdomains: number; ignored: number }
interface ChangeRow { id: string; kind: string; actor_client: string; at: number; body: string }

const DIGEST_COLUMN = { lookup: 'digest_lookup', word: 'digest_word', dictionary: 'digest_dictionary', ignore: 'digest_ignore' } as const satisfies
  Record<EntityFamily, keyof UserRow>;
const USER = 'SELECT rev, bytes, digest_lookup, digest_word, digest_dictionary, digest_ignore FROM users WHERE id = ?';
const LOOKUP_COLUMNS = 'id, rev, erased_at, mode, lemma, hidden, captured_at, page_key, place_key, spot_key, facts, raw';
/** `kept_at` (`LookupIndex.keptAt`) orders the trim. */
const LIVE = 'FROM lookups INDEXED BY ix_lookups_kept WHERE user_id = ? AND erased_at IS NULL';
export const TRIM_SQL = {
  cut: `SELECT kept_at AS at, id ${LIVE} ORDER BY kept_at DESC, id DESC LIMIT 1 OFFSET ?`,
  beyond: `SELECT id ${LIVE} AND (kept_at, id) <= (?, ?) ORDER BY kept_at, id LIMIT ?`,
} as const;

function headOf(user: UserRow): VaultHead {
  const digests = Object.fromEntries(Object.entries(DIGEST_COLUMN).map(([family, column]) => [family, user[column] as Digest]));
  return { rev: user.rev as Rev, digests };
}
function lookupOf(row: Pick<LookupRow, 'id' | 'rev' | 'erased_at' | 'lemma' | 'hidden' | 'facts'>): Lookup | ErasedLookup {
  if (row.erased_at !== null) return { id: row.id as LookupId, rev: row.rev as Rev, erasedAt: row.erased_at as Timestamp };
  return { ...(JSON.parse(row.facts as string) as LookupFacts), rev: row.rev, hidden: row.hidden === 1, lemma: row.lemma } as Lookup;
}
const rawOf = (row: LookupRow): string | null => row.raw;
const lookupEntity = (row: LookupRow): Entity => {
  const value = lookupOf(row);
  return 'erasedAt' in value ? { type: 'lookup.erased', value } : { type: 'lookup', value };
};
const wordOf = (row: WordRow): Word => ({ lemma: row.lemma as LemmaKey, rev: row.rev as Rev, status: row.status });
const dictionaryOf = (row: DictionaryRow): DictionaryEntry =>
  ({ ...(JSON.parse(row.entry) as Omit<DictionaryEntry, 'wordKey' | 'rev'>), wordKey: row.word_key as WordKey, rev: row.rev as Rev });
const ignoreOf = (row: IgnoreRow): IgnoreRule =>
  ({ scope: row.scope as IgnoreRule['scope'], value: row.value, subdomains: row.subdomains === 1, ignored: row.ignored === 1, rev: row.rev as Rev });
const wordEntity = (row: WordRow): Entity => ({ type: 'word', value: wordOf(row) });
const dictionaryEntity = (row: DictionaryRow): Entity => ({ type: 'dictionary', value: dictionaryOf(row) });
const ignoreEntity = (row: IgnoreRow): Entity => ({ type: 'ignore', value: ignoreOf(row) });
const changeOf = (row: ChangeRow): LoggedChange =>
  ({ id: row.id as ChangeId, at: row.at as Timestamp, ...(JSON.parse(row.body) as ChangeBody), actor: { kind: 'user', client: row.actor_client as ClientId } });
function keysOf(row: Pick<LookupRow, 'page_key' | 'place_key' | 'spot_key'>): LookupKeys {
  const spotKey = row.spot_key as SpotKey;
  const pageKey = row.page_key as PageKey;
  const placeKey = row.place_key as PlaceKey;
  const wordKey = wordKeyOf(spotKey);
  return wordKey === null ? { mode: 'passage', pageKey, placeKey, spotKey } : { mode: 'word', pageKey, placeKey, spotKey, wordKey };
}
const wordKeyOf = (spotKey: SpotKey): WordKey | null => (spotKey.startsWith('\u0002') ? null : spotKey.slice(0, spotKey.indexOf('\u0001')) as WordKey);
function factsOf(lookup: Lookup): LookupFacts {
  const { id, mode, capturedAt, committedAt, text, context, page, anchor, answer, aiError, receipt, reusedFrom } = lookup;
  return { id, mode, capturedAt, committedAt, text, context, page, anchor, answer, aiError, receipt, reusedFrom };
}

function vaultOn(sql: Sql, owner: UserId): VaultTx {
  const user = (): UserRow => {
    const row = sql.get<UserRow>(USER, owner);
    if (row === undefined) throw new Error(`no account ${owner}`);
    return row;
  };
  const lookupRow = (id: string) => sql.get<LookupRow>(`SELECT ${LOOKUP_COLUMNS} FROM lookups WHERE user_id = ? AND id = ?`, owner, id);
  const move = <R>(old: R | undefined, row: R, entityOf: (row: R) => Entity, write: () => void, rawOf: (row: R) => string | null = () => null): void => {
    const before = old === undefined ? null : { entity: entityOf(old), raw: rawOf(old) };
    const after = entityOf(row);
    const head = user();
    const rev = revOf(after);
    if (rev <= head.rev) throw new Error(`rev ${rev} is not above the vault head ${head.rev}: take it from nextRev`);
    write();
    const column = DIGEST_COLUMN[refOf(after).family];
    const digest = moveDigest(head[column] as Digest, before === null ? null : entityStamp(refOf(before.entity), revOf(before.entity)), entityStamp(refOf(after), rev));
    const bytes = head.bytes - (before === null ? 0 : entityBytes(before.entity, before.raw)) + entityBytes(after, rawOf(row));
    sql.run(`UPDATE users SET rev = ?, bytes = ?, ${column} = ? WHERE id = ?`, rev, bytes, digest, owner);
  };
  // Without INDEXED BY, SQLite picks ix_lookups_rev to avoid a sort and scans every lookup of the account.
  const candidates = (index: 'ix_lookups_place' | 'ix_lookups_spot', where: string, ...params: SQLQueryBindings[]) =>
    sql.all<LookupRow>(`SELECT ${LOOKUP_COLUMNS} FROM lookups INDEXED BY ${index} WHERE user_id = ? AND erased_at IS NULL AND ${where} ORDER BY rev DESC LIMIT ?`,
      owner, ...params, BATCH_PAGE / 2);
  return {
    head: () => headOf(user()),
    bytes: () => user().bytes,
    nextRev: (now) => Math.max(user().rev + 1, now) as Rev,
    lookupsBeyond(kept, limit) {
      const cut = sql.get<{ at: number; id: string }>(TRIM_SQL.cut, owner, kept);
      if (cut === undefined) return [];
      return sql.all<{ id: string }>(TRIM_SQL.beyond, owner, cut.at, cut.id, limit).map((row) => row.id as LookupId);
    },
    lookup(id) {
      const row = lookupRow(id);
      return row === undefined ? null : lookupOf(row);
    },
    word(lemma) {
      const row = sql.get<WordRow>('SELECT lemma, rev, status FROM words WHERE user_id = ? AND lemma = ?', owner, lemma);
      return row === undefined ? null : wordOf(row);
    },
    dictionary(word) {
      const row = sql.get<DictionaryRow>('SELECT word_key, rev, entry FROM dictionary WHERE user_id = ? AND word_key = ?', owner, word);
      return row === undefined ? null : dictionaryOf(row);
    },
    ignoreRule(scope, value) {
      const row = sql.get<IgnoreRow>('SELECT scope, value, rev, subdomains, ignored FROM ignore_rules WHERE user_id = ? AND scope = ? AND value = ?',
        owner, scope, value);
      return row === undefined ? null : ignoreOf(row);
    },
    hasChange: (id) => sql.get('SELECT 1 FROM changes WHERE user_id = ? AND id = ?', owner, id) !== undefined,
    related(keys) {
      const rows = [
        ...candidates('ix_lookups_place', 'place_key = ?', keys.placeKey),
        ...(keys.mode === 'word'
          ? candidates('ix_lookups_spot', 'spot_key >= ? AND spot_key < ?', `${keys.wordKey}\u0001`, `${keys.wordKey}\u0002`)
          : candidates('ix_lookups_spot', 'spot_key = ?', keys.spotKey)),
      ];
      const byId = new Map<string, RecallCandidate>();
      for (const row of rows) {
        const facts = JSON.parse(row.facts as string) as LookupFacts;
        byId.set(row.id, { id: row.id as LookupId, keys: keysOf(row), answer: facts.answer, hidden: row.hidden === 1, lemma: row.lemma as LemmaKey | null });
      }
      return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
    },
    putLookup(lookup: Lookup, index: LookupIndex) {
      const old = lookupRow(lookup.id);
      if (old !== undefined) throw new Error(`lookup ${lookup.id} already has a ${old.erased_at === null ? 'live row' : 'tombstone'}: putLookup only inserts`);
      const row: LookupRow = {
        id: lookup.id, rev: lookup.rev, erased_at: null, mode: lookup.mode, lemma: lookup.lemma, hidden: lookup.hidden ? 1 : 0, captured_at: lookup.capturedAt,
        page_key: index.keys.pageKey, place_key: index.keys.placeKey, spot_key: index.keys.spotKey, facts: JSON.stringify(factsOf(lookup)), raw: index.raw,
      };
      move(undefined, row, lookupEntity, () => sql.run(`INSERT INTO lookups (user_id, ${LOOKUP_COLUMNS}, kept_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        owner, row.id, row.rev, row.erased_at, row.mode, row.lemma, row.hidden, row.captured_at, row.page_key, row.place_key, row.spot_key, row.facts, row.raw, index.keptAt), rawOf);
    },
    assignLookup(id, { lemma, hidden }, rev) {
      const old = lookupRow(id);
      if (old === undefined || old.erased_at !== null) throw new Error(`lookup ${id} is ${old === undefined ? 'missing' : 'erased'}: only a live lookup can be assigned`);
      if ((old.mode === 'word') !== (lemma !== null)) throw new Error(`lookup ${id} is in ${old.mode} mode: ${lemma === null ? 'it needs a lemma' : 'it has no lemma'}`);
      const row: LookupRow = { ...old, lemma, hidden: hidden ? 1 : 0, rev };
      move(old, row, lookupEntity, () => sql.run('UPDATE lookups SET lemma = ?, hidden = ?, rev = ? WHERE user_id = ? AND id = ?', row.lemma, row.hidden, row.rev, owner, id), rawOf);
    },
    eraseLookup(tombstone) {
      const old = lookupRow(tombstone.id);
      const row: LookupRow = {
        id: tombstone.id, rev: tombstone.rev, erased_at: tombstone.erasedAt, mode: null, lemma: null, hidden: null, captured_at: null,
        page_key: null, place_key: null, spot_key: null, facts: null, raw: null,
      };
      move(old, row, lookupEntity, () => sql.run(`INSERT INTO lookups (user_id, id, rev, erased_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, id) DO UPDATE SET
        rev = excluded.rev, erased_at = excluded.erased_at, mode = NULL, lemma = NULL, hidden = NULL, captured_at = NULL,
        page_key = NULL, place_key = NULL, spot_key = NULL, facts = NULL, raw = NULL, kept_at = NULL`, owner, row.id, row.rev, row.erased_at), rawOf);
    },
    putWord(word) {
      const old = sql.get<WordRow>('SELECT lemma, rev, status FROM words WHERE user_id = ? AND lemma = ?', owner, word.lemma);
      const row: WordRow = { lemma: word.lemma, rev: word.rev, status: word.status };
      move(old, row, wordEntity, () => sql.run('INSERT INTO words (user_id, lemma, rev, status) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, lemma) DO UPDATE SET rev = excluded.rev, status = excluded.status',
        owner, row.lemma, row.rev, row.status));
    },
    putDictionary(entry) {
      const old = sql.get<DictionaryRow>('SELECT word_key, rev, entry FROM dictionary WHERE user_id = ? AND word_key = ?', owner, entry.wordKey);
      const { wordKey, rev, ...content } = entry;
      const row: DictionaryRow = { word_key: wordKey, rev, entry: JSON.stringify(content) };
      move(old, row, dictionaryEntity, () => sql.run(`INSERT INTO dictionary (user_id, word_key, rev, entry) VALUES (?, ?, ?, ?)
        ON CONFLICT (user_id, word_key) DO UPDATE SET rev = excluded.rev, entry = excluded.entry`, owner, row.word_key, row.rev, row.entry));
    },
    putIgnoreRule(rule) {
      const old = sql.get<IgnoreRow>('SELECT scope, value, rev, subdomains, ignored FROM ignore_rules WHERE user_id = ? AND scope = ? AND value = ?',
        owner, rule.scope, rule.value);
      const row: IgnoreRow = { scope: rule.scope, value: rule.value, rev: rule.rev, subdomains: rule.subdomains ? 1 : 0, ignored: rule.ignored ? 1 : 0 };
      move(old, row, ignoreEntity, () => sql.run(`INSERT INTO ignore_rules (user_id, scope, value, rev, subdomains, ignored) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, scope, value) DO UPDATE SET rev = excluded.rev, subdomains = excluded.subdomains, ignored = excluded.ignored`,
      owner, row.scope, row.value, row.rev, row.subdomains, row.ignored));
    },
    log(change) {
      const { id, at, actor, ...body } = change;
      const row: ChangeRow = { id, kind: body.kind, actor_client: actor.client, at, body: JSON.stringify(body) };
      sql.run('INSERT INTO changes (user_id, id, kind, actor_client, at, body) VALUES (?, ?, ?, ?, ?, ?)', owner, row.id, row.kind, row.actor_client, row.at, row.body);
      sql.run('UPDATE users SET bytes = ? WHERE id = ?', user().bytes + entityBytes(changeOf(row)), owner);
    },
  };
}
