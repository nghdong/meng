import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Edit { file: string; old: string; new: string }
interface Mutation { shards: string[][]; test?: string; edits: Edit[] }

const IDB = 'packages/store-idb/src/index.ts';
const EXT = 'packages/client/src/extension.ts';
const SQL = 'packages/store-sqlite/src/index.ts';
const VAULT = 'packages/core/src/vault.ts';
const RULES = 'packages/domain/src/rules.ts';
const SIGN_OUT_BYOK = 'a BYOK lookup runs while the same account signs out';
const SIGN_OUT_QUOTA = 'a quota lookup runs while the same account signs out';
const ERASED = 'a lookup erased after the backup';

export const MUTATIONS: Record<string, Mutation> = {
  'adopt-ignores-the-session': {
    shards: [[SIGN_OUT_QUOTA], ['a pull of X is still running']],
    edits: [
      { file: IDB, old: `      adopt: (user, entities, from) => write(['session', ...COPY_STORES], async (tx) => {
        if (!holds(await sessionIn(tx), user)) return { value: false, pages: [] };
`, new: `      adopt: (user, entities, from) => write(['session', ...COPY_STORES], async (tx) => {
` },
      { file: IDB, old: `      settle: (user, result) => write(['session', ...COPY_STORES], async (tx) => {
        if ((await sessionIn(tx))?.user !== user) return { value: undefined, pages: [] };
`, new: `      settle: (user, result) => write(['session', ...COPY_STORES], async (tx) => {
` },
      { file: IDB, old: `      settle: (user, seqs, result) => write(['session', ...COPY_STORES], async (tx) => {
        if ((await sessionIn(tx))?.user !== user) return { value: undefined, pages: [] };
`, new: `      settle: (user, seqs, result) => write(['session', ...COPY_STORES], async (tx) => {
` },
      { file: IDB, old: `      confirm: (user, offered, result) => write(['session', ...COPY_STORES], async (tx) => {
        if (!holds(await sessionIn(tx), user)) return { value: undefined, pages: [] };
`, new: `      confirm: (user, offered, result) => write(['session', ...COPY_STORES], async (tx) => {
` },
    ],
  },
  'a-result-recreates-a-missing-draft': {
    shards: [['a guest discards a lookup at any point'], [SIGN_OUT_BYOK]],
    edits: [
      { file: IDB, old: `  const listeners: Array<(notice: ChangeNotice) => void> = [];
  const read = <T>`, new: `  const listeners: Array<(notice: ChangeNotice) => void> = [];
  const openedRows = new Map<LookupId, DraftRow>();
  const read = <T>` },
      { file: IDB, old: `        await ask(drafts.add(row));
        return { value: owner, pages: [keys.pageKey] };`, new: `        await ask(drafts.add(row));
        openedRows.set(capture.id, row);
        return { value: owner, pages: [keys.pageKey] };` },
      { file: IDB, old: `        const row = await get<DraftRow>(drafts, id);
        if (row?.status !== 'open') return { value: undefined, pages: [] };
        await ask(drafts.put({ ...row, draft: { ...row.draft, result }, status: 'ready' }));`, new: `        const row = await get<DraftRow>(drafts, id) ?? openedRows.get(id);
        if (row?.status !== 'open') return { value: undefined, pages: [] };
        await ask(drafts.put({ ...row, draft: { ...row.draft, result }, status: 'ready' }));` },
    ],
  },
  'owner-read-in-its-own-transaction': {
    shards: [[SIGN_OUT_QUOTA], [SIGN_OUT_BYOK]],
    edits: [
      { file: EXT, old: `  const owner = discarded() ? null : await store.drafts.open(capture);`, new: `  const stale = await store.session.current();
  const owner = discarded() ? null : await store.drafts.open(capture, stale !== null && !stale.leaving ? stale.user : 'guest');` },
      { file: EXT, old: `    open(capture: Capture): Promise<Owner>;`, new: `    open(capture: Capture, stale?: Owner): Promise<Owner>;` },
      { file: IDB, old: `      open: (capture) => write(['session', 'drafts'], async (tx) => {
        const owner = ownerOf(await sessionIn(tx));`, new: `      open: (capture, stale) => write(['session', 'drafts'], async (tx) => {
        const owner = stale ?? ownerOf(await sessionIn(tx));` },
    ],
  },
  'guest-drafts-not-attached-at-sign-in': {
    shards: [['sign-out with discard', 'sign-out stops'], ['a guest makes two lookups', 'Y tries']],
    edits: [
      { file: IDB, old: `async function reclaim(tx: IDBTransaction, user: UserId): Promise<void> {
  await each<DraftRow>(tx.objectStore('drafts'), null, 'next', (row, cursor) => {
    if (row.owner === 'guest') cursor.update({ ...row, owner: user });
    return true;
  });`, new: `async function reclaim(tx: IDBTransaction, _user: UserId): Promise<void> {` },
    ],
  },
  'sign-out-pushes-guest-drafts': {
    shards: [[SIGN_OUT_BYOK], [SIGN_OUT_QUOTA]],
    test: 'tests/device/sign-out.test.ts',
    edits: [
      { file: IDB, old: `          if (row.owner === user && row.status === 'ready') taken.push(row);`, new: `          if ((row.owner === user || (final && row.owner === 'guest')) && row.status === 'ready') taken.push(row);` },
    ],
  },
  'sign-out-sets-no-leaving-mark': {
    shards: [['sign-out with discard', 'sign-out stops']],
    edits: [
      { file: IDB, old: `        if (session === null || session.leaving) return { value: null, pages: [] };
        await ask(tx.objectStore('session').put({ ...session, leaving: true } satisfies DeviceSession, SESSION));
`, new: `        if (session === null || session.leaving) return { value: null, pages: [] };
` },
    ],
  },
  'a-draft-is-deleted-before-the-server-answers': {
    shards: [['a signed-in user makes a BYOK lookup'], ['the client gives up', 'the server already holds'], ['a guest makes two lookups', 'a signed-in user discards a draft whose upload']],
    edits: [
      { file: EXT, old: `  let pushed = 0;
  const sent = await sendBatches(account, guest, granted.token, 'POST /v1/drafts',`, new: `  let pushed = 0;
  await store.drafts.settle(user, { verdicts: held.map((row) => ({ id: row.draft.capture.id, status: 'saved' as const })), entities: [] });
  const sent = await sendBatches(account, guest, granted.token, 'POST /v1/drafts',` },
    ],
  },
  'a-change-is-dequeued-before-the-server-answers': {
    shards: [['two opposite', 'a signed-in user changes an ignore rule'], ['a queued change aimed at', ERASED]],
    edits: [
      { file: EXT, old: `    const sent = await sendBatches(account, guest, granted.token, 'POST /v1/changes',`, new: `    await store.changes.settle(user, held.map((row) => row.seq), { results: held.map((row) => ({ id: row.change.id, status: 'applied' as const })), entities: [] });
    const sent = await sendBatches(account, guest, granted.token, 'POST /v1/changes',` },
    ],
  },
  'changes-are-sent-newest-first': {
    shards: [['two opposite']],
    edits: [
      { file: EXT, old: `chunk(held, BATCH.changes)`, new: `chunk([...held].reverse(), BATCH.changes)` },
    ],
  },
  'a-divergence-wipes-the-replica': {
    shards: [[ERASED, 'the server is restored twice']],
    edits: [
      { file: IDB, old: `          nextGeneration(state);
          await ask(meta.put(state, REPLICA_STATE));
          return done('again');`, new: `          for (const name of REPLICA) await ask(tx.objectStore(name).clear());
          Object.assign(state, { cursor: null, highest: 0 as Rev, digests: { ...NO_DIGESTS } });
          await ask(meta.put(state, REPLICA_STATE));
          return done('again');` },
    ],
  },
  'the-device-never-compares-with-the-server': {
    shards: [[ERASED, 'an ignore rule changed after the backup']],
    edits: [
      { file: IDB, old: `        if (offer) return done('offer');
`, new: `        if (offer) return done('offer');
        if (offer === false) return done('equal');
` },
    ],
  },
  'a-restored-server-issues-old-revs-again': {
    shards: [['another device erases a lookup after a restore'], ['another device edits a lookup after a restore']],
    edits: [
      { file: SQL, old: `    nextRev: (now) => Math.max(user().rev + 1, now) as Rev,`, new: `    nextRev: (_now) => (user().rev + 1) as Rev,` },
    ],
  },
  'a-tombstone-on-the-device-is-replaced-by-a-live-row': {
    shards: [[ERASED]],
    edits: [
      { file: IDB, old: `      if (entity.type === 'lookup' && held?.entity.type === 'lookup.erased') {`, new: `      if (entity.type === 'lookup' && held?.entity.type === 'lookup.erased' && entity.type !== 'lookup') {` },
    ],
  },
  'a-returned-row-is-offered-forever': {
    shards: [['a returned row the server never accepts']],
    edits: [
      { file: IDB, old: `  return { ...row, strikes, ...(strikes < STRIKES ? {} : { parked: true, error }) };`, new: `  return { ...row, strikes, ...(strikes < 0 ? { parked: true, error } : {}) };` },
    ],
  },
  'changes-go-out-before-the-pull-settles': {
    shards: [['a queued change aimed at'], ['the same queued change still waits']],
    edits: [
      { file: EXT, old: `    const changes = settled ? await sendChanges(opened, account, guest, verdict, scope) : IDLE;`, new: `    const changes = await sendChanges(opened, account, guest, verdict, scope);` },
      { file: EXT, old: `      for (const change of changes) if (!drafted.has(change.id)) verdicts.set(change.id, null);
      await sync().catch(() => {});`, new: `      for (const change of changes) if (!drafted.has(change.id)) verdicts.set(change.id, null);
      await sendChanges(opened, account, guest, steps.verdict, {}).catch(() => {});` },
    ],
  },
  'the-export-reads-the-replica-then-the-drafts': {
    shards: [['an export that runs page by page']],
    edits: [
      { file: IDB, old: `      const drafts = await rowsAfter<DraftRow, ImportEntity>(tx.objectStore('drafts'), afterKey(after), limit,
        (row) => (sees(session, row.owner) ? draftToImportEntity(row.draft) : null));
      return tag(mergeByKey(saved, drafts, limit, { left: (a) => a, right: (b) => b, both: (a) => a }));
    }`, new: `      return tag(saved.map(({ key, value }) => ({ key, entity: value })));
    }
    case 'draft': {
      const drafts = await rowsAfter<DraftRow, ImportEntity>(tx.objectStore('drafts'), afterKey(after), limit,
        (row) => (sees(session, row.owner) ? draftToImportEntity(row.draft) : null));
      return tag(drafts.map(({ key, value }) => ({ key, entity: value })));
    }` },
      { file: IDB, old: `const EXPORT_ORDER = ['lookup', 'word', 'dictionary', 'ignore'] as const`, new: `const EXPORT_ORDER = ['lookup', 'draft', 'word', 'dictionary', 'ignore'] as const` },
    ],
  },
  'rows-of-an-old-generation-count-in-the-comparison': {
    shards: [[ERASED, 'an ignore rule changed after the backup']],
    edits: [
      { file: IDB, old: `  Object.assign(state, { cursor: null, gen: state.gen + 1, highest: 0 as Rev, digests: { ...NO_DIGESTS }, pulled: false });`, new: `  Object.assign(state, { cursor: null, gen: state.gen + 1, pulled: false });` },
      { file: IDB, old: `    const counted = held !== undefined && held.gen === GEN ? entityStamp(ref, revOf(held.entity)) : null;`, new: `    const counted = held !== undefined ? entityStamp(ref, revOf(held.entity)) : null;` },
    ],
  },
  'an-expired-session-wipes-the-replica': {
    shards: [['a backup taken before this device signed in']],
    edits: [
      { file: IDB, old: `      expire: (user, grant) => write(['session'], async (tx) => {
        const session = await sessionIn(tx);
        if (session?.user !== user || session.grant !== grant || session.expired) return { value: undefined, pages: [] };
        await ask(tx.objectStore('session').put({ ...session, expired: true } satisfies DeviceSession, SESSION));`, new: `      expire: (user, grant) => write(['session', ...REPLICA, 'meta'], async (tx) => {
        const session = await sessionIn(tx);
        if (session?.user !== user || session.grant !== grant || session.expired) return { value: undefined, pages: [] };
        await ask(tx.objectStore('session').put({ ...session, expired: true } satisfies DeviceSession, SESSION));
        for (const name of REPLICA) await ask(tx.objectStore(name).clear());
        await ask(tx.objectStore('meta').delete(REPLICA_STATE));` },
    ],
  },
  'a-finished-stream-overwrites-a-tombstone': {
    shards: [['a lookup made and erased after the backup']],
    edits: [
      { file: VAULT, old: `  if (saved !== null) return { verdict: { id, status: 'saved' }, entities: [lookupEntity(saved)] };`, new: `  if (saved !== null && !('erasedAt' in saved)) return { verdict: { id, status: 'saved' }, entities: [lookupEntity(saved)] };` },
      { file: RULES, old: `      if (existing !== null) return KEPT;
      if (value.mode === 'passage')`, new: `      if (existing !== null && existing.type !== 'lookup.erased') return KEPT;
      if (value.mode === 'passage')` },
      { file: SQL, old: `      if (old !== undefined) throw new Error(`, new: `      if (old !== undefined && old.erased_at === null) throw new Error(` },
      { file: SQL, old: `      move(undefined, row, lookupEntity, () => sql.run(\`INSERT INTO lookups (user_id, \${LOOKUP_COLUMNS})`, new: `      move(old, row, lookupEntity, () => (old !== undefined && sql.run('DELETE FROM lookups WHERE user_id = ? AND id = ?', owner, row.id), sql.run(\`INSERT INTO lookups (user_id, \${LOOKUP_COLUMNS})` },
      { file: SQL, old: `        owner, row.id, row.rev, row.erased_at, row.mode, row.lemma, row.hidden, row.captured_at, row.page_key, row.place_key, row.spot_key, row.facts, row.raw), rawOf);`, new: `        owner, row.id, row.rev, row.erased_at, row.mode, row.lemma, row.hidden, row.captured_at, row.page_key, row.place_key, row.spot_key, row.facts, row.raw)), rawOf);` },
    ],
  },
  'a-device-that-stopped-comparing-misses-a-server-that-went-back': {
    shards: [['a device that stopped comparing']],
    edits: [
      { file: IDB, old: `        if (highestBefore > head.rev) return again();
        if (state.diverged === client || state.highest > head.rev) {`, new: `        if (state.diverged === client) {
          if (!state.pulled) await ask(meta.put({ ...state, pulled: true }, REPLICA_STATE));
          return done('equal');
        }
        if (highestBefore > head.rev) return again();
        if (state.highest > head.rev) {` },
    ],
  },
  'import-overwrites-a-rule-the-account-already-has': {
    shards: [['a guest ignore rule never overrides']],
    edits: [
      { file: RULES, old: `      return existing === null ? put({ type: 'ignore', value: incoming.value }) : KEPT;`, new: `      return existing === null || existing.type === 'ignore' ? put({ type: 'ignore', value: incoming.value }) : KEPT;` },
    ],
  },
};

const SOURCE = fileURLToPath(new URL('../..', import.meta.url));
const SCRATCH = '/tmp/meng-mutations';
const SUMMARY = /^\d+ runs \(.*\), (\d+) violations, /;

interface Ran { code: number | null; out: string; seconds: number; timedOut: boolean }
function sh(command: string, args: string[], cwd: string, deadline: number): Promise<Ran> {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let timedOut = false;
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, deadline * 1000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, seconds: (performance.now() - started) / 1000, timedOut });
    });
  });
}
async function must(command: string, args: string[], cwd: string): Promise<string> {
  const ran = await sh(command, args, cwd, 300);
  if (ran.code !== 0) throw new Error(`${command} ${args.join(' ')} in ${cwd} exited ${ran.code ?? 'on the deadline'}:\n${ran.out}`);
  return ran.out;
}
const scratchIsClean = async (): Promise<boolean> => (await must('git', ['status', '--porcelain', '--untracked-files=no'], SCRATCH)).trim() === '';

async function prepareScratch(): Promise<string> {
  const sha = (await must('git', ['rev-parse', 'HEAD'], SOURCE)).trim();
  if (!existsSync(SCRATCH)) await must('git', ['worktree', 'add', '--detach', SCRATCH, sha], SOURCE);
  await must('git', ['checkout', '--', '.'], SCRATCH);
  await must('git', ['checkout', '--quiet', '--detach', sha], SCRATCH);
  await must('bun', ['install', '--frozen-lockfile', '--prefer-offline'], SCRATCH);
  return sha;
}

function plant(edits: readonly Edit[]): string | null {
  const texts = new Map<string, string>();
  for (const [i, edit] of edits.entries()) {
    const text = texts.get(edit.file) ?? readFileSync(join(SCRATCH, edit.file), 'utf8');
    const count = text.split(edit.old).length - 1;
    if (count !== 1) return `${edit.file} holds the old text of edit ${i + 1} ${count} times`;
    texts.set(edit.file, text.replace(edit.old, () => edit.new));
  }
  for (const [file, text] of texts) writeFileSync(join(SCRATCH, file), text);
  return null;
}

interface Shard { only: string[]; ran: Ran; lines: string[]; violations: number; failing: number; complete: boolean; notes: string[] }
async function runShard(only: string[], deadline: number): Promise<Shard> {
  const ran = await sh(process.execPath, ['tests/device/explore.ts', '--quick', ...only.flatMap((part) => ['--only', part])], SCRATCH, deadline);
  const all = ran.out.split('\n');
  const lines = all.filter((line) => /^(PASS|FAIL) /.test(line) || line.startsWith('        ') || SUMMARY.test(line));
  const scenarios = lines.filter((line) => /^(PASS|FAIL) /.test(line));
  const summary = lines.find((line) => SUMMARY.test(line));
  const notes: string[] = [];
  if (ran.timedOut) notes.push(`the deadline of ${deadline} s ended it`);
  else if (summary === undefined) notes.push(`no summary line, exit ${ran.code ?? '?'}; tail: ${all.filter((line) => line.trim() !== '').slice(-4).join(' | ').slice(0, 400)}`);
  for (const part of only) if (!scenarios.some((line) => line.includes(part))) notes.push(`no finished scenario matches '${part}'`);
  const failing = scenarios.filter((line) => line.startsWith('FAIL ')).length;
  return { only, ran, lines, failing, violations: summary === undefined ? failing : Number(SUMMARY.exec(summary)![1]), complete: notes.length === 0, notes };
}

async function runOne(name: string, mutation: Mutation, deadline: number): Promise<{ caught: boolean; verdict: string }> {
  console.log(`== ${name}`);
  if (!(await scratchIsClean())) throw new Error(`the scratch ${SCRATCH} has changes before ${name}`);
  const missing = plant(mutation.edits);
  if (missing !== null) return { caught: false, verdict: `NOT-APPLIED  ${name}  (${missing})` };
  let shards: Shard[];
  let tested: Ran | null = null;
  try {
    shards = await Promise.all(mutation.shards.map((only) => runShard(only, deadline)));
    if (mutation.test !== undefined && shards.every((shard) => shard.failing === 0)) tested = await sh(process.execPath, ['test', `./${mutation.test}`], SCRATCH, 300);
  } finally {
    await must('git', ['checkout', '--', '.'], SCRATCH);
  }
  if (!(await scratchIsClean())) throw new Error(`the revert of ${name} left changes in ${SCRATCH}`);
  for (const shard of shards) {
    console.log(`   explore.ts --quick ${shard.only.map((part) => `--only '${part}'`).join(' ')}  (exit ${shard.ran.code ?? 'killed'}, ${shard.ran.seconds.toFixed(0)} s)`);
    for (const line of [...shard.lines, ...shard.notes]) console.log(`     ${line}`);
  }
  const failing = shards.reduce((sum, shard) => sum + shard.failing, 0);
  const violations = shards.reduce((sum, shard) => sum + shard.violations, 0);
  const seconds = Math.max(...shards.map((shard) => shard.ran.seconds)).toFixed(0);
  if (failing > 0) return { caught: true, verdict: `CAUGHT  ${name}  (${violations} violations in ${failing} scenarios, ${seconds} s)` };
  if (!shards.every((shard) => shard.complete)) return { caught: false, verdict: `NO-RESULT  ${name}  (${shards.flatMap((shard) => shard.notes).join('; ')})` };
  if (tested === null || mutation.test === undefined) return { caught: false, verdict: `MISSED  ${name}  (0 violations, ${seconds} s)` };
  const clean = await sh(process.execPath, ['test', `./${mutation.test}`], SCRATCH, 300);
  console.log(`   bun test ${mutation.test}: exit ${tested.code ?? 'killed'} with the fault, exit ${clean.code ?? 'killed'} without it`);
  for (const line of tested.out.split('\n').filter((text) => /^\s*(\(fail\)|\d+ (pass|fail)$)/.test(text))) console.log(`     ${line.trim()}`);
  if (tested.code !== 0 && clean.code === 0) return { caught: true, verdict: `CAUGHT  ${name}  by ${mutation.test}, not by the explorer (0 violations in the explorer)` };
  return { caught: false, verdict: `MISSED  ${name}  (0 violations in the explorer; ${mutation.test} exits ${tested.code ?? 'killed'} with the fault and ${clean.code ?? 'killed'} without it)` };
}

export async function runMutations(names: readonly string[] | undefined, deadline: number): Promise<number> {
  const chosen = names ?? Object.keys(MUTATIONS);
  const unknown = chosen.filter((name) => !(name in MUTATIONS));
  if (unknown.length > 0) throw new Error(`no mutation named ${unknown.join(', ')}`);
  const sha = await prepareScratch();
  const dirty = (await must('git', ['status', '--porcelain', '--untracked-files=no'], SOURCE)).trim();
  console.log(`scratch ${SCRATCH} at ${sha}${dirty === '' ? '' : ' (the working tree has uncommitted changes, which the scratch does not hold)'}`);
  const verdicts: string[] = [];
  let missed = 0;
  for (const name of chosen) {
    const { caught, verdict } = await runOne(name, MUTATIONS[name]!, deadline);
    console.log(verdict);
    verdicts.push(verdict);
    if (!caught) missed++;
  }
  console.log(`\n${chosen.length - missed} of ${chosen.length} caught at ${sha}`);
  for (const verdict of verdicts) console.log(verdict);
  return missed === 0 ? 0 : 1;
}
