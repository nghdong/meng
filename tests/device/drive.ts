import 'fake-indexeddb/auto';
import { copyFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { parseArgs } from 'node:util';
import type { ChangeOutcome, ClientLookupEvent, HistoryItem, Meng } from '@meng/client';
import type { DevicePrefs, DeviceSession, StoredDraft } from '@meng/client/extension';
import type { Capture, ChangeBody, ClientId, Entity, EntityRef, ImportEntity, ImportResult, LedgerEntry, Lookup, LookupDraft, PageRef, RemoteConfig, Timestamp } from '@meng/domain';
import { newLookupId, pageKeyOf } from '@meng/domain';
import type { ProviderAdapter } from '@meng/providers';
import { anthropicAt } from '@meng/providers';
import { createVault } from '@meng/core';
import { createApp, listen } from '@meng/server';
/** Equals `BATCH.page` of `@meng/wire`, which tests/ does not import. */
const BATCH = { page: 500 } as const;
import { dumpIdbStore, openIdbStore, seedReplica, skewReplicaDigest } from '@meng/store-idb';
import { fakeAnthropic } from '../fakes/anthropic.ts';
import { fakeAuthDriver } from '../fakes/auth-driver.ts';
import { fakeGoogle } from '../fakes/google.ts';
import { fakeProvider } from '../fakes/provider.ts';
import type { FrontMode, TestServer } from './steps.ts';
import { GUEST_PREFS, QUOTA_PREFS, atExit, device, fakeDictionary, freeRun, inProcessServer, newFactory, pinnedServerConfig, replicaFingerprint } from './steps.ts';

const SYNC_SCENARIOS = ['two-devices', 'sync-overlap', 'sync-html', 'sync-order', 'sync-park', 'sync-resend-drop', 'sync-guest-rule', 'sync-notice-all', 'sync-pull'];
const RESTORE_SCENARIOS = ['hide-after-backup', 'behind', 'moved-past', 'erase-stays', 'hide-lost', 'twice', 'parked', 'wait', 'diverged', 'crash-page', 'perf'];
const SCENARIOS = ['byok-guest', 'quota-guest', 'discard-late', 'discard-replay', 'marks', 'recall', 'usage-lost', 'switch-backend', 'sign-in', 'byok-signed-in', 'quota-signed-in', ...SYNC_SCENARIOS, 'restore', 'sign-out', 'discard', 'expired'];
const SIGN_OUT_LANES = ['open-draft', 'late-lookup', 'late-pull', 'hung-sync', 'secret-race', 'crash-leaving', 'other-secret', 'revoke-offline'] as const;
const DISCARD_LANES = ['upload-landed', 'erase-first', 'discard-stream', 'second-device', 'crash-between', 'page', 'ledger', 'guest', 'offline'] as const;
const EXPIRED_LANES = ['marks', 'byok-draft', 'quota-refused', 'same-account', 'other-account', 'no-secret', 'late-answer', 'old-backup', 'sign-out-pending'] as const;
const REPLIES = ['live', 'in-progress', 'already-processed', 'html-502', 'cut', 'shutting-down', 'proxy-504', 'new-key'];
const REPLAY_POINTS = ['start', 'reads.recall', 'local.dictionary', 'reads.item'];
const WORDS = ['ran', 'walked', 'slept', 'jumped', 'swam', 'sang', 'read', 'wrote', 'drew', 'cooked', 'danced', 'climbed', 'laughed', 'cried'];
const USAGE = `usage: bun tests/device/drive.ts <${SCENARIOS.join('|')}> [options]
  quota-guest               a guest without its own key looks up on the project quota (flow C); the other lookup scenarios take --payer quota
  usage-lost                three BYOK lookups queue three usage reports, POST /v1/usage answers 502 with HTML, then sync again
  switch-backend            one BYOK lookup and one quota lookup, then change backendUrl and call switchBackend
  sign-in                   a few guest lookups, then Meng.account.signIn through the fake Google (flow "Sign-in")
  byok-signed-in            --guest-drafts guest lookups, sign in (its sync pushes the attached drafts), then --lookups signed-in BYOK
                            lookups (flow B), each pushing its own draft at once, then sync until --drafts-replies runs out, and once more
  --drafts-replies <list>   byok-signed-in: the next POST /v1/drafts sends get these in turn: offline (never leaves the device) or a status
                            with an HTML body, for example offline,500,429; after that, the real server
  --reserved                byok-signed-in: before the first lookup, write a 'reserved' ledger row for its id
  --replayed                byok-signed-in: afterwards a second device on the same account, with AI off, looks up the same spot
  --vault-bytes <n>         byok-signed-in: the server's MENG_VAULT_BYTES
  --resend                  byok-signed-in: at the end, call Meng.resend on the first lookup
  quota-signed-in           sign in, then --lookups quota lookups (flow A), printing the draft and the replica row after each,
                            then sync once (step 1, the pull) and print again; at the end print the replica fingerprint, stored and recomputed from the rows
  --sign-out-between        quota-signed-in: call session.beginSignOut on the real store right after drafts.finish, before replica.adopt
  --other-device            quota-signed-in: after sign-in, a second device on the same account looks up the same spot first, so this device's replica is stale
  --expire-access           quota-signed-in: before the lookup, change the server's signing key: the held access token is refused, the sign-in secret still refreshes
  --personal-units <n>      quota-signed-in: the server's MENG_PERSONAL_UNITS_PER_DAY (default 30)
  --no-project-key          quota-signed-in: the server has no ANTHROPIC_API_KEY, so there is no project quota
  --adopt <n>               quota-signed-in: before the lookup, write n lookups without answers into the server vault, then sync so the replica takes them in
  --guest-drafts <n>        sign-in, byok-signed-in: guest lookups before sign-in (default 2; sign-in at most ${WORDS.length - 1}, byok-signed-in at most 200)
  --as <name>               sign-in: the fake Google account that signs in (default alice)
  --running                 sign-in: sign in when the first chunk of one more lookup arrives, then let that lookup finish (per --payer)
  --switch-during           sign-in: while the sign-in window is open, change backendUrl to a second server and call switchBackend
  --then-as <name>          sign-in: afterwards sign in again with a different account
  --old-replica             sign-in: before sign-in, write an old replica row that has no session
  --server up|down|hang     the Meng server: runs in process, port closed, or accepts connections and never answers (default up)
  --payer byok|quota        lookups pay with the device's key or the project quota (default byok; quota-guest is always quota)
  --reply <mode>            what sits in front of the server for POST /v1/lookups: ${REPLIES.join('|')} (default live).
                            new-key: look up once, change the server's signing key, then look up again. proxy-504: the server runs the lookup to the end,
                            but a proxy answers an HTML 504 page before the stream opens
  --lookups <n>             quota-guest: number of lookups, each on a different word (default 1, at most ${WORDS.length})
  --sweep-after <minutes>   after the lookups, open the device again on the same factory with the clock that many minutes later, then sync
  --client-version <v>      extension version sent in meng-client (default 1.0.0; the server requires at least 1.0.0)
  --keep-db <file>          copy the server's sqlite file there at the end, for bin/ledger.sh
  --first-run               the database does not exist when createMeng runs (default: an earlier open created it)
  --crash-after <step>      stop the device right after this step ('drafts.open', 'ai.send', 'fetch', 'local.put', ... or 'explain-done' = 'drafts.finish'), then reopen the store
  --report-usage on|off     DevicePrefs.reportUsage (default on)
  --ai-for-words on|off     DevicePrefs.aiForWords (default on)
  --text <text>             the text to look up (default ran)
  --delay-ms <ms>           gap between the chunks of the fake provider on the device (default 0, discard-late 20)
  --discard-at <point>      discard-late: discard when the first chunk arrives (section, the default), right after calling lookup (start),
                            or right before a step ('reads.recall', 'drafts.open', 'ai.send', 'fetch', 'fetch.read', 'drafts.finish', ...; not 'store.open').
                            discard-replay: discard the second lookup at a point the replay reaches: ${REPLAY_POINTS.join(', ')} (default start)
  two-devices               devices A and B on the same account: A looks up on page P; B reads pageMarks(P), sync({maxAge: 30000}), reads pageMarks(P) again
  sync-overlap              call sync twice at once with one change in the queue; print the server's request log
  sync-html                 drafts, changes and device-only items stay on the device when each sync step gets 200, 403, 502 with an HTML body
  sync-order                hide then unhide a lookup while offline, then sync
  sync-park                 one change the server refuses for good, then a valid change
  sync-resend-drop          resendChange on a change parked after 5 failures, dropChange on another parked change
  sync-guest-rule           a guest ignore rule, then sign in to an account with a rule of the same key, then sync
  sync-notice-all           A changes a word's status, B syncs: B's onChange receives 'all'
  sync-pull                 write --rows lookups into the vault, then a new device signs in and pulls them all; print the most rows one page held
  --rows <n>                sync-pull: lookups in the vault (default 10000); restore crash-page (default 600) and perf (default 10000)
  restore --scenario <name> roll the server back to a backup between steps (flow "After a server restore"), one name per restore scenario:
                            ${RESTORE_SCENARIOS.join(', ')}
  --syncs-between <n>       restore twice: syncs between the two rollbacks (default 2)
  --lost <n>                restore perf: lookups written after the backup, which the rollback loses (default 1000)
  sign-out                  sign in as X (--as), one BYOK lookup pushed to the vault and into the replica, --pending lookups that cannot be pushed, then
                            Meng.account.signOut (flow "Sign-out"); print the session, replica, drafts by owner, change queue and secret after each step
  --pending <n>             sign-out: X's drafts that cannot be pushed (POST /v1/drafts never leaves the device) before sign-out (default 0)
  --leftover keep|discard|none  sign-out: the choice the first signOut call passes (default none: no choice)
  --then keep|discard|none  sign-out, expired: when the first signOut call stops to ask, call it again with this choice (default keep; none: do not call again)
  --then-sign-in <name>     sign-out: after sign-out finishes, Y signs in with that account then syncs (lane 4); lanes 5, 6, 7, 9 use it as Y (default bob).
                            expired --other-account: account Y
  --open-draft              sign-out lane 2: sign out while a lookup is still streaming (draft 'open')
  --late-lookup             sign-out lane 3: on each signOut call, a whole lookup runs between beginSignOut and endSignOut
  --late-pull               sign-out lane 5: X syncs and the GET /v1/sync response is held; X signs out, Y signs in, then that response arrives
  --hung-sync               sign-out lane 6: X syncs and the GET /v1/sync request hangs on the network; X signs out, Y signs in, then that request fails
  --secret-race             sign-out lane 7: Y signs in right after X's step 3 (endSignOut), before X's step 4
  --crash-leaving           sign-out lane 8: after beginSignOut a lookup starts, the device crashes right after its drafts.open, then wakes
  --other-secret            sign-out lane 9: no sign-out; the device wakes with X's session and Y's real secret (taken from another device)
  --revoke-offline          sign-out lane 10: POST /oauth/revoke never leaves the device
  discard                   sign in, one BYOK lookup whose POST /v1/drafts never leaves the device, Meng.discard, then sync: the server keeps a tombstone, no live lookup
  --upload-landed           discard lane 2: POST /v1/drafts reaches the server and is stored, but the device loses the response; then discard and sync (the erase change arrives after the draft)
  --erase-first             discard lane 3: POST /v1/drafts is stuck on the network (the device sees the connection drop); discard and sync deliver the erase change first, then the old request reaches the server
  --discard-stream          discard lane 4: one quota lookup, the server stops after the first chunk; discard and sync deliver the erase change to the server before the stream ends
  --second-device           discard lane 5: device A erases a saved lookup with Meng.change lookup.erase; device B syncs
  --crash-between           discard lane 6: the discard transaction is cut between deleting the draft and queueing the change; then the device crashes right after a whole discard
  --page                    discard lane 7: three lookups on one page (and one on another page), found through HistoryQuery.page, each erased while offline, then sync
  --ledger                  discard lane 8: one saved quota lookup, Meng.change lookup.erase; print the server's ledger row (pair with --keep-db for bin/ledger.sh)
  --guest                   discard lane 9: no sign-in; discard a guest draft
  --offline                 discard lane 10: Meng.change lookup.erase while offline returns queued; once back online, sync
  expired                   sign in, one saved lookup, one unpushed draft, one unsent change; the server revokes the session; the device wakes (new Meng, no access token)
                            and sync meets session_expired; then one BYOK lookup and one quota lookup. Print the dump before and after, per store
  --marks                   expired lane 2: pageMarks before and after expiry
  --byok-draft              expired lane 3: one BYOK lookup after expiry
  --quota-refused           expired lane 4: one quota lookup after expiry; print the server's request log
  --same-account            expired lane 5: sign in again to the same account, then sync
  --other-account           expired lane 6: sign in to another account (--then-sign-in, default bob), then X signs out (keep), then sign in to that account again
  --no-secret               expired lane 7: no revoke; the secret vanishes from chrome.storage.local, then the device wakes
  --late-answer             expired lane 8: the session_expired response to the old secret exchange is held on the network across a new sign-in
  --old-backup              expired lane 9: device B signs in, the server backs up, then device A signs in and looks up; the server rolls back to that backup; A syncs, then signs in again
  --sign-out-pending        expired lane 10: sign out on an expired session with an unpushed draft (--then keep|discard|none for the second call)
  --requests                print each request that leaves the device
  --dump                    print every row of the store at the end`;
const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    server: { type: 'string', default: 'up' }, 'first-run': { type: 'boolean', default: false }, 'crash-after': { type: 'string' },
    'report-usage': { type: 'string', default: 'on' }, 'ai-for-words': { type: 'string', default: 'on' }, text: { type: 'string', default: 'ran' },
    'delay-ms': { type: 'string' }, requests: { type: 'boolean', default: false }, dump: { type: 'boolean', default: false },
    'discard-at': { type: 'string' }, payer: { type: 'string' }, reply: { type: 'string', default: 'live' }, lookups: { type: 'string', default: '1' },
    'sweep-after': { type: 'string' }, 'client-version': { type: 'string', default: '1.0.0' }, 'keep-db': { type: 'string' },
    'guest-drafts': { type: 'string', default: '2' }, as: { type: 'string', default: 'alice' }, running: { type: 'boolean', default: false },
    'switch-during': { type: 'boolean', default: false }, 'then-as': { type: 'string' }, 'old-replica': { type: 'boolean', default: false },
    'drafts-replies': { type: 'string', default: '' }, reserved: { type: 'boolean', default: false }, replayed: { type: 'boolean', default: false },
    'vault-bytes': { type: 'string' }, resend: { type: 'boolean', default: false },
    'sign-out-between': { type: 'boolean', default: false }, 'other-device': { type: 'boolean', default: false }, 'expire-access': { type: 'boolean', default: false },
    'personal-units': { type: 'string' }, 'no-project-key': { type: 'boolean', default: false }, adopt: { type: 'string', default: '0' },
    rows: { type: 'string' }, scenario: { type: 'string' }, 'syncs-between': { type: 'string', default: '2' }, lost: { type: 'string', default: '1000' },
    pending: { type: 'string' }, leftover: { type: 'string' }, then: { type: 'string' }, 'then-sign-in': { type: 'string' },
    'open-draft': { type: 'boolean', default: false }, 'late-lookup': { type: 'boolean', default: false }, 'late-pull': { type: 'boolean', default: false },
    'hung-sync': { type: 'boolean', default: false }, 'secret-race': { type: 'boolean', default: false }, 'crash-leaving': { type: 'boolean', default: false },
    'other-secret': { type: 'boolean', default: false }, 'revoke-offline': { type: 'boolean', default: false },
    'upload-landed': { type: 'boolean', default: false }, 'erase-first': { type: 'boolean', default: false }, 'discard-stream': { type: 'boolean', default: false },
    'second-device': { type: 'boolean', default: false }, 'crash-between': { type: 'boolean', default: false }, page: { type: 'boolean', default: false },
    ledger: { type: 'boolean', default: false }, guest: { type: 'boolean', default: false }, offline: { type: 'boolean', default: false },
    marks: { type: 'boolean', default: false }, 'byok-draft': { type: 'boolean', default: false }, 'quota-refused': { type: 'boolean', default: false },
    'same-account': { type: 'boolean', default: false }, 'other-account': { type: 'boolean', default: false }, 'no-secret': { type: 'boolean', default: false },
    'late-answer': { type: 'boolean', default: false }, 'old-backup': { type: 'boolean', default: false }, 'sign-out-pending': { type: 'boolean', default: false },
  },
});
const scenario = positionals[0] ?? '';
const onOff = (value: string): boolean | null => (value === 'on' ? true : value === 'off' ? false : null);
const lookups = Number(flags.lookups);
const guestDrafts = Number(flags['guest-drafts']);
const sweepAfter = flags['sweep-after'] === undefined ? null : Number(flags['sweep-after']);
const payer = scenario === 'quota-guest' || scenario === 'quota-signed-in' ? 'quota' : flags.payer ?? 'byok';
const refuse = (why: string): never => {
  console.error(`${why}\n\n${USAGE}`);
  process.exit(2);
};
if (!SCENARIOS.includes(scenario)) refuse(`unknown scenario: ${scenario || '(none)'}`);
if (!['up', 'down', 'hang'].includes(flags.server)) refuse(`--server must be up, down or hang, not ${flags.server}`);
if (onOff(flags['report-usage']) === null || onOff(flags['ai-for-words']) === null) refuse('--report-usage and --ai-for-words take on or off');
if (!['byok', 'quota'].includes(payer) || (flags.payer !== undefined && ['usage-lost', 'switch-backend'].includes(scenario))) refuse(`--payer must be byok or quota, and ${scenario} sets its own`);
if (!REPLIES.includes(flags.reply)) refuse(`--reply must be one of ${REPLIES.join(', ')}`);
const signedInScenario = scenario === 'byok-signed-in';
if (!Number.isInteger(lookups) || lookups < (signedInScenario ? 0 : 1) || lookups > WORDS.length) refuse(`--lookups must be a whole number from ${signedInScenario ? 0 : 1} to ${WORDS.length}`);
if (sweepAfter !== null && !(sweepAfter >= 0)) refuse('--sweep-after takes a number of minutes');
const maxGuestDrafts = signedInScenario ? 200 : WORDS.length - 1;
if (!Number.isInteger(guestDrafts) || guestDrafts < 0 || guestDrafts > maxGuestDrafts) refuse(`--guest-drafts must be a whole number from 0 to ${maxGuestDrafts}`);
const draftsReplies = flags['drafts-replies'] === '' ? [] : flags['drafts-replies'].split(',');
if (draftsReplies.some((one) => one !== 'offline' && !/^[1-5][0-9][0-9]$/.test(one))) refuse('--drafts-replies takes offline or an HTTP status, separated by commas');
if (!signedInScenario && (draftsReplies.length > 0 || flags.reserved || flags.replayed || flags.resend || flags['vault-bytes'] !== undefined)) {
  refuse('--drafts-replies, --reserved, --replayed, --vault-bytes and --resend belong to byok-signed-in');
}
if (signedInScenario && flags.server !== 'up') refuse('byok-signed-in needs --server up: it signs in');
const quotaSignedIn = scenario === 'quota-signed-in';
const adoptCount = Number(flags.adopt);
if (quotaSignedIn && flags.server !== 'up') refuse('quota-signed-in needs --server up: it signs in');
if (quotaSignedIn && flags.payer !== undefined) refuse('quota-signed-in always looks up on the quota');
if (!Number.isInteger(adoptCount) || adoptCount < 0 || adoptCount > 10_000) refuse('--adopt must be a whole number from 0 to 10000');
if (flags['personal-units'] !== undefined && !/^[0-9]+$/.test(flags['personal-units'])) refuse('--personal-units takes a whole number');
if (!quotaSignedIn && (flags['sign-out-between'] || flags['other-device'] || flags['expire-access'] || flags['no-project-key'] || flags['personal-units'] !== undefined || adoptCount > 0)) {
  refuse('--sign-out-between, --other-device, --expire-access, --personal-units, --no-project-key and --adopt belong to quota-signed-in');
}
if (scenario !== 'sign-in' && (flags.running || flags['switch-during'] || flags['old-replica'] || flags['then-as'] !== undefined)) refuse('--running, --switch-during, --then-as and --old-replica belong to sign-in');
const restoreName = flags.scenario ?? '';
if (scenario === 'restore' && !RESTORE_SCENARIOS.includes(restoreName)) refuse(`restore needs --scenario, one of ${RESTORE_SCENARIOS.join(', ')}`);
if (scenario === 'restore' && flags.server !== 'up') refuse('restore needs --server up: it signs in and restores the server');
if (scenario === 'restore' && flags['crash-after'] !== undefined) refuse('restore sets its own crash: crash-page crashes after the second GET /v1/sync of the re-pull');
if (scenario !== 'restore' && flags.scenario !== undefined) refuse('--scenario belongs to restore');
const rowsFlag = Number(flags.rows ?? (restoreName === 'crash-page' ? 600 : 10_000));
const syncsBetween = Number(flags['syncs-between']);
const lostRows = Number(flags.lost);
if (![rowsFlag, syncsBetween, lostRows].every((n) => Number.isInteger(n) && n >= 0)) refuse('--rows, --syncs-between and --lost take a whole number');
if (flags['discard-at'] === 'store.open') refuse('--discard-at store.open is refused: the store opens before the lookup is known');
if (scenario === 'discard-replay' && flags['discard-at'] !== undefined && !REPLAY_POINTS.includes(flags['discard-at'])) {
  refuse(`--discard-at ${flags['discard-at']} is a step a replay never reaches: the second lookup settles as a replay after reads.item. Accepted: ${REPLAY_POINTS.join(', ')}`);
}
const signOutLane = SIGN_OUT_LANES.filter((name) => flags[name]);
const discardLane = DISCARD_LANES.filter((name) => flags[name]);
const expiredLane = EXPIRED_LANES.filter((name) => flags[name]);
const pendingDrafts = Number(flags.pending ?? 0);
const choiceOf = (value: string | undefined, fallback: 'keep' | 'discard' | null): 'keep' | 'discard' | null =>
  (value === undefined ? fallback : value === 'none' ? null : value === 'keep' || value === 'discard' ? value : refuse(`--leftover and --then take keep, discard or none, not ${value}`));
const firstChoice = choiceOf(flags.leftover, null);
const thenChoice = choiceOf(flags.then, 'keep');
const otherName = flags['then-sign-in'] ?? 'bob';
if (scenario !== 'sign-out' && (signOutLane.length > 0 || [flags.pending, flags.leftover].some((one) => one !== undefined))) {
  refuse(`--pending, --leftover and --${SIGN_OUT_LANES.join(', --')} belong to sign-out`);
}
if (scenario !== 'sign-out' && scenario !== 'expired' && [flags.then, flags['then-sign-in']].some((one) => one !== undefined)) refuse('--then and --then-sign-in belong to sign-out and expired');
if (scenario !== 'discard' && discardLane.length > 0) refuse(`--${DISCARD_LANES.join(', --')} belong to discard`);
if (scenario !== 'expired' && expiredLane.length > 0) refuse(`--${EXPIRED_LANES.join(', --')} belong to expired`);
if (scenario === 'discard' || scenario === 'expired') {
  if (flags.server !== 'up') refuse(`${scenario} needs --server up: it signs in`);
  if (flags.payer !== undefined || flags['crash-after'] !== undefined) refuse(`${scenario} sets its own payer per lookup and its own crash (--crash-between)`);
  if (discardLane.length + expiredLane.length > 1) refuse(`${scenario} takes at most one lane flag`);
  if (otherName === flags.as) refuse('--then-sign-in must name another account than --as');
}
if (scenario === 'sign-out') {
  if (flags.server !== 'up') refuse('sign-out needs --server up: it signs in');
  if (flags.payer !== undefined || flags['crash-after'] !== undefined) refuse('sign-out sets its own payer (byok) and its own crash (--crash-leaving)');
  if (signOutLane.length > 1) refuse(`sign-out takes at most one of --${SIGN_OUT_LANES.join(', --')}`);
  if (!Number.isInteger(pendingDrafts) || pendingDrafts < 0 || pendingDrafts > WORDS.length - 4) refuse(`--pending must be a whole number from 0 to ${WORDS.length - 4}`);
  if (otherName === flags.as) refuse('--then-sign-in must name another account than --as');
  if (flags['then-sign-in'] !== undefined && flags['crash-leaving']) refuse('--crash-leaving never finishes the sign-out, so no account signs in after it');
}

const discardAt = flags['discard-at'] ?? (scenario === 'discard-replay' ? 'start' : 'section');
const KEY = `sk-ant-lane-${crypto.randomUUID()}`;
const print = (line: string): void => { console.log(line.replaceAll(KEY, '<device key>').replace(/Bearer [\w.~+/=-]+/g, 'Bearer <redacted>')); };

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}
const reachable = (port: number): Promise<boolean> => new Promise((resolve) => {
  const socket = connect(port, '127.0.0.1', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});

let streamHold: { reached: () => void; gate: Promise<void> } | null = null;
function holdStream(): { reached: Promise<void>; release: () => void } {
  let reached = (): void => {};
  let release = (): void => {};
  const arrived = new Promise<void>((resolve) => { reached = resolve; });
  streamHold = { reached, gate: new Promise<void>((resolve) => { release = resolve; }) };
  return { reached: arrived, release };
}
function heldAfterFirstChunk(inner: ProviderAdapter): ProviderAdapter {
  return {
    ...inner,
    async *stream(request, credentials, signal) {
      let chunks = 0;
      for await (const event of inner.stream(request, credentials, signal)) {
        yield event;
        if (++chunks === 1 && streamHold !== null) {
          const held = streamHold;
          streamHold = null;
          print('server: the provider sent its first chunk and now waits (the stream is still open)');
          held.reached();
          await held.gate;
        }
      }
    },
  };
}

async function startServer(mode: string): Promise<{ origin: string; server: TestServer | null }> {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let server: TestServer | null = null;
  if (mode === 'up') {
    const env: Record<string, string> = {
      ...(flags['vault-bytes'] === undefined ? {} : { MENG_VAULT_BYTES: flags['vault-bytes'] }),
      ...(flags['personal-units'] === undefined ? {} : { MENG_PERSONAL_UNITS_PER_DAY: flags['personal-units'] }),
      ...(flags['no-project-key'] ? { ANTHROPIC_API_KEY: '' } : {}),
    };
    const unlimited = guestDrafts > 50 || adoptCount > 0 || SYNC_SCENARIOS.includes(scenario) || ['restore', 'discard', 'expired'].includes(scenario);
    server = inProcessServer({ origin, port, env, ...(unlimited ? { limits: false } : {}) });
    const app = flags['discard-stream'] ? createApp({
      config: pinnedServerConfig(origin, port, server.file, env), store: server.store, clock: { now: () => Date.now() as Timestamp },
      rateLimiter: { check: () => true, allows: () => true }, idp: fakeGoogle(), providers: { anthropic: heldAfterFirstChunk(fakeProvider({ delayMs: 0, log: () => {} })) },
    }) : server.app;
    const { server: http } = await listen(app, port, '127.0.0.1');
    atExit(() => { http.closeAllConnections(); http.close(); });
    if (!(await reachable(port))) throw new Error('the in-process server did not start');
  } else if (mode === 'hang') {
    const held: Socket[] = [];
    const hanging = createServer((socket) => { held.push(socket); });
    await new Promise<void>((resolve) => hanging.listen(port, '127.0.0.1', () => resolve()));
    atExit(() => { for (const socket of held) socket.destroy(); hanging.close(); });
  }
  print(`server ${mode} at ${origin}${mode === 'up' ? ' (in process, data folder removed at exit)' : mode === 'hang' ? ' (accepts connections, never answers)' : ' (nothing listens)'}`);
  return { origin, server };
}

interface Sent { method: string; url: URL; carriesKey: boolean; leaksKey: boolean; outcome: string; body: string; bearer: string | null }
const sent: Sent[] = [];
const bearerOf = (header: string | null): string | null => {
  const payload = header?.match(/^Bearer [^.]+\.([^.]+)\./)?.[1];
  if (payload === undefined) return header === null ? null : 'unreadable';
  try {
    return String((JSON.parse(Buffer.from(payload, 'base64url').toString()) as { sub?: unknown }).sub ?? 'none');
  } catch {
    return 'unreadable';
  }
};
interface Hold { path: string; phase: 'request' | 'response'; fail: boolean; reached: () => void; gate: Promise<void> }
let hold: Hold | null = null;
function holdNext(path: string, phase: Hold['phase'], fail: boolean): { reached: Promise<void>; release: () => void } {
  let reached = (): void => {};
  let release = (): void => {};
  const arrived = new Promise<void>((resolve) => { reached = resolve; });
  hold = { path, phase, fail, reached, gate: new Promise<void>((resolve) => { release = resolve; }) };
  return { reached: arrived, release };
}
const fakes = new Map<string, string>();
const lateRequests: Request[] = [];
async function deliverLate(): Promise<Array<{ status: number; body: string }>> {
  const answers: Array<{ status: number; body: string }> = [];
  for (const request of lateRequests.splice(0)) {
    const response = await realFetch(request);
    answers.push({ status: response.status, body: await response.text() });
    print(`late: ${request.method} ${new URL(request.url).pathname} reaches the server only now -> ${response.status}`);
  }
  return answers;
}
const exchanges: string[] = [];
async function noteExchange(entry: Sent, response: Response): Promise<void> {
  if (entry.method !== 'POST' || entry.url.pathname !== '/oauth/token' || !entry.body.includes('refresh_token')) return;
  const code = response.ok ? 'ok' : await response.clone().json().then((body: { error?: { code?: unknown } }) => String(body.error?.code ?? 'unreadable'), () => 'unreadable');
  exchanges.push(code);
  if (scenario === 'expired' || scenario === 'discard') print(`token exchange with the grant secret -> ${response.status} ${code}`);
}
let refusing: string | null = null;
const pageRows: number[] = [];
const realFetch = globalThis.fetch;
let draftsPushes = 0;
let refreshes = 0;
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const parts = [request.url, await request.clone().text(), ...[...request.headers].map(([name, value]) => `${name}: ${value}`)];
  if (request.method === 'POST' && new URL(request.url).pathname === '/oauth/token' && parts[1]!.includes('refresh_token')) refreshes++;
  const entry: Sent = {
    method: request.method, url: new URL(request.url), carriesKey: request.headers.get('x-api-key') === KEY, leaksKey: parts.some((part) => part.includes(KEY)), outcome: 'pending',
    body: parts[1]!, bearer: bearerOf(request.headers.get('authorization')),
  };
  sent.push(entry);
  if (flags.requests) print(`request ${entry.method} ${entry.url.origin}${entry.url.pathname} x-api-key=${entry.carriesKey ? 'the device key' : request.headers.has('x-api-key') ? 'another key' : 'none'}`);
  const pushing = entry.method === 'POST' && entry.url.pathname === '/v1/drafts';
  try {
    if (hold !== null && entry.url.pathname === hold.path) {
      const held = hold;
      hold = null;
      if (held.phase === 'response') {
        const response = await realFetch(input, init);
        entry.outcome = String(response.status);
        print(`held: ${entry.method} ${entry.url.pathname} answered ${response.status} by the server; the answer waits before it reaches the device`);
        held.reached();
        await held.gate;
        print(`released: the held answer of ${entry.method} ${entry.url.pathname} reaches the device now`);
        await noteExchange(entry, response);
        return response;
      }
      print(`held: ${entry.method} ${entry.url.pathname} hangs on the network before it reaches the server`);
      held.reached();
      await held.gate;
      if (held.fail) {
        print(`released: ${entry.method} ${entry.url.pathname} fails as a lost connection; it never reached the server`);
        throw new TypeError('fault: the connection was lost');
      }
    }
    if (refusing !== null && entry.method === 'POST' && entry.url.pathname === '/v1/vault/import' && entry.body.includes(refusing)) {
      entry.outcome = '500 html (refused)';
      print(`vault import push carrying ${refusing}: 500 with an HTML body (the front refuses it)`);
      return new Response('<html><body>no</body></html>', { status: 500, headers: { 'content-type': 'text/html' } });
    }
    const faked = fakes.get(entry.url.pathname);
    if (faked === 'lost') {
      fakes.delete(entry.url.pathname);
      const response = await realFetch(request);
      const text = await response.text();
      entry.outcome = `${response.status}, answer lost`;
      print(`lost: ${entry.method} ${entry.url.pathname} reached the server (${response.status}, body ${text.slice(0, 240)}${text.length > 240 ? '…' : ''}); the device sees a lost connection`);
      throw new TypeError('fault: the connection was lost after the request left');
    }
    if (faked === 'late') {
      fakes.delete(entry.url.pathname);
      lateRequests.push(request);
      entry.outcome = 'failed: late';
      print(`late: ${entry.method} ${entry.url.pathname} is stuck on the network; the device sees a lost connection now, the server gets the request later`);
      throw new TypeError('fault: the connection was lost');
    }
    if (faked !== undefined) {
      entry.outcome = faked === 'offline' ? 'failed: offline' : `${faked} html`;
      if (faked === 'offline') throw new TypeError('fault: fetch failed');
      return new Response('<html><body>no</body></html>', { status: Number(faked), headers: { 'content-type': 'text/html' } });
    }
    if (pushing) {
      const n = ++draftsPushes;
      const fake = draftsReplies.shift();
      if (fake === 'offline') {
        print(`drafts push ${n}: offline (the request never left)`);
        throw new TypeError('fault: fetch failed');
      }
      if (fake !== undefined) {
        entry.outcome = fake;
        print(`drafts push ${n}: ${fake} with an HTML body`);
        return new Response('<html><body>no</body></html>', { status: Number(fake), headers: { 'content-type': 'text/html' } });
      }
      const response = await realFetch(input, init);
      entry.outcome = String(response.status);
      const text = await response.clone().text();
      print(`drafts push ${n}: ${response.status}, vault lookups after it ${vaultLookups().length}, body ${text.slice(0, 240)}${text.length > 240 ? '…' : ''}`);
      return response;
    }
    const response = await realFetch(input, init);
    entry.outcome = String(response.status);
    await noteExchange(entry, response);
    if (entry.url.pathname === '/v1/sync' && response.status === 200) {
      const body = await response.clone().json() as Record<string, unknown>;
      pageRows.push(Math.max(0, ...Object.values(body).map((value) => (Array.isArray(value) ? value.length : 0))));
      if (scenario === 'restore') print(`pull GET /v1/sync${entry.url.search.length > 90 ? `${entry.url.search.slice(0, 90)}…` : entry.url.search} -> ${pageRows.at(-1)} rows`);
    }
    if (entry.url.pathname === '/v1/changes' && entry.method === 'POST') {
      const asked = (JSON.parse(entry.body) as { changes: Array<Record<string, unknown>> }).changes;
      const text = await response.clone().text();
      print(`changes push: [${asked.map((one) => `${String(one.kind)}${one.hidden === undefined ? '' : ` hidden=${String(one.hidden)}`} ${String(one.id)}`).join(', ')}] -> ${response.status} ${text.slice(0, 400)}`);
    }
    if (entry.url.pathname === '/v1/vault/import' && entry.method === 'POST') print(`vault import push: ${entry.body.slice(0, 300)} -> ${response.status} ${(await response.clone().text()).slice(0, 300)}`);
    if (flags.requests) print(`response ${entry.method} ${entry.url.pathname} ${response.status} ${response.headers.get('content-type') ?? ''}`);
    return response;
  } catch (error) {
    entry.outcome = `failed: ${error instanceof Error ? error.message : String(error)}`;
    throw error;
  }
};

const PAGE: PageRef = { kind: 'web', url: 'https://example.com/story', title: 'Story' };
const T0 = Date.now() as Timestamp;
let made = 0;
function capture(text: string): Capture {
  const sentence = `The dog ${text} home.`;
  return {
    id: newLookupId((T0 + made++) as Timestamp), text, context: { sentence, paragraph: sentence, before: 'The dog ', after: ' home.' }, page: PAGE,
    anchor: { exact: text, prefix: 'The dog ', suffix: ' home.' }, capturedAt: T0,
  };
}
const meaningOf = (item: HistoryItem | null): string => (item?.answer?.kind === 'word' ? item.answer.meaning : item?.answer?.kind === 'passage' ? item.answer.translation : 'none');
const resultOf = (item: HistoryItem): string => (item.answer === null ? 'none' : item.receipt !== null ? 'explained' : 'reused');
const describe = (item: HistoryItem | null): string => item === null ? 'none'
  : `${item.id} at=${item.at}${item.at === 'device' ? ` draft=${item.draft}` : ''} result=${resultOf(item)} answer=${item.answer === null ? 'none' : `"${meaningOf(item)}"`} aiError=${item.aiError ?? 'none'}`;

const { origin: backend, server } = await startServer(flags.server);
const provider = await fakeAnthropic({ delayMs: Number(flags['delay-ms'] ?? (scenario === 'discard-late' ? 20 : flags['open-draft'] ? 300 : 0)) });
atExit(() => { void provider.close(); });
const reply = flags.reply as FrontMode | 'new-key';
if (server !== null && reply !== 'new-key') server.front('/v1/lookups', reply);
let prefs: DevicePrefs = {
  ...(payer === 'quota' ? QUOTA_PREFS : GUEST_PREFS), backendUrl: backend, reportUsage: onOff(flags['report-usage'])!, aiForWords: onOff(flags['ai-for-words'])!,
};
print(`scenario ${scenario} payer=${payer} reply=${flags.reply} first-run=${flags['first-run'] ? 'yes' : 'no'} report-usage=${flags['report-usage']} ai-for-words=${flags['ai-for-words']} crash-after=${flags['crash-after'] ?? 'none'} client-version=${flags['client-version']}`);

const factory = newFactory();
if (!flags['first-run']) (await openIdbStore(factory)).close();
const crashAfter = flags['crash-after'] === 'explain-done' ? 'drafts.finish' : flags['crash-after'] ?? null;
let between = false;
type Run = ReturnType<typeof freeRun>;
type RunOptions = NonNullable<Parameters<typeof freeRun>[0]>;
const restoreState: { corrupting: boolean; armOnAgain: boolean; armed: number | null } = { corrupting: false, armOnAgain: false, armed: null };
interface CompareSeen { device: string; verdict: string; highestBefore: number; headRev: number }
const compares: CompareSeen[] = [];
const refText = (ref: EntityRef): string => {
  switch (ref.family) {
    case 'lookup': return `lookup ${ref.id}`;
    case 'word': return `word ${ref.lemma}`;
    case 'dictionary': return `dictionary ${ref.wordKey}`;
    case 'ignore': return `ignore ${ref.scope} ${ref.value}`;
  }
};
const names = new Map<string, string>();
const adopts: Array<{ user: string; rows: number; value: unknown }> = [];
const who = (user: unknown): string => (typeof user === 'string' ? names.get(user) ?? user : String(user));
const SIGN_OUT_SEEN = new Set(['session.signIn', 'session.beginSignOut', 'session.endSignOut', 'session.recover', 'session.expire', 'replica.adopt']);
function signOutSeen(device: string, op: string, args: readonly unknown[], value: unknown): void {
  if (!SIGN_OUT_SEEN.has(op)) return;
  const shown = (one: unknown): string => JSON.stringify(one, (_, inner: unknown) => (typeof inner === 'string' && names.has(inner) ? who(inner) : inner));
  if (op === 'replica.adopt') {
    const [user, entities, how] = args as [string, Entity[], unknown];
    if (device === 'device A') adopts.push({ user, rows: entities.length, value });
    print(`${device} replica.adopt user=${who(user)} rows=${entities.length} (${how === 'lookup' ? 'a lookup answer' : 'a pulled page'}) -> ${String(value)}`);
  } else print(`${device} ${op}(${args.map(shown).join(', ')}) -> ${shown(value)}`);
}
function watched(inner: Run, device: string, options: RunOptions | null): Run {
  const seen = (op: string, args: readonly unknown[], value: unknown): void => {
    if (scenario === 'sign-out' || scenario === 'expired') signOutSeen(device, op, args, value);
    else if (op === 'replica.compare') {
      const [, highestBefore, head] = args as [unknown, number, { rev: number }];
      compares.push({ device, verdict: String(value), highestBefore, headRev: head.rev });
      print(`${device} replica.compare highestBefore=${highestBefore} head.rev=${head.rev} -> ${String(value)}`);
      if (value === 'again' && restoreState.armOnAgain && options !== null) {
        restoreState.armOnAgain = false;
        restoreState.armed = 0;
      }
    } else if (op === 'replica.unconfirmed') {
      const rows = (value as Array<{ ref: EntityRef }> | null) ?? [];
      print(`${device} replica.unconfirmed -> ${value === null ? 'null' : `${rows.length} rows`}${rows.length === 0 ? '' : ` [${rows.slice(0, 6).map((row) => refText(row.ref)).join(', ')}${rows.length > 6 ? ', …' : ''}]`}`);
    } else if (op === 'replica.confirm') {
      const [, offered, result] = args as [unknown, EntityRef[], ImportResult];
      print(`${device} replica.confirm offered ${offered.length}, the server returned ${result.entities.length}, rejected [${result.rejected.map((one) => `${one.index}:${one.code}`).join(' ')}]`);
    } else if (op === 'replica.strike') {
      const [, ref, code] = args as [unknown, EntityRef, string];
      print(`${device} replica.strike ${refText(ref)} ${code}`);
    }
  };
  return {
    ...inner,
    step<T>(op: string, run: () => Promise<T>, detail?: Parameters<Run['step']>[2]): Promise<T> {
      if (scenario !== 'restore' && scenario !== 'sign-out' && scenario !== 'expired') return inner.step(op, run, detail);
      if (op === 'fetch' && detail?.subject === '/v1/sync' && restoreState.armed !== null && options !== null && ++restoreState.armed === 2) {
        restoreState.armed = null;
        options.crashAfter = 'fetch /v1/sync';
        print(`${device}: the second GET /v1/sync of the re-pull leaves; the device dies right after it returns, before its page is adopted`);
      }
      const observed = (): Promise<T> => run().then((value) => {
        seen(op, detail?.args ?? [], value);
        return value;
      });
      if (op === 'replica.compare' && restoreState.corrupting) {
        return skewReplicaDigest(1, null, factory).then(() => {
          print(`${device}: corrupted the stored lookup digest right before replica.compare (skewReplicaDigest)`);
          return inner.step(op, observed, detail);
        });
      }
      return inner.step(op, observed, detail);
    },
  };
}
const hooks: { before: ((label: string) => Promise<void>) | null; after: ((label: string) => void) | null } = { before: null, after: null };
const runOptions: RunOptions = {
  crashAfter,
  before: async (label) => {
    await hooks.before?.(label);
    if (label === `main:${discardAt}`) await discardTarget(`before ${label}`);
    if (between && label === 'main:replica.adopt') {
      between = false;
      const leaving = await opened()?.session.beginSignOut();
      print(`between drafts.finish and replica.adopt: session.beginSignOut on the real store returned ${leaving === null || leaving === undefined ? 'null' : `user=${leaving.user}`}`);
    }
  },
  after: (label) => {
    hooks.after?.(label);
    if (flags['sign-out-between'] && label === 'main:drafts.finish') between = true;
  },
};
const steps = watched(freeRun(runOptions), 'device A', runOptions);
const dictionary = fakeDictionary();
const auth = fakeAuthDriver({ fetch: (input, init) => globalThis.fetch(input, init), as: flags.as });
const config: { value: RemoteConfig | null } = { value: { server: { version: 'drive-seeded' } } as RemoteConfig };
const deviceOf = (now?: Timestamp): ReturnType<typeof device> => device({
  factory, steps, prefs: () => prefs, key: payer === 'quota' ? null : KEY, adapter: anthropicAt(provider.url), dictionary, auth, config,
  fetch: (input, init) => globalThis.fetch(input, init), version: flags['client-version'], ...(now === undefined ? {} : { now: () => now }),
});
const { meng, createMs, opened } = deviceOf();
print(`createMeng returned in ${createMs.toFixed(3)} ms, after ${steps.labels.length} finished store or network steps`);
const notices: string[] = [];
meng.onChange((notice) => notices.push(notice.pages === 'all' ? 'all' : notice.pages.join(',')));

async function lookUp(c: Capture, at: { start?: () => Promise<void>; section?: () => Promise<void> } = {}, on: Meng = meng): Promise<Extract<ClientLookupEvent, { type: 'settled' }> | null> {
  print(`lookup ${c.id} "${c.text}" on ${PAGE.url}`);
  const reading = (async () => {
    let settled: Extract<ClientLookupEvent, { type: 'settled' }> | null = null;
    let first = true;
    const events = on.lookup(c);
    await at.start?.();
    for await (const event of events) {
      if (event.type === 'dictionary') print(`event dictionary entry=${event.entry === null ? 'none' : `"${event.entry.translation ?? ''}"`}`);
      else if (event.type === 'section') {
        print(`event section ${event.key} +${JSON.stringify(event.append)}`);
        if (first) await at.section?.();
        first = false;
      } else if (event.type === 'fallback') print(`event fallback ${event.from} -> ${event.to} code=${event.code ?? 'none'}`);
      else {
        settled = event;
        print(`settled ${describe(event.item)} recalled=${event.recalled ?? 'none'} error=${event.error?.code ?? 'none'}`);
      }
    }
    return settled;
  })();
  return Promise.race([reading, steps.crashed.then(() => null)]);
}

async function collectSettled(on: Meng, c: Capture): Promise<HistoryItem | null> {
  let item: HistoryItem | null = null;
  for await (const event of on.lookup(c)) if (event.type === 'settled') item = event.item;
  return item;
}

let failed = false;
const expectThat = (ok: boolean, line: string): void => {
  print(`${ok ? 'ok' : 'FAIL'} ${line}`);
  if (!ok) failed = true;
};
const toMeng = (path: string): Sent[] => sent.filter((entry) => entry.url.origin === backend && entry.url.pathname === path);
const usageRows = async (): Promise<number> => ((await dumpIdbStore(factory)).usage ?? []).length;
const ownersOf = async (): Promise<string[]> => ((await dumpIdbStore(factory)).drafts ?? []).map(({ value }) => (value as { owner: string }).owner);
const replicaRows = async (): Promise<number> => ((await dumpIdbStore(factory)).lookups ?? []).length;
const secretsLine = async (): Promise<string> => {
  const { origin, grant, guestToken } = await auth.secrets.read();
  return `origin=${origin || 'none'} grant=${grant === null ? 'none' : `${grant.id} user=${who(grant.user)} secret=${grant.secret === '' ? 'empty' : 'held'}`} guest token=${guestToken === null ? 'none' : 'held'}`;
};
const sessionLine = async (): Promise<string> => {
  const row = ((await dumpIdbStore(factory)).session ?? [])[0]?.value as { user: string; origin: string; grant: string | null; leaving: boolean; expired: boolean } | undefined;
  return row === undefined ? 'none' : `user=${who(row.user)} origin=${row.origin} grant=${row.grant ?? 'none'} leaving=${row.leaving} expired=${row.expired}`;
};
const tokenHeld = async (): Promise<string> => {
  const secrets = await auth.secrets.read();
  return secrets.guestToken === null ? 'none' : `yes (for ${secrets.origin})`;
};
const byokLookupsToday = (): number => server?.store.read.usage(new Date().toISOString().slice(0, 10)).filter((row) => row.payer === 'byok').reduce((sum, row) => sum + row.lookups, 0) ?? 0;
function vaultLookups(): Lookup[] {
  const user = auth.held.grant?.user;
  if (server === null || user === undefined) return [];
  return server.store.read.changedSince(user, 0 as Lookup['rev'], 1000).entities.flatMap((entity) => (entity.type === 'lookup' ? [entity.value] : []));
}
const draftState = async (id: string): Promise<string> => {
  const row = ((await dumpIdbStore(factory)).drafts ?? []).find(({ key }) => key === id)?.value as { status: string; attempts: number; error: string | null } | undefined;
  return row === undefined ? 'none' : `status=${row.status} attempts=${row.attempts} error=${row.error ?? 'none'}`;
};
const draftLine = async (id: string): Promise<string> => {
  const row = ((await dumpIdbStore(factory)).drafts ?? []).find(({ key }) => key === id)?.value as StoredDraft | undefined;
  if (row === undefined) return 'none';
  const { result } = row.draft;
  return `status=${row.status} owner=${row.owner} result=${result.kind} answer=${result.kind === 'none' ? `none aiError=${result.aiError ?? 'none'}` : 'held'}`;
};
const replicaRow = async (id: string): Promise<string> => {
  const row = ((await dumpIdbStore(factory)).lookups ?? []).find(({ key }) => key === id)?.value as { entity: Extract<Entity, { type: 'lookup' | 'lookup.erased' }> } | undefined;
  if (row === undefined) return 'none';
  if (row.entity.type === 'lookup.erased') return `lookup.erased rev=${row.entity.value.rev}`;
  const { value } = row.entity;
  const answer = value.answer === null ? 'none' : value.answer.kind === 'word' ? `"${value.answer.meaning}"` : value.answer.kind;
  return `lookup rev=${value.rev} answer=${answer} aiError=${value.aiError ?? 'none'}`;
};
async function sync(on: Meng, label: string): Promise<Awaited<ReturnType<Meng['sync']>> | null> {
  try {
    const result = await on.sync();
    print(`sync ${label}: pulled=${result.pulled} pushed=${result.pushed} reachable=${result.reachable}`);
    return result;
  } catch (error) {
    print(`sync ${label} threw: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

const first = capture(flags.text);
let target: Capture | null = null;
let discarded = false;
async function discardTarget(when: string): Promise<void> {
  if (discarded || target === null) return;
  discarded = true;
  await meng.discard(target.id);
  print(`discarded ${target.id} ${when}`);
}
const discardHooks = { section: discardAt === 'section' ? () => discardTarget('while its lookup streams') : undefined, start: discardAt === 'start' ? () => discardTarget('right after lookup was called') : undefined };
function secondDevice(): { meng: Meng; factory: IDBFactory; auth: ReturnType<typeof fakeAuthDriver>; clock: { at: number }; notices: string[]; close: () => void } {
  const other = newFactory();
  const otherAuth = fakeAuthDriver({ fetch: (input, init) => globalThis.fetch(input, init), as: auth.as });
  const clock = { at: Date.now() };
  const made = device({
    factory: other, steps: freeRun(), prefs: () => prefs, key: payer === 'quota' ? null : KEY, adapter: anthropicAt(provider.url), dictionary, auth: otherAuth,
    fetch: (input, init) => globalThis.fetch(input, init), version: flags['client-version'], now: () => clock.at as Timestamp,
  });
  const seen: string[] = [];
  made.meng.onChange((notice) => seen.push(notice.pages === 'all' ? 'all' : notice.pages.join(',')));
  return { meng: made.meng, factory: other, auth: otherAuth, clock, notices: seen, close: () => made.opened()?.close() };
}
const canon = (value: unknown): string => JSON.stringify(value, (_, one: unknown) => (one !== null && typeof one === 'object' && !Array.isArray(one) ? Object.fromEntries(Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1))) : one));
const vaultOf = (user: string): Entity[] => server?.store.read.changedSince(user as never, 0 as Lookup['rev'], 1_000_000).entities ?? [];
async function replicaVsVault(label: string, on: IDBFactory, user: string | undefined): Promise<boolean> {
  if (user === undefined) {
    expectThat(false, `${label}: no signed-in user`);
    return false;
  }
  const dump = await dumpIdbStore(on);
  const replica = ['lookups', 'words', 'dictionary', 'ignore'].flatMap((name) => (dump[name] ?? []).map(({ value }) => canon((value as { entity: Entity }).entity))).sort();
  const vault = vaultOf(user).map((entity) => canon(entity)).sort();
  const revs = (rows: string[]): string => {
    const all = rows.map((row) => (JSON.parse(row) as { value: { rev: number } }).value.rev);
    return all.length === 0 ? 'none' : `${Math.min(...all)}..${Math.max(...all)}`;
  };
  const same = replica.length === vault.length && replica.every((row, n) => row === vault[n]);
  const differs = same ? '' : `; first difference: replica ${replica.find((row) => !vault.includes(row))?.slice(0, 200) ?? 'none'} vault ${vault.find((row) => !replica.includes(row))?.slice(0, 200) ?? 'none'}`;
  expectThat(same, `${label}: replica equals vault in rev and content: replica ${replica.length} rows (rev ${revs(replica)}), vault ${vault.length} entities (rev ${revs(vault)})${differs}`);
  return same;
}
const countsOf = async (on: IDBFactory): Promise<string> => {
  const dump = await dumpIdbStore(on);
  const drafts = (dump.drafts ?? []).map(({ value }) => { const row = value as { status: string; attempts: number }; return `${row.status}/${row.attempts}`; });
  const changes = (dump.changes ?? []).map(({ value }) => { const row = value as { attempts: number; parked: boolean; error: string | null }; return `${row.parked ? 'parked' : 'queued'}/${row.attempts}/${row.error ?? 'none'}`; });
  const local = (dump.local ?? []).map(({ value }) => { const row = value as { entity: { type: string }; attempts?: number }; return `${row.entity.type}/${row.attempts ?? 0}`; });
  return `drafts [${drafts.join(' ')}] changes [${changes.join(' ')}] local [${local.join(' ')}]`;
};
const storeRows = async (on: IDBFactory, name: string): Promise<Array<{ key: IDBValidKey; value: unknown }>> => (await dumpIdbStore(on))[name] ?? [];
const signedIn = async (on: Meng, label: string): Promise<boolean> => {
  const status = await on.account.signIn().then((done) => done.status, (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`);
  print(`${label} signIn as ${auth.as}: ${status}`);
  return status === 'signed_in';
};
const syncOpts = async (on: Meng, label: string, options?: { maxAge?: number }): Promise<string> => {
  const result = await on.sync(options).then((done) => `pulled=${done.pulled} pushed=${done.pushed} reachable=${done.reachable}`, (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`);
  print(`sync ${label}: ${result}`);
  return result;
};
const changeOn = async (on: Meng, label: string, bodies: ChangeBody[]): Promise<ChangeOutcome[]> => {
  const { results } = await on.change(bodies);
  print(`change ${label}: ${results.map((one) => `${one.id} ${one.status}${one.status === 'rejected' ? ` ${one.code}` : ''}`).join(', ')}`);
  return results;
};
const marksOf = async (on: Meng, label: string, want: string): Promise<boolean> => {
  const marks = await on.pageMarks(PAGE);
  const has = marks.marks.some((mark) => mark.lookupId === want);
  print(`${label} pageMarks ${marks.pageKey}: ${marks.marks.length} marks [${marks.marks.map((mark) => `${mark.lookupId} pending=${mark.pending}`).join(', ')}] ignoredBy ${marks.ignoredBy.length}; holds ${want}: ${has ? 'yes' : 'no'}`);
  return has;
};
const pulls = (): number => toMeng('/v1/sync').length;
const lookupIn = (user: string, id: string): Lookup | undefined => vaultOf(user).flatMap((entity) => (entity.type === 'lookup' && entity.value.id === id ? [entity.value] : []))[0];
const OFFLINE_PATHS = ['/v1/sync', '/v1/drafts', '/v1/vault/import', '/v1/changes', '/oauth/token'];
const PUSH_PATHS = ['/v1/drafts', '/v1/vault/import', '/v1/changes'];
const HOST_RULE = (value: string, ignored: boolean): ChangeBody => ({ kind: 'ignore.rule', scope: 'host', value, subdomains: false, ignored });

async function syncScenario(): Promise<void> {
  if (server === null) {
    expectThat(false, `${scenario} needs --server up`);
    return;
  }
  const userOf = (): string | undefined => auth.held.grant?.user;
  if (scenario === 'sync-guest-rule') {
    const other = secondDevice();
    if (!(await signedIn(other.meng, 'device B'))) return;
    await changeOn(other.meng, 'device B sets the account rule host example.com ignored=false', [HOST_RULE('example.com', false)]);
    const owner = other.auth.held.grant!.user;
    print(`server: ignore rules of the account ${canon(vaultOf(owner).filter((entity) => entity.type === 'ignore').map((entity) => entity.value))}`);
    await changeOn(meng, 'device A, a guest, sets host example.com ignored=true', [HOST_RULE('example.com', true)]);
    print(`device A before sign-in: ${await countsOf(factory)}`);
    await marksOf(meng, 'device A before sign-in', 'none');
    if (!(await signedIn(meng, 'device A'))) return;
    await syncOpts(meng, 'device A after sign-in');
    const rules = vaultOf(owner).filter((entity) => entity.type === 'ignore').map((entity) => entity.value);
    print(`server: ignore rules of the account ${canon(rules)}`);
    const onDevice = (await storeRows(factory, 'ignore')).map(({ value }) => (value as { entity: Entity }).entity.value);
    print(`device A replica ignore rows ${canon(onDevice)}; ${await countsOf(factory)}`);
    const marks = await meng.pageMarks(PAGE);
    print(`device A pageMarks ignoredBy ${canon(marks.ignoredBy)}`);
    const unignored = (rule: unknown): boolean => (rule as { ignored: boolean }).ignored === false;
    const localLeft = (await storeRows(factory, 'local')).length;
    expectThat(rules.length === 1 && unignored(rules[0]) && onDevice.length === 1 && unignored(onDevice[0]) && marks.ignoredBy.length === 0 && localLeft === 0,
      `the account rule (ignored=false) wins on the server and on the device; local entries left ${localLeft}`);
    await replicaVsVault('device A', factory, owner);
    await syncOpts(other.meng, 'device B');
    await replicaVsVault('device B', other.factory, owner);
    other.close();
    return;
  }
  if (scenario === 'sync-html') {
    await changeOn(meng, 'guest sets host example.com ignored=true (a local entry)', [HOST_RULE('example.com', true)]);
    for (const path of PUSH_PATHS) fakes.set(path, 'offline');
    if (!(await signedIn(meng, 'device A (draft, import and change pushes offline)'))) return;
    await lookUp(first);
    await changeOn(meng, 'queue host other.example ignored=true', [HOST_RULE('other.example', true)]);
    const user = userOf()!;
    const vaultBefore = canon(vaultOf(user));
    const heldRows = async (): Promise<string> => `${(await storeRows(factory, 'drafts')).filter(({ value }) => (value as { status: string }).status !== 'sent').length} ${(await storeRows(factory, 'changes')).length} ${(await storeRows(factory, 'local')).length}`;
    const heldBefore = await heldRows();
    print(`held on the device: ${await countsOf(factory)}; vault entities ${vaultOf(user).length}`);
    for (const status of ['200', '403', '502']) {
      for (const target of ['/v1/sync', ...PUSH_PATHS]) {
        fakes.clear();
        for (const path of PUSH_PATHS) fakes.set(path, 'offline');
        fakes.set(target, status);
        const from = sent.length;
        await syncOpts(meng, `${target} answers ${status} HTML, the other pushes offline`);
        const went = sent.slice(from).filter((entry) => entry.url.origin === backend).map((entry) => `${entry.method} ${entry.url.pathname}=${entry.outcome}`);
        const kept = (await heldRows()) === heldBefore;
        expectThat(kept && canon(vaultOf(user)) === vaultBefore, `${target} ${status}: still held ${await countsOf(factory)}; vault unchanged; requests ${went.join(' ')}`);
      }
    }
    fakes.clear();
    await syncOpts(meng, 'everything live again');
    print(`after the live sync: ${await countsOf(factory)}; vault entities ${vaultOf(user).length} [${vaultOf(user).map((entity) => entity.type).join(' ')}]`);
    await replicaVsVault('device A', factory, user);
    return;
  }
  if (scenario === 'sync-pull') {
    const rows = rowsFlag;
    if (!(await signedIn(meng, 'device A'))) return;
    const user = userOf()!;
    const vault = createVault(server.store, { owner: user as never, actor: { kind: 'user', client: 'drive-seed' as ClientId } }, { now: () => Date.now() as Timestamp },
      { quota: null, vaultBytes: 268_435_456, price: () => null, knownModels: new Set() });
    const seeds: LookupDraft[] = Array.from({ length: rows }, (_, n) => ({ capture: capture(`seed${n}`), result: { kind: 'none', aiError: null } }));
    for (let at = 0; at < seeds.length; at += 50) vault.commitDrafts(seeds.slice(at, at + 50));
    print(`wrote ${rows} lookups into the vault of ${user}; vault entities now ${vaultOf(user).length}`);
    const other = secondDevice();
    const pagesBefore = pageRows.length;
    const started = performance.now();
    if (!(await signedIn(other.meng, 'new device B (its sign-in pulls)'))) return;
    await syncOpts(other.meng, 'new device B once more');
    const pages = pageRows.slice(pagesBefore);
    print(`pull on the new device: ${(performance.now() - started).toFixed(0)} ms, ${pages.length} pages of GET /v1/sync, rows per page [${pages.join(' ')}]`);
    expectThat(pages.every((n) => n <= BATCH.page), `no page held more than BATCH.page=${BATCH.page} rows (largest ${Math.max(0, ...pages)})`);
    await replicaVsVault('new device B', other.factory, user);
    other.close();
    return;
  }
  if (!(await signedIn(meng, 'device A'))) return;
  const user = userOf()!;
  if (scenario === 'two-devices') {
    const other = secondDevice();
    if (!(await signedIn(other.meng, 'device B'))) return;
    await lookUp(first);
    print(`vault holds ${first.id}: ${lookupIn(user, first.id) === undefined ? 'no' : 'yes'}`);
    const without = await marksOf(other.meng, 'device B before its pull', first.id);
    const skipped = pulls();
    await syncOpts(other.meng, 'device B {maxAge: 30000}, right after its sign-in pull', { maxAge: 30_000 });
    print(`  GET /v1/sync during it: ${pulls() - skipped}`);
    other.clock.at += 31_000;
    print('device B clock moves 31 s on, as when the user opens page P later');
    const noticesBefore = other.notices.length;
    const pullsBefore = pulls();
    await syncOpts(other.meng, 'device B {maxAge: 30000}', { maxAge: 30_000 });
    const pulled = pulls() - pullsBefore;
    const pullsAgain = pulls();
    await syncOpts(other.meng, 'device B {maxAge: 30000} again at once', { maxAge: 30_000 });
    const withIt = await marksOf(other.meng, 'device B after its pull', first.id);
    const fired = other.notices.slice(noticesBefore);
    print(`device B GET /v1/sync during the stale maxAge sync: ${pulled}; during the second one: ${pulls() - pullsAgain}; onChange since: ${fired.join(' | ') || 'none'}`);
    expectThat(!without && pulled === 1 && withIt && fired.includes(pageKeyOf(PAGE)),
      `device B returns marks without the lookup, pulls once, returns marks with it, and onChange fires with ${pageKeyOf(PAGE)} (marks_changed)`);
    await replicaVsVault('device A', factory, user);
    await replicaVsVault('device B', other.factory, user);
    other.close();
    return;
  }
  if (scenario === 'sync-notice-all') {
    const other = secondDevice();
    if (!(await signedIn(other.meng, 'device B'))) return;
    await lookUp(first);
    await syncOpts(other.meng, 'device B pulls the lookup');
    const lemma = (lookupIn(user, first.id) as { lemma?: string | null } | undefined)?.lemma ?? null;
    print(`lemma of ${first.id} in the vault: ${lemma ?? 'none'}`);
    if (lemma === null) {
      expectThat(false, 'the lookup has no lemma');
      return;
    }
    await changeOn(meng, `device A word.status ${lemma} known`, [{ kind: 'word.status', lemma: lemma as never, status: 'known' }]);
    print(`server word rows ${canon(vaultOf(user).filter((entity) => entity.type === 'word').map((entity) => entity.value))}`);
    const before = other.notices.length;
    await syncOpts(other.meng, 'device B');
    const fired = other.notices.slice(before);
    print(`device B onChange during the sync: ${fired.join(' | ') || 'none'}`);
    expectThat(fired.includes('all'), "device B's onChange fires with all");
    await replicaVsVault('device A', factory, user);
    await replicaVsVault('device B', other.factory, user);
    other.close();
    return;
  }
  await lookUp(first);
  await syncOpts(meng, 'device A, the lookup reaches the replica');
  if (scenario === 'sync-overlap') {
    fakes.set('/v1/changes', 'offline');
    await changeOn(meng, 'queue hidden=true while /v1/changes is offline', [{ kind: 'lookup.hidden', lookupId: first.id, hidden: true }]);
    fakes.clear();
    print(`before the overlap: ${await countsOf(factory)}`);
    const from = server.requests.length;
    const pagesFrom = pageRows.length;
    const [one, two] = await Promise.all([meng.sync(), meng.sync()]);
    print(`overlap: first sync pulled=${one.pulled} pushed=${one.pushed} reachable=${one.reachable}; second sync pulled=${two.pulled} pushed=${two.pushed} reachable=${two.reachable}`);
    const log = server.requests.slice(from);
    print(`server request log during the overlap (${log.length}): ${log.join(', ')}`);
    print(`GET /v1/sync during the overlap: ${log.filter((line) => line === 'GET /v1/sync').length} (rows per page [${pageRows.slice(pagesFrom).join(' ')}]); POST /v1/changes: ${log.filter((line) => line === 'POST /v1/changes').length}`);
    print(`after the overlap: ${await countsOf(factory)}; vault ${first.id} hidden=${String(lookupIn(user, first.id)?.hidden)} rev=${String(lookupIn(user, first.id)?.rev)}`);
    const single = server.requests.length;
    await syncOpts(meng, 'one more, alone');
    print(`server request log of that single sync: ${server.requests.slice(single).join(', ')}`);
    await replicaVsVault('device A', factory, user);
    return;
  }
  if (scenario === 'sync-order') {
    for (const path of OFFLINE_PATHS) fakes.set(path, 'offline');
    print('device A goes offline');
    await changeOn(meng, 'hide', [{ kind: 'lookup.hidden', lookupId: first.id, hidden: true }]);
    await changeOn(meng, 'unhide', [{ kind: 'lookup.hidden', lookupId: first.id, hidden: false }]);
    print(`offline: ${await countsOf(factory)}; pending ${canon(await meng.pending())}`);
    fakes.clear();
    const revBefore = lookupIn(user, first.id)?.rev;
    await syncOpts(meng, 'online again');
    const after = lookupIn(user, first.id);
    print(`vault ${first.id}: hidden=${String(after?.hidden)} rev ${String(revBefore)} -> ${String(after?.rev)}; ${await countsOf(factory)}`);
    expectThat(after?.hidden === false && Number(after.rev) > Number(revBefore), 'the server applied hide then unhide: the lookup ends visible with a later rev');
    await replicaVsVault('device A', factory, user);
    return;
  }
  const bogus = newLookupId((T0 - 86_400_000) as Timestamp);
  if (scenario === 'sync-park') {
    for (const path of OFFLINE_PATHS) fakes.set(path, 'offline');
    const bad = await changeOn(meng, `offline: hide ${bogus}, a lookup no vault holds`, [{ kind: 'lookup.hidden', lookupId: bogus, hidden: true }]);
    await changeOn(meng, `offline: hide ${first.id}`, [{ kind: 'lookup.hidden', lookupId: first.id, hidden: true }]);
    fakes.clear();
    await syncOpts(meng, 'online again');
    const parked = await meng.parked();
    print(`parked: ${parked.map((one) => `${one.change.id} ${one.change.kind} error=${one.error ?? 'none'}`).join(', ') || 'none'}; vault ${first.id} hidden=${String(lookupIn(user, first.id)?.hidden)}; ${await countsOf(factory)}`);
    expectThat(parked.length === 1 && parked[0]!.change.id === bad[0]!.id && lookupIn(user, first.id)?.hidden === true,
      'the rejected change is in parked and the valid one after it applied');
    await replicaVsVault('device A', factory, user);
    return;
  }
  if (scenario === 'sync-resend-drop') {
    const rejected = await changeOn(meng, `hide ${bogus}, a lookup no vault holds`, [{ kind: 'lookup.hidden', lookupId: bogus, hidden: true }]);
    fakes.set('/v1/changes', '500');
    const struck = await changeOn(meng, `hide ${first.id} while POST /v1/changes answers 500 HTML`, [{ kind: 'lookup.hidden', lookupId: first.id, hidden: true }]);
    for (let n = 2; n <= 5; n++) await syncOpts(meng, `strike ${n}`);
    fakes.clear();
    const parked = await meng.parked();
    print(`parked: ${parked.map((one) => `${one.change.id} ${one.change.kind} error=${one.error ?? 'none'}`).join(', ') || 'none'}; ${await countsOf(factory)}`);
    const from = sent.length;
    await meng.resendChange(struck[0]!.id);
    const resent = sent.slice(from).filter((entry) => entry.url.pathname === '/v1/changes' && entry.body.includes(struck[0]!.id));
    print(`resendChange ${struck[0]!.id}: POST /v1/changes carrying it ${resent.length} [${resent.map((entry) => entry.outcome).join(' ')}]; vault ${first.id} hidden=${String(lookupIn(user, first.id)?.hidden)}`);
    await meng.dropChange(rejected[0]!.id);
    const after = await meng.parked();
    print(`dropChange ${rejected[0]!.id}: parked now ${after.map((one) => one.change.id).join(', ') || 'none'}; ${await countsOf(factory)}; pending changes ${canon((await meng.pending()).changes)}`);
    const sentAfter = sent.length;
    await syncOpts(meng, 'one more');
    const carried = sent.slice(sentAfter).filter((entry) => entry.body.includes(rejected[0]!.id)).length;
    expectThat(parked.length === 2 && resent.length >= 1 && lookupIn(user, first.id)?.hidden === true && after.length === 0 && carried === 0,
      `the resent change is sent at the next sync and applies; the dropped one is gone (sent again after the drop: ${carried})`);
    await replicaVsVault('device A', factory, user);
  }
}

type LookupEntity = Extract<Entity, { type: 'lookup' | 'lookup.erased' }>;
interface ReplicaRowSeen { entity: Entity; gen: number; strikes?: number; parked?: boolean; requeued?: boolean; error?: string | null }
interface ReplicaMeta { cursor: unknown; gen?: number; highest: number; digests: Record<string, number>; last?: string | null; diverged?: string | null }
const entityKey = (entity: Entity): string => {
  switch (entity.type) {
    case 'lookup':
    case 'lookup.erased': return `lookup ${entity.value.id}`;
    case 'word': return `word ${entity.value.lemma}`;
    case 'dictionary': return `dictionary ${entity.value.wordKey}`;
    case 'ignore': return `ignore ${entity.value.scope} ${entity.value.value}`;
  }
};
const kindOf = (entity: Entity): string => {
  switch (entity.type) {
    case 'lookup': return `live hidden=${entity.value.hidden}`;
    case 'lookup.erased': return 'erased';
    case 'word': return `word ${entity.value.status}`;
    case 'dictionary': return 'dictionary';
    case 'ignore': return `ignored=${entity.value.ignored}`;
  }
};
const revOfEntity = (entity: Entity): number => (entity.value as { rev: number }).rev;
const replicaRowsOf = async (on: IDBFactory): Promise<ReplicaRowSeen[]> => {
  const dump = await dumpIdbStore(on);
  return ['lookups', 'words', 'dictionary', 'ignore'].flatMap((name) => (dump[name] ?? []).map(({ value }) => value as ReplicaRowSeen));
};
const metaOf = async (on: IDBFactory): Promise<ReplicaMeta | null> =>
  (((await dumpIdbStore(on)).meta ?? []).find(({ key }) => key === 'replica')?.value as ReplicaMeta | undefined) ?? null;
const vaultEntry = (user: string, id: string): LookupEntity | undefined =>
  vaultOf(user).find((entity): entity is LookupEntity => (entity.type === 'lookup' || entity.type === 'lookup.erased') && entity.value.id === id);
const lookupLine = (entity: LookupEntity | undefined): string => (entity === undefined ? 'missing' : `${entity.type} rev=${entity.value.rev}${entity.type === 'lookup' ? ` hidden=${entity.value.hidden}` : ''}`);
const replicaLine = async (on: IDBFactory, id: string): Promise<string> => {
  const row = (await replicaRowsOf(on)).find((one) => (one.entity.type === 'lookup' || one.entity.type === 'lookup.erased') && one.entity.value.id === id);
  if (row === undefined) return 'missing';
  const extra = [row.strikes === undefined ? '' : ` strikes=${row.strikes}`, row.parked === true ? ` parked error=${row.error ?? 'none'}` : '', row.requeued === true ? ' requeued' : ''].join('');
  return `${lookupLine(row.entity as LookupEntity)} gen=${row.gen}${extra}`;
};
const sentSince = (from: number): Sent[] => sent.slice(from).filter((entry) => entry.url.origin === backend);
const requestLog = (entries: Sent[]): string => {
  if (entries.length <= 30) return entries.map((entry) => `${entry.method} ${entry.url.pathname}=${entry.outcome}`).join(', ') || 'none';
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(`${entry.method} ${entry.url.pathname}`, (counts.get(`${entry.method} ${entry.url.pathname}`) ?? 0) + 1);
  return `${entries.length} requests: ${[...counts].map(([path, n]) => `${path} x${n}`).join(', ')}`;
};
const carrying = (entries: Sent[], path: string, id: string): Sent[] => entries.filter((entry) => entry.method === 'POST' && entry.url.pathname === path && entry.body.includes(id));

async function restoreReport(on: Meng, onFactory: IDBFactory, label: string, user: string, skip: ReadonlySet<string>, fingerprintMayDiffer: boolean): Promise<void> {
  const rows = await replicaRowsOf(onFactory);
  const meta = await metaOf(onFactory);
  const gen = meta?.gen ?? 0;
  print(`${label} replica meta: gen=${gen} highest=${meta?.highest ?? 'none'} last=${meta?.last ?? 'null'} diverged=${meta?.diverged ?? 'null'} cursor=${meta?.cursor === null || meta?.cursor === undefined ? 'null' : 'set'}`);
  const outside = rows.filter((row) => row.gen !== gen);
  print(`${label} rows outside generation ${gen}: ${outside.length}${outside.slice(0, 10).map((row) => `\n  ${entityKey(row.entity)} ${kindOf(row.entity)} rev=${revOfEntity(row.entity)} gen=${row.gen} strikes=${row.strikes ?? 0} parked=${row.parked === true} requeued=${row.requeued === true}`).join('')}`);
  const mine = new Map(rows.map((row) => [entityKey(row.entity), row.entity]));
  const theirs = new Map(vaultOf(user).map((entity) => [entityKey(entity), entity]));
  const keys = [...new Set([...mine.keys(), ...theirs.keys()])].sort();
  const differs = keys.filter((key) => !skip.has(key) && canon(mine.get(key)) !== canon(theirs.get(key)));
  const side = (entity: Entity | undefined): string => (entity === undefined ? 'missing' : `rev=${revOfEntity(entity)} ${kindOf(entity)}`);
  const shown = keys.length <= 30 ? keys : [...differs.slice(0, 20), ...keys.filter((key) => !differs.includes(key)).slice(0, 10)];
  const verdict = (key: string): string => (skip.has(key) ? 'skipped (expected on the device only)' : differs.includes(key) ? 'DIFFERS' : 'same');
  print(`${label} replica vs vault per key (${keys.length} keys${shown.length < keys.length ? `, showing ${shown.length}` : ''}):${shown.map((key) => `\n  ${key}: replica ${side(mine.get(key))} | vault ${side(theirs.get(key))} ${verdict(key)}`).join('')}`);
  const compared = keys.filter((key) => !skip.has(key));
  const revs = compared.map((key) => { const entity = theirs.get(key); return entity === undefined ? 0 : revOfEntity(entity); });
  const range = revs.length === 0 ? 'none' : `${revs.reduce((a, b) => Math.min(a, b))}..${revs.reduce((a, b) => Math.max(a, b))}`;
  expectThat(differs.length === 0, `${label}: replica equals vault in rev and content: ${compared.length} keys compared (vault rev ${range})${skip.size === 0 ? '' : `, skipped ${[...skip].join(', ')}`}, ${differs.length} differ`);
  const { stored, recomputed, rows: counted } = replicaFingerprint(await dumpIdbStore(onFactory));
  const same = JSON.stringify(stored?.digests) === JSON.stringify(recomputed.digests);
  const line = `${label}: replica fingerprint over ${counted} rows of generation ${gen}: stored ${JSON.stringify(stored?.digests)}, recomputed ${JSON.stringify(recomputed.digests)}, equal: ${same ? 'yes' : 'NO'}`;
  if (fingerprintMayDiffer) print(`${line} (corrupted on purpose)`);
  else expectThat(same, line);
  print(`${label} pending(): ${canon(await on.pending())}`);
}
let restoreFinal: (() => Promise<void>) | null = null;

async function restoreScenario(srv: TestServer): Promise<void> {
  const name = restoreName;
  if (!(await signedIn(meng, 'device A'))) return;
  const user = auth.held.grant!.user;
  const vaultHead = (): string => {
    const all = vaultOf(user);
    return `${all.length} entities, head rev ${all.reduce((top, entity) => Math.max(top, revOfEntity(entity)), 0)}`;
  };
  const say = async (id: string, label: string): Promise<void> => print(`  ${label} ${id}: vault ${lookupLine(vaultEntry(user, id))}; replica ${await replicaLine(factory, id)}`);
  const saved = async (text: string): Promise<Capture> => {
    const c = capture(text);
    await lookUp(c);
    await syncOpts(meng, `device A, ${c.id} "${text}" reaches the vault and the replica`);
    await say(c.id, `"${text}"`);
    return c;
  };
  const backup = (): string => {
    const path = srv.snapshot();
    print(`snapshot (VACUUM INTO) taken: vault ${vaultHead()}`);
    return path;
  };
  const restoreTo = (path: string, label: string): void => {
    const before = vaultHead();
    srv.restore(path);
    print(`server restored to ${label} (snapshot copied over its file, store reopened): vault ${before} -> ${vaultHead()}`);
  };
  const round = async (label: string, on: Meng = meng): Promise<{ verdicts: CompareSeen[]; went: Sent[] }> => {
    const from = sent.length;
    const at = compares.length;
    await syncOpts(on, label);
    const went = sentSince(from);
    print(`  requests: ${requestLog(went)}`);
    return { verdicts: compares.slice(at), went };
  };
  const seed = (count: number, prefix: string): void => {
    const vault = createVault(srv.store, { owner: user, actor: { kind: 'user', client: 'drive-seed' as ClientId } }, { now: () => Date.now() as Timestamp },
      { quota: null, vaultBytes: 268_435_456, price: () => null, knownModels: new Set() });
    const seeds: LookupDraft[] = Array.from({ length: count }, (_, n) => ({ capture: capture(`${prefix}${n}`), result: { kind: 'none', aiError: null } }));
    for (let at = 0; at < seeds.length; at += 50) vault.commitDrafts(seeds.slice(at, at + 50));
    print(`wrote ${count} lookups with no answer (${prefix}0..${prefix}${count - 1}) into the vault; vault ${vaultHead()}`);
  };
  const verdictsOf = (seen: CompareSeen[]): string => seen.map((one) => one.verdict).join(' ') || 'none';
  const skip = new Set<string>();
  let fingerprintMayDiffer = false;
  restoreFinal = () => restoreReport(meng, factory, 'device A', user, skip, fingerprintMayDiffer);

  if (name === 'hide-after-backup') {
    const l1 = await saved('ran');
    const gone = await saved('walked');
    const path = backup();
    await changeOn(meng, `hide L1 ${l1.id} after the backup`, [{ kind: 'lookup.hidden', lookupId: l1.id, hidden: true }]);
    await changeOn(meng, `erase ${gone.id} after the backup`, [{ kind: 'lookup.erase', lookupId: gone.id }]);
    const l2 = await saved('slept');
    const l3 = await saved('jumped');
    restoreTo(path, 'the backup taken before the hide, the erase, L2 and L3');
    const first = await round('first sync after the restore');
    for (const [label, c] of [['L1', l1], ['erased', gone], ['L2', l2], ['L3', l3]] as const) await say(c.id, label);
    const undo = carrying(first.went, '/v1/changes', l1.id).length;
    expectThat(vaultEntry(user, l2.id)?.type === 'lookup' && vaultEntry(user, l3.id)?.type === 'lookup', 'L2 and L3 came back to the server through POST /v1/vault/import');
    expectThat(vaultEntry(user, gone.id)?.type === 'lookup.erased', 'the erase came back: the server holds a tombstone');
    const kept = vaultEntry(user, l1.id);
    expectThat(kept?.type === 'lookup' && !kept.value.hidden && undo === 0, `the hide is lost: L1 hidden=false on the server, and no POST /v1/changes carried L1 (${undo})`);
    const second = await round('second sync');
    expectThat(second.verdicts.length > 0 && second.verdicts.every((one) => one.verdict === 'equal'), `the second sync compares equal (${verdictsOf(second.verdicts)}): the fingerprints match`);
    return;
  }
  if (name === 'behind') {
    const l1 = await saved('ran');
    const path = backup();
    const l2 = await saved('slept');
    const l3 = await saved('jumped');
    restoreTo(path, 'the backup taken before L2 and L3');
    const first = await round('first sync after the restore');
    const verdict = first.verdicts[0];
    expectThat(verdict?.verdict === 'again' && verdict.highestBefore > verdict.headRev,
      `compare returns again through the rev check (highestBefore=${verdict?.highestBefore ?? 'none'} > head.rev=${verdict?.headRev ?? 'none'})`);
    for (const [label, c] of [['L1', l1], ['L2', l2], ['L3', l3]] as const) await say(c.id, label);
    const imported = (c: Capture): number => carrying(first.went, '/v1/vault/import', c.id).length;
    expectThat(vaultEntry(user, l2.id)?.type === 'lookup' && vaultEntry(user, l3.id)?.type === 'lookup' && imported(l2) > 0 && imported(l3) > 0,
      `L2 and L3 return to the server (POST /v1/vault/import carrying L2 ${imported(l2)}, L3 ${imported(l3)})`);
    const second = await round('second sync');
    print(`  second sync compares: ${verdictsOf(second.verdicts)}`);
    return;
  }
  if (name === 'moved-past') {
    const other = secondDevice();
    if (!(await signedIn(other.meng, 'device B'))) return;
    const l1 = await saved('ran');
    const path = backup();
    const l2 = await saved('slept');
    const l3 = await saved('jumped');
    restoreTo(path, 'the backup taken before L2 and L3');
    const written = capture('swam');
    print(`device B lookup ${written.id} "swam" settled ${describe(await collectSettled(other.meng, written))}`);
    await syncOpts(other.meng, 'device B, its lookup reaches the server');
    print(`after device B wrote: vault ${vaultHead()}; device A highest confirmed rev ${(await metaOf(factory))?.highest ?? 'none'}`);
    const first = await round('device A, first sync after the restore');
    const verdict = first.verdicts[0];
    expectThat(verdict?.verdict === 'again' && verdict.highestBefore <= verdict.headRev,
      `the rev check does not fire (highestBefore=${verdict?.highestBefore ?? 'none'} <= head.rev=${verdict?.headRev ?? 'none'}); the fingerprint mismatch opens a new generation (${verdict?.verdict ?? 'none'})`);
    for (const [label, c] of [['L1', l1], ['L2', l2], ['L3', l3], ['device B lookup', written]] as const) await say(c.id, label);
    expectThat(vaultEntry(user, l2.id)?.type === 'lookup' && vaultEntry(user, l3.id)?.type === 'lookup', 'the lost rows L2 and L3 return to the server');
    const second = await round('device A, second sync');
    print(`  second sync compares: ${verdictsOf(second.verdicts)}`);
    await syncOpts(other.meng, 'device B pulls what device A returned');
    await replicaVsVault('device B', other.factory, user);
    other.close();
    return;
  }
  if (name === 'erase-stays') {
    await saved('ran');
    const gone = await saved('walked');
    const path = backup();
    await changeOn(meng, `erase ${gone.id} after the backup`, [{ kind: 'lookup.erase', lookupId: gone.id }]);
    await say(gone.id, 'erased lookup before the restore');
    restoreTo(path, 'the backup taken before the erase');
    await say(gone.id, 'erased lookup right after the restore');
    const first = await round('first sync after the restore');
    await say(gone.id, 'erased lookup after the sync');
    const erases = carrying(first.went, '/v1/changes', gone.id);
    expectThat(vaultEntry(user, gone.id)?.type === 'lookup.erased' && (await replicaLine(factory, gone.id)).startsWith('lookup.erased'),
      `the lookup is erased on both sides (POST /v1/changes carrying its erase ${erases.length} [${erases.map((entry) => entry.outcome).join(' ')}])`);
    await round('second sync');
    return;
  }
  if (name === 'hide-lost') {
    const l1 = await saved('ran');
    const path = backup();
    await changeOn(meng, `hide L1 ${l1.id} after the backup`, [{ kind: 'lookup.hidden', lookupId: l1.id, hidden: true }]);
    await say(l1.id, 'L1 before the restore');
    restoreTo(path, 'the backup taken before the hide');
    const first = await round('first sync after the restore');
    print(`  request log of that sync, in order: ${first.went.map((entry) => `${entry.method} ${entry.url.pathname}${entry.method === 'POST' ? ` (carries L1: ${entry.body.includes(l1.id) ? 'yes' : 'no'})` : ''}=${entry.outcome}`).join(', ')}`);
    await say(l1.id, 'L1 after the sync');
    const carried = first.went.filter((entry) => entry.method === 'POST' && entry.body.includes(l1.id)).length;
    const onServer = vaultEntry(user, l1.id);
    expectThat(carried === 0 && onServer?.type === 'lookup' && !onServer.value.hidden && (await replicaLine(factory, l1.id)).includes('hidden=false'),
      `the device takes the server row (hidden=false) and sends nothing carrying L1 (${carried} requests)`);
    await round('second sync');
    return;
  }
  if (name === 'twice') {
    const l1 = await saved('ran');
    const path = backup();
    const l2 = await saved('slept');
    restoreTo(path, 'the backup taken before L2 (first restore)');
    for (let n = 1; n <= syncsBetween; n++) {
      const between = await round(`sync ${n} of ${syncsBetween} between the restores`);
      print(`  compares: ${verdictsOf(between.verdicts)}`);
      await say(l2.id, 'L2');
    }
    restoreTo(path, 'the same backup again (second restore)');
    const next = await round('the next sync');
    print(`  compares: ${verdictsOf(next.verdicts)}`);
    for (const [label, c] of [['L1', l1], ['L2', l2]] as const) await say(c.id, label);
    await replicaVsVault('device A after the next sync', factory, user);
    const after = await round('one more sync');
    print(`  compares: ${verdictsOf(after.verdicts)}`);
    return;
  }
  if (name === 'parked') {
    const l1 = await saved('ran');
    const path = backup();
    const l2 = await saved('slept');
    const l3 = await saved('jumped');
    restoreTo(path, 'the backup taken before L2 and L3');
    refusing = l2.id;
    skip.add(`lookup ${l2.id}`);
    print(`the front now answers 500 with an HTML body to every POST /v1/vault/import that carries L2 ${l2.id}`);
    const before = sent.length;
    await changeOn(meng, `hide L1 ${l1.id} (queued behind the return; this runs sync 1 after the restore)`, [{ kind: 'lookup.hidden', lookupId: l1.id, hidden: true }]);
    let landedAt: number | null = null;
    let parkedAt: number | null = null;
    for (let n = 1; n <= 7; n++) {
      if (n > 1) await syncOpts(meng, `sync ${n} after the restore`);
      const row = await replicaLine(factory, l2.id);
      const pending = await meng.pending();
      const hidden = lookupIn(user, l1.id)?.hidden === true;
      if (hidden && landedAt === null) landedAt = n;
      if (row.includes('parked') && parkedAt === null) parkedAt = n;
      print(`  after sync ${n}: L2 replica ${row}; ${await countsOf(factory)}; pending ${canon(pending)}; vault L1 hidden=${hidden}`);
    }
    const tries = carrying(sentSince(before), '/v1/vault/import', l2.id).length;
    await say(l3.id, 'L3');
    expectThat(parkedAt !== null && (await replicaLine(factory, l2.id)).includes('strikes=5') && vaultEntry(user, l2.id) === undefined,
      `L2 is parked after five tries (POST /v1/vault/import carrying it ${tries}, parked at sync ${parkedAt ?? 'never'}) and stays in the replica, not on the server`);
    expectThat(landedAt !== null && vaultEntry(user, l3.id)?.type === 'lookup',
      `the queue is not blocked: L3 returned, and the hide of L1 queued behind the return landed at sync ${landedAt ?? 'never'}`);
    return;
  }
  if (name === 'wait') {
    await saved('ran');
    const path = backup();
    const l2 = await saved('slept');
    for (const route of OFFLINE_PATHS) fakes.set(route, 'offline');
    print('device A goes offline');
    const queued = await changeOn(meng, `hide L2 ${l2.id} while offline`, [{ kind: 'lookup.hidden', lookupId: l2.id, hidden: true }]);
    const changeId = queued[0]!.id;
    fakes.clear();
    print('device A is online again');
    restoreTo(path, 'the backup taken before L2');
    fakes.set('/v1/vault/import', 'offline');
    const first = await round('sync 1 after the restore, with POST /v1/vault/import offline');
    const early = carrying(first.went, '/v1/changes', changeId).length;
    expectThat(early === 0 && vaultEntry(user, l2.id) === undefined, `the change waits while L2 is not offered back: POST /v1/changes carrying it in sync 1: ${early}`);
    fakes.clear();
    const second = await round('sync 2 after the restore, everything live');
    const order = second.went.map((entry) => `${entry.method} ${entry.url.pathname}${entry.body.includes(l2.id) ? ' [L2]' : ''}${entry.body.includes(changeId) ? ' [the change]' : ''}=${entry.outcome}`);
    print(`  request order: ${order.join(', ')}`);
    const offeredAt = second.went.findIndex((entry) => entry.url.pathname === '/v1/vault/import' && entry.body.includes(l2.id) && entry.outcome === '200');
    const changedAt = second.went.findIndex((entry) => entry.url.pathname === '/v1/changes' && entry.body.includes(changeId));
    await say(l2.id, 'L2');
    expectThat(offeredAt >= 0 && changedAt > offeredAt && lookupIn(user, l2.id)?.hidden === true,
      `the change reaches the server only after L2 is offered back (import is request ${offeredAt}, the change request ${changedAt}) and applies: L2 hidden=true`);
    await round('sync 3');
    return;
  }
  if (name === 'diverged') {
    fingerprintMayDiffer = true;
    const l1 = await saved('ran');
    restoreState.corrupting = true;
    print('from now on the stored lookup digest is corrupted right before every replica.compare');
    const first = await round('sync 1 with a corrupted fingerprint');
    const repulled = first.went.filter((entry) => entry.url.pathname === '/v1/sync').length;
    const firstPending = await meng.pending();
    expectThat(first.verdicts[0]?.verdict === 'again' && first.verdicts[1]?.verdict === 'equal' && repulled >= 2 && firstPending.replica === 'diverged',
      `the first mismatch opens a new generation and pulls from the start once more, and the recheck in the same sync mismatches again and stops the fingerprint check (${verdictsOf(first.verdicts)}; GET /v1/sync ${repulled}; pending().replica=${firstPending.replica})`);
    const second = await round('sync 2 with a corrupted fingerprint');
    const pendingNow = await meng.pending();
    const pullsNow = second.went.filter((entry) => entry.url.pathname === '/v1/sync').length;
    expectThat(second.verdicts.length === 1 && second.verdicts[0]?.verdict === 'equal' && pendingNow.replica === 'diverged' && pullsNow === 1,
      `no further full pull: compare ${verdictsOf(second.verdicts)}, pending().replica=${pendingNow.replica}, GET /v1/sync ${pullsNow}`);
    const third = await round('sync 3, still diverged');
    print(`  compares: ${verdictsOf(third.verdicts)}; pending().replica=${(await meng.pending()).replica}`);
    const path = backup();
    const l2 = await saved('slept');
    restoreTo(path, 'the backup taken before L2');
    const after = await round('sync after a later restore');
    const verdict = after.verdicts[0];
    await say(l1.id, 'L1');
    await say(l2.id, 'L2');
    expectThat(verdict?.verdict === 'again' && verdict.highestBefore > verdict.headRev && vaultEntry(user, l2.id)?.type === 'lookup',
      `the rev check still notices the later restore (highestBefore=${verdict?.highestBefore ?? 'none'} > head.rev=${verdict?.headRev ?? 'none'} -> ${verdict?.verdict ?? 'none'}), and L2 returns`);
    await round('one more sync');
    return;
  }
  if (name === 'crash-page') {
    seed(rowsFlag, 'seed');
    await round('device A pulls the seeded rows');
    const path = backup();
    const l2 = await saved('slept');
    const l3 = await saved('jumped');
    restoreTo(path, `the backup taken before L2 and L3 (the ${rowsFlag} seeded lookups survive)`);
    restoreState.armOnAgain = true;
    const pagesFrom = pageRows.length;
    const done = await Promise.race([meng.sync().then(() => 'finished'), steps.crashed.then((label) => `crashed after ${label}`)]);
    print(`sync after the restore: ${done}; pages the device fetched during it [${pageRows.slice(pagesFrom).join(' ')}]`);
    opened()?.close();
    const meta = await metaOf(factory);
    const gen = meta?.gen ?? 0;
    const rows = await replicaRowsOf(factory);
    print(`after the crash: replica meta gen=${gen} cursor=${meta?.cursor === null || meta?.cursor === undefined ? 'null' : 'set'}; rows of generation ${gen}: ${rows.filter((row) => row.gen === gen).length}, older rows: ${rows.filter((row) => row.gen !== gen).length}`);
    const again = device({
      factory, steps: watched(freeRun(), 'reopened device A', null), prefs: () => prefs, key: KEY, adapter: anthropicAt(provider.url), dictionary, auth, config,
      fetch: (input, init) => globalThis.fetch(input, init), version: flags['client-version'],
    });
    print('reopened device A: a new Meng on the same factory and secrets');
    const resumed = await round('reopened device A, first sync', again.meng);
    print(`  first GET /v1/sync after the reopen asked ${resumed.went.find((entry) => entry.url.pathname === '/v1/sync')?.url.search.slice(0, 90) ?? 'none'}`);
    await round('reopened device A, second sync', again.meng);
    for (const [label, c] of [['L2', l2], ['L3', l3]] as const) await say(c.id, label);
    expectThat(vaultEntry(user, l2.id)?.type === 'lookup' && vaultEntry(user, l3.id)?.type === 'lookup', 'L2 and L3 returned after the reopen');
    restoreFinal = async () => {
      await restoreReport(again.meng, factory, 'reopened device A', user, skip, false);
      again.opened()?.close();
    };
    return;
  }
  seed(rowsFlag, 'seed');
  const started = performance.now();
  await round('device A pulls the seeded rows');
  print(`  first pull: ${(performance.now() - started).toFixed(0)} ms`);
  const path = backup();
  seed(lostRows, 'lost');
  await round('device A pulls the rows written after the backup');
  print(`device A replica rows ${(await replicaRowsOf(factory)).length}`);
  restoreTo(path, `the backup taken before the ${lostRows} lost lookups`);
  const from = sent.length;
  const pagesFrom = pageRows.length;
  const clock = performance.now();
  await syncOpts(meng, 'the restore sync (re-pull and return)');
  const wall = performance.now() - clock;
  const went = sentSince(from);
  const pulled = pageRows.slice(pagesFrom).reduce((sum, n) => sum + n, 0);
  const imports = went.filter((entry) => entry.url.pathname === '/v1/vault/import');
  print(`restore sync: ${wall.toFixed(0)} ms wall; ${pageRows.length - pagesFrom} GET /v1/sync pages carrying ${pulled} entities; ${imports.length} POST /v1/vault/import [${imports.map((entry) => entry.outcome).join(' ')}]; vault ${vaultHead()}`);
  expectThat(wall <= 30_000, `restore sync wall time ${wall.toFixed(0)} ms within the 30000 ms budget, for a re-pull of ${rowsFlag} lookups and the return of ${lostRows}`);
  await round('one more sync');
}

const verdicts: Array<{ ok: boolean; line: string }> = [];
const REPLICA_STORES = ['lookups', 'words', 'dictionary', 'ignore'];
let nextWord = 0;
const freshCapture = (): Capture => capture(WORDS[nextWord++ % WORDS.length]!);
const draftRows = async (): Promise<Array<{ id: string; row: StoredDraft }>> => ((await dumpIdbStore(factory)).drafts ?? []).map(({ key, value }) => ({ id: String(key), row: value as StoredDraft }));
const ownerOf = async (id: string): Promise<string> => {
  const found = (await draftRows()).find((one) => one.id === id);
  return found === undefined ? 'none' : `${who(found.row.owner)} status=${found.row.status}`;
};
const replicaCount = async (): Promise<number> => {
  const dump = await dumpIdbStore(factory);
  return REPLICA_STORES.reduce((sum, name) => sum + (dump[name] ?? []).length, 0);
};
const sessionRow = async (): Promise<DeviceSession | null> => (((await dumpIdbStore(factory)).session ?? [])[0]?.value as DeviceSession | undefined) ?? null;
async function deviceState(label: string): Promise<void> {
  const dump = await dumpIdbStore(factory);
  const owners = new Map<string, string[]>();
  for (const { value } of dump.drafts ?? []) {
    const row = value as StoredDraft;
    owners.set(who(row.owner), [...(owners.get(who(row.owner)) ?? []), row.status]);
  }
  print(`${label}:`);
  print(`  session ${await sessionLine()}`);
  print(`  replica rows ${REPLICA_STORES.map((name) => `${name} ${(dump[name] ?? []).length}`).join(', ')}; meta keys [${(dump.meta ?? []).map(({ key }) => String(key)).join(' ')}]`);
  print(`  drafts by owner: ${[...owners].map(([owner, statuses]) => `${owner} ${statuses.length} [${statuses.join(' ')}]`).join('; ') || 'none'}`);
  print(`  changes ${(dump.changes ?? []).length}, local ${(dump.local ?? []).length}, usage ${(dump.usage ?? []).length}`);
  print(`  secrets ${await secretsLine()}`);
}
async function callSignOut(label: string, leftover: 'keep' | 'discard' | null, on: Meng = meng): Promise<string> {
  print(`${label}: signOut(${leftover === null ? '' : `{ leftover: '${leftover}' }`})`);
  const result = await Promise.race([
    on.account.signOut(leftover === null ? undefined : { leftover }).then(
      (done) => (done.status === 'leftovers' ? `leftovers drafts=${done.drafts} changes=${done.changes}` : done.status),
      (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`,
    ),
    ...(on === meng ? [steps.crashed.then(() => 'crashed')] : []),
  ]);
  print(`${label}: signOut returned ${result}`);
  return result;
}
async function signInAs(name: string, label: string, on: Meng = meng): Promise<string | null> {
  auth.as = name;
  const status = await on.account.signIn().then((done) => done.status, (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`);
  const grant = auth.held.grant;
  if (status === 'signed_in' && grant !== null) names.set(grant.user, `${label}(${name})`);
  print(`${label} signIn as ${name}: ${status}${grant === null ? '' : `; user ${grant.user} is ${who(grant.user)}, grant ${grant.id}`}`);
  return status === 'signed_in' && grant !== null ? grant.user : null;
}
const grantState = (user: string, grant: string): string => {
  const row = server?.store.read.grants(user as never).find((one) => one.id === grant);
  return row === undefined ? 'missing' : row.revokedAt === null ? 'live' : 'revoked';
};
const vaultLookupIds = (user: string): string[] => vaultOf(user).flatMap((entity) => (entity.type === 'lookup' ? [entity.value.id] : []));
const replicaLookupIds = async (): Promise<string[]> => ((await dumpIdbStore(factory)).lookups ?? []).map(({ key }) => String(key));
async function until<T>(read: () => T | null, what: string): Promise<T | null> {
  for (let waited = 0; waited < 5000; waited += 5) {
    const value = read();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  print(`gave up after 5000 ms waiting for ${what}`);
  return null;
}
function wake(label: string): { meng: Meng; close: () => void } {
  const made = device({
    factory, steps: watched(freeRun(), label, null), prefs: () => prefs, key: KEY, adapter: anthropicAt(provider.url), dictionary, auth, config,
    fetch: (input, init) => globalThis.fetch(input, init), version: flags['client-version'],
  });
  return { meng: made.meng, close: () => made.opened()?.close() };
}

async function signOutFlow(): Promise<{ first: string; last: string; dumpBefore: string; dumpAfterFirst: string }> {
  const dumpBefore = JSON.stringify(await dumpIdbStore(factory));
  const first = await callSignOut('X', firstChoice);
  const dumpAfterFirst = JSON.stringify(await dumpIdbStore(factory));
  await deviceState('after the first signOut');
  let last = first;
  if (first.startsWith('leftovers') && thenChoice !== null) {
    last = await callSignOut('X again', thenChoice);
    await deviceState('after the second signOut');
  }
  return { first, last, dumpBefore, dumpAfterFirst };
}
async function emptied(user: string): Promise<{ ok: boolean; text: string }> {
  const session = await sessionRow();
  const replica = await replicaCount();
  const dump = await dumpIdbStore(factory);
  const mine = (dump.drafts ?? []).filter(({ value }) => (value as StoredDraft).owner === user).length;
  const changes = (dump.changes ?? []).length;
  const { grant, guestToken } = await auth.secrets.read();
  return {
    ok: session === null && replica === 0 && mine === 0 && changes === 0 && grant === null && guestToken === null,
    text: `session ${session === null ? 'none' : who(session.user)}, replica rows ${replica}, drafts of ${who(user)} ${mine}, changes ${changes}, grant ${grant === null ? 'none' : who(grant.user)}, guest token ${guestToken === null ? 'none' : 'held'}`,
  };
}

async function signOutScenario(): Promise<void> {
  const x = await signInAs(flags.as, 'X');
  if (x === null) {
    verdicts.push({ ok: false, line: 'X could not sign in' });
    return;
  }
  const xGrant = auth.held.grant!.id;
  const saved = freshCapture();
  await lookUp(saved);
  print(`X's lookup ${saved.id}: vault ${vaultLookupIds(x).includes(saved.id) ? 'holds it' : 'missing'}, replica row ${await replicaRow(saved.id)}`);
  if (flags['then-sign-in'] !== undefined) await syncOpts(meng, "X, so the saved lookup's dictionary entry leaves local for the vault and only the pending drafts' entries stay local");
  const pending: Capture[] = [];
  if (pendingDrafts > 0) {
    fakes.set('/v1/drafts', 'offline');
    print('POST /v1/drafts no longer leaves the device, so the next drafts stay unsent');
    for (let n = 0; n < pendingDrafts; n++) {
      const c = freshCapture();
      pending.push(c);
      await lookUp(c);
    }
  }
  if (flags['revoke-offline']) {
    fakes.set('/oauth/revoke', 'offline');
    print('POST /oauth/revoke no longer leaves the device: it fails as offline');
  }
  await deviceState('before sign-out');
  const lane = signOutLane[0] ?? null;

  if (lane === 'open-draft') {
    const open = freshCapture();
    let atCall = 'none';
    let stop = 'never ran';
    let same = false;
    let secretsSame = false;
    await lookUp(open, {
      section: async () => {
        atCall = await ownerOf(open.id);
        print(`lookup ${open.id} streams; its draft: ${atCall}`);
        const before = JSON.stringify(await dumpIdbStore(factory));
        const held = await secretsLine();
        stop = await callSignOut('X', firstChoice);
        same = JSON.stringify(await dumpIdbStore(factory)) === before;
        secretsSame = (await secretsLine()) === held;
        print(`device data unchanged by the signOut: ${same ? 'yes' : 'NO'}; secrets unchanged: ${secretsSame ? 'yes' : 'NO'}`);
        await deviceState('after the signOut, while the lookup still streams');
      },
    });
    const revokes = toMeng('/oauth/revoke').length;
    let last = stop;
    if (stop.startsWith('leftovers') && thenChoice !== null) last = await callSignOut('X again, after the lookup settled', thenChoice);
    await deviceState('at the end');
    const session = await sessionRow();
    verdicts.push({
      ok: atCall.includes('status=open') && stop === 'leftovers drafts=1 changes=0' && same && secretsSame && revokes === 0 && (thenChoice !== null || (session?.user === x && !session.leaving)),
      line: `lane 2: with one open draft (${atCall}) signOut with no choice stops (${stop}), deletes nothing (device data unchanged: ${same ? 'yes' : 'no'}), `
        + `stays signed in (secrets unchanged: ${secretsSame ? 'yes' : 'no'}, revoke requests ${revokes}${thenChoice === null ? `, session at the end ${session === null ? 'none' : `${who(session.user)} leaving=${session.leaving}`}` : `; then ${thenChoice}: ${last}`})`,
    });
    return;
  }

  if (lane === 'late-lookup') {
    const late: Capture[] = [];
    let inLate = false;
    let release: (() => void) | null = null;
    let held: Promise<unknown> | null = null;
    let holding: Capture | null = null;
    hooks.before = async (label) => {
      if (label === 'main:dictionary.lookup' && holding !== null && release === null) {
        const gate = new Promise<void>((resolve) => { release = resolve; });
        print(`dictionary.lookup of the account lookup ${holding.id} "${holding.text}" held`);
        await gate;
        return;
      }
      if (inLate || label !== 'main:session.endSignOut') return;
      inLate = true;
      if (release !== null && held !== null) {
        release();
        await held;
        print(`after beginSignOut, before endSignOut: the account lookup's dictionary entry landed; its draft ${await ownerOf(holding!.id)}`);
      }
      const c = freshCapture();
      late.push(c);
      print(`after beginSignOut, before endSignOut: lookup ${c.id} starts and runs to the end`);
      await lookUp(c);
      print(`  its draft before endSignOut: ${await ownerOf(c.id)}`);
      if (late.length === 2) await changeOn(meng, 'guest ignore rule during the sign-out', [{ kind: 'ignore.rule', scope: 'host', value: 'late.example', subdomains: false, ignored: true }]);
      inLate = false;
    };
    const first = await callSignOut('X', firstChoice);
    const lateFirst = late[0] === undefined ? 'none' : await ownerOf(late[0].id);
    await deviceState('after the first signOut');
    print(`late lookup ${late[0]?.id ?? 'none'} after the first signOut stopped: ${lateFirst}`);
    let last = first;
    if (first.startsWith('leftovers') && thenChoice !== null) {
      holding = freshCapture();
      print(`before the second signOut: account lookup ${holding.id} "${holding.text}" starts; its dictionary entry is held until the next endSignOut`);
      held = lookUp(holding);
      while (release === null) await new Promise((resolve) => setTimeout(resolve, 2));
      print(`  its draft before the second signOut: ${await ownerOf(holding.id)}`);
      last = await callSignOut('X again', thenChoice);
      await deviceState('after the second signOut');
    }
    hooks.before = null;
    const lateSecond = late[1] === undefined ? 'none' : await ownerOf(late[1].id);
    const firstGone = late[0] === undefined ? 'none' : await ownerOf(late[0].id);
    const pendingLeft = (await Promise.all(pending.map((c) => ownerOf(c.id)))).filter((one) => one !== 'none').length;
    print(`late lookup ${late[1]?.id ?? 'none'} (started during the second call): ${lateSecond}; the first late lookup ${late[0]?.id ?? 'none'}: ${firstGone}; X's pending drafts left ${pendingLeft}`);
    const local = (await storeRows(factory, 'local')).map(({ value }) => (value as { entity: ImportEntity }).entity);
    const lateWord = late[1]?.text ?? null;
    const localText = local.map((entity) => (entity.type === 'dictionary' ? `dictionary ${entity.value.wordKey}` : entity.type === 'ignore' ? `ignore ${entity.value.value}` : entity.type)).join(', ') || 'none';
    const accountGone = holding === null ? 'none' : await ownerOf(holding.id);
    print(`local entries after the ${thenChoice ?? 'none'} call: ${localText}`);
    const counted = `leftovers drafts=${pending.length + 1} changes=0`;
    const end = await emptied(x);
    verdicts.push({
      ok: first === counted && lateFirst.startsWith(`${who(x)} `) && thenChoice === 'discard' && last === 'signed_out' && lateSecond.startsWith('guest ') && firstGone === 'none' && pendingLeft === 0 && end.ok
        && accountGone === 'none' && localText === `dictionary ${lateWord}, ignore late.example`,
      line: `lane 3: the lookup started during the first call returns to the account when signOut stops to ask, and the stop counts it (${first}, expected ${counted}; its draft ${lateFirst}); `
        + `the lookup started during the ${thenChoice ?? 'none'} call survives it with its local entry and the guest's ignore rule (${last}; its draft ${lateSecond}; local ${localText}); `
        + `the account lookup whose dictionary entry landed during it is gone with its entry (its draft ${accountGone}); X's drafts gone (first late ${firstGone}, pending left ${pendingLeft}); ${end.text}`,
    });
    return;
  }

  if (lane === 'crash-leaving') {
    let armed = false;
    let started: Capture | null = null;
    hooks.after = (label) => { if (label === 'main:session.beginSignOut') armed = true; };
    hooks.before = async (label) => {
      if (!armed) return;
      armed = false;
      runOptions.crashAfter = 'drafts.open';
      started = freshCapture();
      print(`after beginSignOut, before ${label}: lookup ${started.id} starts; the device dies right after its drafts.open`);
      void lookUp(started);
      await steps.crashed;
    };
    const result = await callSignOut('X', firstChoice);
    hooks.before = null;
    hooks.after = null;
    opened()?.close();
    const c = started as Capture | null;
    await deviceState(`the device died (${result}); before the wake`);
    const woke = wake('device A after the wake');
    print('the service worker wakes: a new Meng over the same IndexedDB and secrets; its first call opens the store');
    await woke.meng.pageMarks(PAGE);
    await deviceState('after the wake');
    const session = await sessionRow();
    const owner = c === null ? 'none' : await ownerOf(c.id);
    woke.close();
    verdicts.push({
      ok: result === 'crashed' && c !== null && session?.user === x && !session.leaving && !session.expired && owner.startsWith(`${who(x)} `),
      line: `lane 8: after a crash right after beginSignOut, recover clears leaving (session ${session === null ? 'none' : `${who(session.user)} leaving=${session.leaving} expired=${session.expired}`}) `
        + `and the draft of the lookup started during the cut sign-out belongs to the account (${c?.id ?? 'no lookup'}: ${owner})`,
    });
    return;
  }

  if (lane === 'other-secret') {
    const otherAuth = fakeAuthDriver({ fetch: (input, init) => globalThis.fetch(input, init), as: otherName });
    const other = device({
      factory: newFactory(), steps: freeRun(), prefs: () => prefs, key: KEY, adapter: anthropicAt(provider.url), dictionary, auth: otherAuth,
      fetch: (input, init) => globalThis.fetch(input, init), version: flags['client-version'],
    });
    const status = (await other.meng.account.signIn()).status;
    const yGrant = otherAuth.held.grant;
    other.opened()?.close();
    if (status !== 'signed_in' || yGrant === null) {
      verdicts.push({ ok: false, line: `lane 9: device B could not sign in as ${otherName} (${status})` });
      return;
    }
    names.set(yGrant.user, `Y(${otherName})`);
    print(`device B signIn as ${otherName}: ${status}; user ${yGrant.user} is Y, grant ${yGrant.id}`);
    opened()?.close();
    auth.held.grant = { ...yGrant };
    print(`seed: device A sleeps, and its secrets record now holds Y's real grant ${yGrant.id} (taken from device B) while IndexedDB keeps X's session`);
    await deviceState('before the wake');
    const normal = (dump: Record<string, Array<{ key: IDBValidKey; value: unknown }>>): string =>
      JSON.stringify({ ...dump, session: (dump.session ?? []).map(({ key, value }) => ({ key, value: { ...(value as DeviceSession), expired: false } })) });
    const before = normal(await dumpIdbStore(factory));
    const revokes = toMeng('/oauth/revoke').length;
    const woke = wake('device A after the wake');
    print('the service worker wakes: a new Meng over the same IndexedDB and secrets; its first call opens the store');
    await woke.meng.pageMarks(PAGE);
    await deviceState('after the wake');
    const session = await sessionRow();
    const same = normal(await dumpIdbStore(factory)) === before;
    const { grant } = await auth.secrets.read();
    const revoked = toMeng('/oauth/revoke').length - revokes;
    woke.close();
    print(`device data unchanged by the wake, apart from session.expired: ${same ? 'yes' : 'NO'}; Y's grant on the server: ${grantState(yGrant.user, yGrant.id)}; revoke requests during the wake ${revoked}`);
    verdicts.push({
      ok: session?.user === x && session.expired && !session.leaving && same && grant === null && revoked === 0,
      line: `lane 9: waking with X's session and Y's secret marks the session expired (session ${session === null ? 'none' : `${who(session.user)} expired=${session.expired} leaving=${session.leaving}`}), `
        + `deletes nothing (data unchanged apart from expired: ${same ? 'yes' : 'no'}), and the client clears Y's secret (grant ${grant === null ? 'none' : who(grant.user)}; revoke requests ${revoked})`,
    });
    return;
  }

  if (lane === 'secret-race') {
    let armed = false;
    let y: string | null = null;
    let yGrant: string | null = null;
    let revokesAtY = 0;
    hooks.after = (label) => { if (label === 'main:session.endSignOut') armed = true; };
    const read = auth.secrets.read;
    auth.secrets.read = async () => {
      if (armed) {
        armed = false;
        print('X step 3 (session.endSignOut) has committed; Y signs in now, before X step 4 reads the secrets');
        y = await signInAs(otherName, 'Y');
        yGrant = auth.held.grant?.id ?? null;
        revokesAtY = toMeng('/oauth/revoke').length;
        await deviceState('Y signed in between X step 3 and X step 4');
      }
      return read();
    };
    const result = await callSignOut('X', firstChoice);
    auth.secrets.read = read;
    hooks.after = null;
    const revoked = toMeng('/oauth/revoke').length - revokesAtY;
    await deviceState('after X step 4');
    const held = auth.held.grant;
    const yUser = y as string | null;
    const yLive = yUser !== null && yGrant !== null ? grantState(yUser, yGrant) : 'none';
    print(`Y's grant on the server: ${yLive}; X's grant on the server: ${grantState(x, xGrant)} (X step 4 left it: the stored secret was no longer X's)`);
    const after = await syncOpts(meng, 'Y, with the secret X step 4 left alone');
    verdicts.push({
      ok: result === 'signed_out' && yUser !== null && held?.user === yUser && held.id === yGrant && yLive === 'live' && revoked === 0 && after.includes('reachable=true'),
      line: `lane 7: X step 4, after Y signed in, neither revokes nor clears Y's secret (X: ${result}; secrets grant ${held === null ? 'none' : `${who(held.user)} ${held.id === yGrant ? 'same grant' : 'another grant'}`}; `
        + `Y's grant on the server ${yLive}; revoke requests during X step 4 ${revoked}; Y syncs after it: ${after})`,
    });
    return;
  }

  if (lane === 'late-pull' || lane === 'hung-sync') {
    const late = lane === 'late-pull';
    if (late) {
      const vault = createVault(server!.store, { owner: x as never, actor: { kind: 'user', client: 'drive-seed' as ClientId } }, { now: () => Date.now() as Timestamp },
        { quota: null, vaultBytes: 268_435_456, price: () => null, knownModels: new Set() });
      const seed = capture('seeded');
      vault.commitDrafts([{ capture: seed, result: { kind: 'none', aiError: null } }]);
      print(`wrote lookup ${seed.id} into X's vault on the server after X's last pull, so X's next pull carries it`);
    }
    const held = holdNext('/v1/sync', late ? 'response' : 'request', !late);
    let fromRelease = 0;
    let byHung: Sent[] = [];
    let adoptsAtEnd = 0;
    const hung = meng.sync().then((done) => `pulled=${done.pulled} pushed=${done.pushed} reachable=${done.reachable}`, (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`)
      .then((text) => {
        byHung = sent.slice(fromRelease);
        adoptsAtEnd = adopts.length;
        return text;
      });
    await held.reached;
    print(late ? "X's sync is running: the server answered its GET /v1/sync, and the answer is held" : "X's sync is running: its GET /v1/sync hangs on the network");
    const flow = await signOutFlow();
    fakes.clear();
    print('POST /v1/drafts leaves the device again');
    const ySigning = signInAs(otherName, 'Y');
    const y = await until(() => {
      const grant = auth.held.grant;
      if (grant === null || grant.user === x) return null;
      names.set(grant.user, `Y(${otherName})`);
      return grant.user;
    }, "Y's secret");
    await deviceState("Y signed in; Y's sign-in sync waits behind X's held sync");
    const adoptsFrom = adopts.length;
    fromRelease = sent.length;
    held.release();
    const hungResult = await hung;
    print(`X's held sync returned ${hungResult}`);
    const lateAdopts = adopts.slice(adoptsFrom, adoptsAtEnd);
    const adoptText = lateAdopts.map((one) => `user=${who(one.user)} rows=${one.rows} -> ${String(one.value)}`).join(', ') || 'none';
    print(`replica.adopt calls of X's sync after Y signed in: ${adoptText}`);
    print(`requests sent by X's sync after its hold was released: ${byHung.length}${byHung.map((entry) => `\n  ${entry.method} ${entry.url.pathname} bearer=${entry.bearer === null ? 'none' : who(entry.bearer)} -> ${entry.outcome}`).join('')}`);
    print(`Y signIn finished: ${(await ySigning) === null ? 'no' : 'yes'}`);
    await syncOpts(meng, 'Y once more');
    await deviceState('at the end');
    const xIds = vaultLookupIds(x);
    const leaked = (await replicaLookupIds()).filter((id) => xIds.includes(id));
    const same = y !== null && (await replicaVsVault('device A as Y', factory, y));
    if (late) {
      verdicts.push({
        ok: flow.last === 'signed_out' && y !== null && lateAdopts.length > 0 && lateAdopts.every((one) => one.user === x && one.value === false) && leaked.length === 0 && same,
        line: `lane 5: X's late pull answer writes nothing under Y (X ${flow.last}; its replica.adopt after Y signed in: ${adoptText}; `
          + `X lookups on the device ${leaked.length}; Y replica equals Y vault: ${same ? 'yes' : 'no'})`,
      });
    } else {
      const withY = byHung.filter((entry) => y !== null && entry.bearer === y);
      verdicts.push({
        ok: flow.last === 'signed_out' && y !== null && withY.length === 0 && leaked.length === 0,
        line: `lane 6: X's hung sync sends nothing with Y's token (X ${flow.last}; requests it sent after the hang ended ${byHung.length}, with Y's token ${withY.length}`
          + `${withY.length === 0 ? '' : ` [${withY.map((entry) => `${entry.method} ${entry.url.pathname} -> ${entry.outcome}`).join(', ')}]`}; X lookups on the device ${leaked.length})`,
      });
    }
    return;
  }

  const localBefore = (await storeRows(factory, 'local')).length;
  const flow = await signOutFlow();
  fakes.clear();
  const end = await emptied(x);
  const localAfter = (await storeRows(factory, 'local')).length;
  const guests = (await draftRows()).filter(({ row }) => row.owner === 'guest').map(({ id }) => id);
  const revokes = toMeng('/oauth/revoke');
  print(`X's grant on the server: ${grantState(x, xGrant)}; revoke requests ${revokes.length} [${revokes.map((entry) => entry.outcome).join(' ')}]`);
  if (lane === 'revoke-offline') {
    verdicts.push({
      ok: flow.last === 'signed_out' && revokes.length === 1 && revokes[0]!.outcome.startsWith('failed') && end.ok,
      line: `lane 10: POST /oauth/revoke fails on the network (${revokes.map((entry) => entry.outcome).join(' ') || 'never sent'}) and the secret is still cleared (${flow.last}; ${end.text}; X's grant on the server ${grantState(x, xGrant)})`,
    });
    return;
  }
  const used = flow.first === flow.last ? firstChoice : thenChoice;
  const keptIds: string[] = used === 'keep' ? pending.map((c) => c.id) : [];
  const asked = pendingDrafts > 0 && firstChoice === null;
  const unchanged = flow.dumpAfterFirst === flow.dumpBefore;
  const stopOk = !asked || (flow.first === `leftovers drafts=${pendingDrafts} changes=0` && unchanged);
  const localKept = used === 'keep' ? localBefore : 0;
  const endOk = flow.last === 'signed_out' && end.ok && grantState(x, xGrant) === 'revoked' && guests.length === keptIds.length && keptIds.every((id) => guests.includes(id)) && localAfter === localKept;
  const stopText = asked ? `the first signOut stops (${flow.first}) and deletes nothing (device data unchanged: ${unchanged ? 'yes' : 'no'}); then ${thenChoice ?? 'no second call'}: ` : '';
  const line = `${stopText}${flow.last}, guest drafts ${guests.length} (expected ${keptIds.length}), local entries ${localBefore} -> ${localAfter} (expected ${localKept}), ${end.text}, X's grant on the server ${grantState(x, xGrant)}`;
  if (flags['then-sign-in'] === undefined) {
    verdicts.push({ ok: stopOk && endOk, line: pendingDrafts === 0 ? `lane 1: signed out with nothing pending: ${line}` : `sign-out --pending ${pendingDrafts}: ${line}` });
    return;
  }
  const y = await signInAs(otherName, 'Y');
  if (y !== null) await syncOpts(meng, 'Y once more');
  await deviceState('after Y signed in and synced');
  const yIds = y === null ? [] : vaultLookupIds(y);
  const xIds = vaultLookupIds(x);
  const xKeys = new Set(vaultOf(x).map(entityKey));
  const fromX = y === null ? [] : vaultOf(y).map(entityKey).filter((key) => xKeys.has(key));
  const onDevice = (await replicaLookupIds()).filter((id) => xIds.includes(id));
  print(`Y vault lookups [${yIds.join(' ')}]; X kept [${keptIds.join(' ')}]; X vault lookups [${xIds.join(' ')}]; X vault entities also in Y's vault [${fromX.join(', ')}]`);
  const same = y !== null && (await replicaVsVault('device A as Y', factory, y));
  verdicts.push({
    ok: stopOk && endOk && y !== null && yIds.length === keptIds.length && keptIds.every((id) => yIds.includes(id)) && fromX.length === 0 && onDevice.length === 0 && same,
    line: `lane 4: X's kept drafts reach Y and no other X entity does (${line}; Y vault lookups ${yIds.length}, of them kept drafts of X ${yIds.filter((id) => keptIds.includes(id)).length}, `
      + `X vault entities in Y's vault ${fromX.length}, X vault lookups on the device ${onDevice.length}; Y replica equals Y vault: ${same ? 'yes' : 'no'})`,
  });
}

const OTHER_PAGE: PageRef = { kind: 'web', url: 'https://example.org/other', title: 'Other' };
const ERASE = (lookupId: Capture['id']): ChangeBody => ({ kind: 'lookup.erase', lookupId });
const serverLine = (user: string, id: string): string => lookupLine(vaultEntry(user, id));
const ledgerLine = (id: Capture['id']): string => {
  const row = server?.store.write((tx) => tx.ledger.entry(id));
  return row === null || row === undefined ? 'none' : `${row.receipt.payer} ${row.outcome} units=${row.units}`;
};
const usePayer = (next: 'byok' | 'quota'): void => {
  prefs = { ...prefs, byok: next === 'quota' ? [] : GUEST_PREFS.byok };
  print(`prefs: ${next === 'quota' ? 'BYOK off, so the next lookup goes on the quota' : 'BYOK on, so the next lookup goes to the provider with the device key'}`);
};
const erasesFor = async (on: IDBFactory, id: string): Promise<number> =>
  (await storeRows(on, 'changes')).filter(({ value }) => { const { change } = value as { change: ChangeBody }; return change.kind === 'lookup.erase' && change.lookupId === id; }).length;
const replicaJson = async (on: IDBFactory, id: string): Promise<string> => canon((await storeRows(on, 'lookups')).find(({ key }) => key === id)?.value ?? null);
async function unsentDraft(): Promise<Capture> {
  fakes.set('/v1/drafts', 'offline');
  const c = freshCapture();
  await lookUp(c);
  fakes.delete('/v1/drafts');
  print(`POST /v1/drafts did not leave the device for ${c.id}: draft ${await draftLine(c.id)}`);
  return c;
}
async function untilAsync<T>(read: () => Promise<T | null>, what: string): Promise<T | null> {
  for (let waited = 0; waited < 5000; waited += 5) {
    const value = await read();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  print(`gave up after 5000 ms waiting for ${what}`);
  return null;
}
const verdict = (ok: boolean, line: string): void => { verdicts.push({ ok, line }); };

async function discardScenario(): Promise<void> {
  const lane = discardLane[0] ?? null;
  if (lane === 'guest') {
    const c = freshCapture();
    await lookUp(c);
    const before = await draftLine(c.id);
    print(`guest draft ${c.id} before the discard: ${before}; ${await countsOf(factory)}; session ${await sessionLine()}`);
    await meng.discard(c.id);
    const after = await draftLine(c.id);
    const queued = (await storeRows(factory, 'changes')).length;
    const pushed = toMeng('/v1/changes').length;
    print(`after the discard: draft ${after}; ${await countsOf(factory)}; POST /v1/changes sent ${pushed}`);
    verdict(before.startsWith('status=ready owner=guest') && after === 'none' && queued === 0 && pushed === 0,
      `lane 9: a guest discard deletes the draft (${before} -> ${after}) and queues no change (changes ${queued}, POST /v1/changes sent ${pushed})`);
    return;
  }
  const x = await signInAs(flags.as, 'X');
  if (x === null) {
    verdict(false, 'X could not sign in');
    return;
  }
  const erased = (id: string): boolean => vaultEntry(x, id)?.type === 'lookup.erased';
  const tombstoneEnd = async (c: Capture): Promise<{ ok: boolean; text: string }> => {
    const live = vaultOf(x).filter((entity) => entity.type === 'lookup' && entity.value.id === c.id).length;
    const draft = await draftLine(c.id);
    const queued = await erasesFor(factory, c.id);
    print(`at the end: server ${serverLine(x, c.id)} (live lookups with this id ${live}, tombstone ${erased(c.id) ? 'yes' : 'no'}); replica ${await replicaLine(factory, c.id)}; draft ${draft}; erases queued ${queued}`);
    return { ok: live === 0 && erased(c.id) && draft === 'none' && queued === 0, text: `server ${serverLine(x, c.id)}, live lookups ${live}, draft ${draft}, erases queued ${queued}` };
  };

  if (lane === null || lane === 'upload-landed') {
    const landed = lane === 'upload-landed';
    let c: Capture;
    if (landed) {
      fakes.set('/v1/drafts', 'lost');
      c = freshCapture();
      await lookUp(c);
      fakes.delete('/v1/drafts');
    } else c = await unsentDraft();
    const draftBefore = await draftLine(c.id);
    const serverBefore = serverLine(x, c.id);
    print(`before the discard: draft ${draftBefore}; server ${serverBefore}; ${await countsOf(factory)}`);
    await meng.discard(c.id);
    const queued = await erasesFor(factory, c.id);
    print(`after the discard: draft ${await draftLine(c.id)}; erases queued for ${c.id}: ${queued}; ${await countsOf(factory)}`);
    await syncOpts(meng, 'after the discard');
    const end = await tombstoneEnd(c);
    const before = landed ? serverBefore.startsWith('lookup rev=') : serverBefore === 'missing';
    verdict(draftBefore.startsWith('status=ready') && before && queued === 1 && end.ok, landed
      ? `lane 2: the push landed (server ${serverBefore}) but its answer was lost (draft ${draftBefore}); after the discard and a sync the lookup is not alive on the server (${end.text})`
      : `lane 1: a discarded signed-in draft (${draftBefore}, server ${serverBefore}) leaves a tombstone and no live lookup on the server (${end.text})`);
    return;
  }

  if (lane === 'erase-first') {
    fakes.set('/v1/drafts', 'late');
    const c = freshCapture();
    await lookUp(c);
    const draftBefore = await draftLine(c.id);
    print(`before the discard: draft ${draftBefore}; server ${serverLine(x, c.id)}; stuck on the network: ${lateRequests.length} request`);
    await meng.discard(c.id);
    await syncOpts(meng, 'after the discard: the erase leaves before the stuck draft arrives');
    const afterErase = serverLine(x, c.id);
    print(`the erase reached the server first: server ${afterErase}`);
    const [answer] = await deliverLate();
    let verdictOf = 'none';
    try {
      const body = JSON.parse(answer?.body ?? '{}') as { verdicts?: Array<{ id: string; status: string }>; entities?: Array<{ type: string; value: { id: string } }> };
      const one = body.verdicts?.find((v) => v.id === c.id);
      const tomb = body.entities?.some((entity) => entity.type === 'lookup.erased' && entity.value.id === c.id) ?? false;
      verdictOf = `${one?.status ?? 'none'}${tomb ? ' with the tombstone' : ' without a tombstone'}`;
    } catch {
      verdictOf = 'unreadable';
    }
    print(`the late draft's answer: ${answer?.status ?? 'none'} ${answer?.body.slice(0, 400) ?? ''}`);
    const end = await tombstoneEnd(c);
    verdict(draftBefore.startsWith('status=ready') && afterErase.startsWith('lookup.erased') && answer?.status === 200 && verdictOf === 'saved with the tombstone' && end.ok,
      `lane 3: the erase reached the server first and left a tombstone (${afterErase}); the later draft got the tombstone verdict (${answer?.status ?? 'none'} ${verdictOf}); ${end.text}`);
    return;
  }

  if (lane === 'discard-stream') {
    usePayer('quota');
    const c = freshCapture();
    const held = holdStream();
    const running = lookUp(c);
    await held.reached;
    const atHold = ledgerLine(c.id);
    print(`the server streams ${c.id}: ledger ${atHold}; draft ${await draftLine(c.id)}; server ${serverLine(x, c.id)}`);
    await meng.discard(c.id);
    print(`discarded ${c.id} while the server still streams it: draft ${await draftLine(c.id)}; erases queued ${await erasesFor(factory, c.id)}`);
    await syncOpts(meng, 'between the discard and the last chunk');
    const midLedger = ledgerLine(c.id);
    const midServer = serverLine(x, c.id);
    print(`before the last chunk: server ${midServer}; ledger ${midLedger}`);
    held.release();
    print('released: the server streams the rest');
    const settled = await running;
    await until(() => (ledgerLine(c.id).includes('reserved') ? null : true), 'the ledger row to close');
    const endLedger = ledgerLine(c.id);
    const end = await tombstoneEnd(c);
    print(`ledger at the end of the stream: ${endLedger}`);
    verdict(atHold.includes('reserved') && midLedger.includes('reserved') && midServer.startsWith('lookup.erased') && endLedger === 'personal_quota completed units=1' && settled?.error?.code === 'not_found' && end.ok,
      `lane 4: the erase reached the server while it still streamed (ledger ${midLedger}, server ${midServer}); at the end of the stream nothing is saved (${end.text}) `
        + `and the ledger row closes with full units (${endLedger}); settled error=${settled?.error?.code ?? 'none'}`);
    return;
  }

  if (lane === 'second-device') {
    const c = freshCapture();
    await lookUp(c);
    const other = secondDevice();
    if (!(await signedIn(other.meng, 'device B'))) {
      verdict(false, 'lane 5: device B could not sign in');
      return;
    }
    await syncOpts(other.meng, 'device B');
    const bBefore = await replicaJson(other.factory, c.id);
    print(`device B replica row ${c.id} before the erase: ${bBefore.slice(0, 400)}${bBefore.length > 400 ? '…' : ''}`);
    const [result] = await changeOn(meng, `device A erases ${c.id}`, [ERASE(c.id)]);
    print(`server: ${serverLine(x, c.id)}`);
    await syncOpts(other.meng, 'device B after the erase');
    const bAfter = await replicaJson(other.factory, c.id);
    print(`device B replica row ${c.id} after the erase: ${bAfter}`);
    const sentence = `The dog ${c.text} home.`;
    const content = [`"${c.text}"`, sentence, `nghĩa của ${c.text}`].filter((piece) => bAfter.includes(piece));
    other.close();
    verdict(bBefore.includes('"type":"lookup"') && bBefore.includes(sentence) && bBefore.includes(`nghĩa của ${c.text}`) && result?.status === 'applied' && bAfter.includes('"type":"lookup.erased"') && content.length === 0,
      `lane 5: device A's erase (${result?.status ?? 'none'}) reaches device B as a tombstone with no content (B's row ${bAfter.includes('"type":"lookup.erased"') ? 'lookup.erased' : 'not a tombstone'}; content left [${content.join(', ')}])`);
    return;
  }

  if (lane === 'crash-between') {
    const cut = await unsentDraft();
    const whole = await unsentDraft();
    await deviceState('two unsent drafts');
    const realAdd = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function cutAdd(this: IDBObjectStore, value: unknown, key?: IDBValidKey): IDBRequest<IDBValidKey> {
      if (this.name !== 'changes') return realAdd.call(this, value, key);
      IDBObjectStore.prototype.add = realAdd;
      const tx = this.transaction;
      const peek = tx.objectStore('drafts').get(cut.id);
      peek.addEventListener('success', () => {
        print(`inside the discard transaction of ${cut.id}: the draft delete ran (draft ${peek.result === undefined ? 'gone' : 'still there'}) and the erase is not queued yet; the device dies here, so the transaction never commits`);
        tx.abort();
      });
      return peek as unknown as IDBRequest<IDBValidKey>;
    };
    const cutResult = await meng.discard(cut.id).then(() => 'returned', (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`);
    IDBObjectStore.prototype.add = realAdd;
    const cutDraft = await draftLine(cut.id);
    const cutErases = await erasesFor(factory, cut.id);
    print(`discard ${cut.id} cut mid-transaction: ${cutResult}; draft ${cutDraft}; erases queued ${cutErases}`);
    runOptions.crashAfter = 'drafts.discard';
    const wholeResult = await Promise.race([meng.discard(whole.id).then(() => 'returned'), steps.crashed.then((label) => `crashed after ${label}`)]);
    opened()?.close();
    const wholeDraft = await draftLine(whole.id);
    const wholeErases = await erasesFor(factory, whole.id);
    print(`discard ${whole.id}, the device dies right after its transaction: ${wholeResult}; draft ${wholeDraft}; erases queued ${wholeErases}`);
    const woke = wake('device A after the crash');
    print('the service worker wakes: a new Meng over the same IndexedDB and secrets');
    await syncOpts(woke.meng, 'after the wake');
    const wholeServer = serverLine(x, whole.id);
    print(`server after the sync: ${whole.id} ${wholeServer}; ${cut.id} ${serverLine(x, cut.id)} (that draft was never discarded, so the sync sent it)`);
    woke.close();
    const neither = cutDraft.startsWith('status=ready') && cutErases === 0;
    const both = wholeDraft === 'none' && wholeErases === 1;
    verdict(cutResult.startsWith('threw') && neither && wholeResult.startsWith('crashed') && both && wholeServer.startsWith('lookup.erased'),
      `lane 6: a crash between the draft delete and the enqueue leaves neither (draft ${cutDraft}, erases ${cutErases}); a crash after the transaction leaves both `
        + `(draft ${wholeDraft}, erases ${wholeErases}), and the erase applies after the wake (server ${wholeServer})`);
    return;
  }

  if (lane === 'page') {
    const here = [freshCapture(), freshCapture(), freshCapture()];
    const there: Capture = { ...freshCapture(), page: OTHER_PAGE };
    for (const c of here) await lookUp(c);
    print(`lookup ${there.id} "${there.text}" is on ${OTHER_PAGE.url}, not on ${PAGE.url}`);
    await lookUp(there);
    print(`server: ${[...here, there].map((c) => `${c.id} ${serverLine(x, c.id)}`).join('; ')}`);
    const found = await meng.history({ cursor: null, limit: 20, hidden: 'exclude', page: PAGE.url ?? '' });
    print(`history page=${PAGE.url}: ${found.items.length} items [${found.items.map((item) => `${item.id} at=${item.at}`).join(', ')}]`);
    for (const path of OFFLINE_PATHS) fakes.set(path, 'offline');
    print(`offline: ${OFFLINE_PATHS.join(', ')} do not leave the device`);
    const results: ChangeOutcome[] = [];
    for (const item of found.items) results.push(...(await changeOn(meng, `erase ${item.id}`, [ERASE(item.id)])));
    const queued = (await Promise.all(here.map((c) => erasesFor(factory, c.id)))).reduce((sum, n) => sum + n, 0);
    print(`queued: ${await countsOf(factory)}; erases for the three lookups ${queued}`);
    fakes.clear();
    await syncOpts(meng, 'back online');
    const marks = await meng.pageMarks(PAGE);
    const left = await meng.history({ cursor: null, limit: 20, hidden: 'exclude', page: PAGE.url ?? '' });
    const otherMarks = await meng.pageMarks(OTHER_PAGE);
    print(`after the sync: pageMarks ${PAGE.url} ${marks.marks.length} marks; history page ${left.items.length} items; pageMarks ${OTHER_PAGE.url} ${otherMarks.marks.length} marks; ${await countsOf(factory)}`);
    print(`server: ${[...here, there].map((c) => `${c.id} ${serverLine(x, c.id)}`).join('; ')}`);
    const sameIds = found.items.length === 3 && here.every((c) => found.items.some((item) => item.id === c.id));
    verdict(sameIds && results.length === 3 && results.every((one) => one.status === 'queued') && queued === 3 && marks.marks.length === 0 && left.items.length === 0
      && otherMarks.marks.length === 1 && here.every((c) => erased(c.id)) && !erased(there.id),
    `lane 7: HistoryQuery.page found the three lookups of the page (${found.items.length} items), three erases queued (${results.map((one) => one.status).join(' ')}; ${queued} in the queue), `
      + `and after the sync the page has no marks (${marks.marks.length}) while the other page keeps its mark (${otherMarks.marks.length})`);
    return;
  }

  if (lane === 'ledger') {
    usePayer('quota');
    const c = freshCapture();
    await lookUp(c);
    await until(() => (ledgerLine(c.id).includes('reserved') ? null : true), 'the ledger row to close');
    const before = ledgerLine(c.id);
    const serverBefore = serverLine(x, c.id);
    print(`saved quota lookup ${c.id}: server ${serverBefore}; ledger ${before}`);
    const [result] = await changeOn(meng, `erase ${c.id}`, [ERASE(c.id)]);
    const after = ledgerLine(c.id);
    print(`erased lookup ${c.id}: server ${serverLine(x, c.id)}; ledger ${after}`);
    verdict(serverBefore.startsWith('lookup rev=') && result?.status === 'applied' && erased(c.id) && before.includes('completed') && after === before,
      `lane 8: after the erase (${result?.status ?? 'none'}, server ${serverLine(x, c.id)}) the ledger row is still there (${before} -> ${after})`);
    return;
  }

  if (lane === 'offline') {
    const c = freshCapture();
    await lookUp(c);
    const serverBefore = serverLine(x, c.id);
    for (const path of OFFLINE_PATHS) fakes.set(path, 'offline');
    print(`offline: ${OFFLINE_PATHS.join(', ')} do not leave the device`);
    const [result] = await changeOn(meng, `erase ${c.id} while offline`, [ERASE(c.id)]);
    const queued = await erasesFor(factory, c.id);
    const whileOffline = serverLine(x, c.id);
    print(`while offline: server ${whileOffline}; ${await countsOf(factory)}; pending() changes ${canon((await meng.pending()).changes)}`);
    fakes.clear();
    print('online again');
    await syncOpts(meng, 'back online');
    const end = serverLine(x, c.id);
    const left = await erasesFor(factory, c.id);
    print(`after the sync: server ${end}; replica ${await replicaLine(factory, c.id)}; ${await countsOf(factory)}`);
    verdict(serverBefore.startsWith('lookup rev=') && result?.status === 'queued' && queued === 1 && whileOffline.startsWith('lookup rev=') && erased(c.id) && left === 0,
      `lane 10: Meng.change returned ${result?.status ?? 'none'} offline (erases queued ${queued}, server ${whileOffline}) and the erase applied at the next sync (server ${end}, erases left ${left})`);
  }
}

type Dump = Awaited<ReturnType<typeof dumpIdbStore>>;
function storeDiff(before: Dump, after: Dump): boolean {
  let only = true;
  for (const name of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const a = before[name] ?? [];
    const b = after[name] ?? [];
    if (name === 'session') {
      const flat = (rows: typeof a): string => JSON.stringify(rows.map(({ key, value }) => ({ key, value: { ...(value as DeviceSession), expired: false } })));
      const flag = (rows: typeof a): string => String((rows[0]?.value as DeviceSession | undefined)?.expired ?? 'no session');
      const same = flat(a) === flat(b);
      print(`  session: ${a.length} -> ${b.length} rows, expired ${flag(a)} -> ${flag(b)}, every other field ${same ? 'unchanged' : 'CHANGED'}`);
      only &&= same;
    } else {
      const same = JSON.stringify(a) === JSON.stringify(b);
      print(`  ${name}: ${a.length} -> ${b.length} rows, ${same ? 'unchanged' : 'CHANGED'}`);
      only &&= same;
    }
  }
  return only;
}

async function lateAnswer(on: Meng, x: string, g1: string): Promise<void> {
  const held = holdNext('/oauth/token', 'response', false);
  const syncing = on.sync().then((done) => `pulled=${done.pulled} pushed=${done.pushed} reachable=${done.reachable}`, (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`);
  await held.reached;
  print(`a sync exchanges the old grant ${g1}; the server's answer is held on the network`);
  usePayer('quota');
  const refused = await lookUp(freshCapture(), {}, on);
  const expiredRow = await sessionRow();
  print(`after a second exchange of the old grant: session ${await sessionLine()}; secrets ${await secretsLine()}`);
  usePayer('byok');
  const signing = signInAs(flags.as, 'X again', on);
  const g2 = await untilAsync(async () => {
    const row = await sessionRow();
    return row !== null && row.grant !== null && row.grant !== g1 && !row.expired ? row.grant : null;
  }, 'the new sign-in');
  await deviceState('X signed in again; the old answer is still held');
  held.release();
  const heldSync = await syncing;
  print(`the held sync returned ${heldSync}`);
  await signing;
  const session = await sessionRow();
  const { grant } = await auth.secrets.read();
  print(`exchanges in the order their answers reached the device: ${exchanges.join(' ')}`);
  await deviceState('after the late answer');
  const late = exchanges.at(-1) ?? 'none';
  verdict(refused?.error?.code === 'session_expired' && expiredRow?.expired === true && g2 !== null && exchanges.length >= 2 && late === 'session_expired' && grant?.id === g2 && grant.user === x
    && session?.grant === g2 && !session.expired && heldSync === 'pulled=0 pushed=0 reachable=true',
  `lane 8: a late ${late} for the old grant leaves the new grant's secret (secrets grant ${grant === null ? 'none' : grant.id === g2 ? 'the new grant' : 'another grant'}) `
    + `and the session unmarked (session grant ${session?.grant === g2 ? 'the new grant' : session?.grant ?? 'none'} expired=${session?.expired ?? 'none'}), `
    + `and the held sync stops at it (${heldSync})`);
}

async function expiredScenario(srv: TestServer): Promise<void> {
  const lane = expiredLane[0] ?? null;
  let snapshot: string | null = null;
  let lostOnServer = false;
  if (lane === 'old-backup') {
    const other = secondDevice();
    if (!(await signedIn(other.meng, 'device B'))) {
      verdict(false, 'lane 9: device B could not sign in');
      return;
    }
    other.close();
    snapshot = srv.snapshot();
    print('server: a backup taken now holds the account and the grant of device B, and nothing device A does next');
  }
  const x = await signInAs(flags.as, 'X');
  if (x === null) {
    verdict(false, 'X could not sign in');
    return;
  }
  const g1 = auth.held.grant!.id;
  const saved = freshCapture();
  await lookUp(saved);
  print(`saved lookup ${saved.id}: server ${serverLine(x, saved.id)}; replica ${await replicaLine(factory, saved.id)}`);
  fakes.set('/v1/drafts', 'offline');
  fakes.set('/v1/changes', 'offline');
  const pending = freshCapture();
  await lookUp(pending);
  const withChange = lane !== 'sign-out-pending';
  if (withChange) await changeOn(meng, `hide ${saved.id} while POST /v1/changes does not leave`, [{ kind: 'lookup.hidden', lookupId: saved.id, hidden: true }]);
  fakes.clear();
  const marksBefore = await meng.pageMarks(PAGE);
  await deviceState(`signed in: one saved lookup, one unsent draft${withChange ? ', one queued change' : ''}`);
  opened()?.close();
  print('device A sleeps: its Meng is dropped, so no access token stays in memory');
  if (lane === 'no-secret') {
    auth.held.grant = null;
    print('the secrets record lost the grant (chrome.storage.local holds no secret); the server still holds the grant');
  } else if (snapshot !== null) {
    srv.restore(snapshot);
    lostOnServer = [saved.id, pending.id].every((id) => serverLine(x, id) === 'missing');
    print(`server: restored to the backup taken before X's grant ${g1}; ${saved.id} ${serverLine(x, saved.id)}, ${pending.id} ${serverLine(x, pending.id)}`);
  } else {
    srv.store.write((tx) => tx.accounts.revokeGrant(g1, Date.now() as Timestamp));
    print(`server: revoked X's grant ${g1}`);
  }
  const before = await dumpIdbStore(factory);
  const woke = wake('device A after the wake');
  print('the service worker wakes: a new Meng over the same IndexedDB and secrets, with no access token in memory');
  if (lane === 'late-answer') {
    await lateAnswer(woke.meng, x, g1);
    woke.close();
    return;
  }
  if (lane === 'no-secret') await woke.meng.pageMarks(PAGE);
  else await syncOpts(woke.meng, 'the first sync after the wake');
  const after = await dumpIdbStore(factory);
  print('device dump before the wake -> after it, store by store:');
  const onlyExpired = storeDiff(before, after);
  const session = await sessionRow();
  const summary = await woke.meng.pending();
  print(`pending(): session ${summary.session}, drafts ${canon(summary.drafts)}, changes ${canon(summary.changes)}; exchanges ${exchanges.join(' ') || 'none'}`);
  await deviceState('after the wake');
  const marked = session?.user === x && session.expired && onlyExpired;
  const expiredBy = lane === 'no-secret' ? 'the wake with no secret' : `the exchange (${exchanges.at(-1) ?? 'none'})`;
  const markText = `the session carries expired after ${expiredBy} (session ${session === null ? 'none' : `${who(session.user)} expired=${session.expired}`}), every other row unchanged: ${onlyExpired ? 'yes' : 'no'}`;
  const byExchange = lane === 'no-secret' || exchanges.at(-1) === 'session_expired';

  const byokAfter = async (): Promise<{ ok: boolean; text: string }> => {
    usePayer('byok');
    const c = freshCapture();
    const pushes = toMeng('/v1/drafts').length;
    const settled = await lookUp(c, {}, woke.meng);
    const draft = await draftLine(c.id);
    const sentPushes = toMeng('/v1/drafts').length - pushes;
    print(`after the BYOK lookup: draft ${draft}; POST /v1/drafts sent ${sentPushes}`);
    const item = settled?.item;
    return {
      ok: item?.at === 'device' && item.draft === 'ready' && item.answer !== null && draft.startsWith(`status=ready owner=${x}`) && sentPushes === 0,
      text: `the BYOK lookup settles as a waiting draft (settled at=${item?.at ?? 'none'} draft=${item?.at === 'device' ? item.draft : 'none'} result=${item === undefined ? 'none' : resultOf(item)}; POST /v1/drafts sent ${sentPushes})`,
    };
  };
  const quotaAfter = async (): Promise<{ ok: boolean; text: string }> => {
    usePayer('quota');
    const from = sent.length;
    const logged = srv.requests.length;
    const calls = srv.providerCalls();
    const settled = await lookUp(freshCapture(), {}, woke.meng);
    const left = sentSince(from);
    const seen = srv.requests.slice(logged);
    print(`during the quota lookup: requests that left the device for meng: ${requestLog(left)}; the server's request log: ${seen.join(', ') || 'none'}; provider calls on the server ${srv.providerCalls() - calls}`);
    return {
      ok: settled?.error?.code === 'session_expired' && left.length === 0 && seen.length === 0,
      text: `the quota lookup fails with ${settled?.error?.code ?? 'none'} and the server logs no request (left the device ${left.length}, server log ${seen.length})`,
    };
  };

  if (lane === null) {
    const byok = await byokAfter();
    const quota = await quotaAfter();
    verdict(marked && byExchange, `lane 1: ${markText}`);
    verdict(byExchange && byok.ok && quota.ok, `expired: the exchange answers ${exchanges.at(-1) ?? 'none'}, then ${byok.text}, then ${quota.text}`);
  } else if (lane === 'marks') {
    const marks = await woke.meng.pageMarks(PAGE);
    const ids = (view: typeof marks): string => view.marks.map((mark) => `${mark.lookupId} pending=${mark.pending}`).join(', ');
    print(`pageMarks before the grant ended: ${marksBefore.marks.length} [${ids(marksBefore)}]; after: ${marks.marks.length} [${ids(marks)}]`);
    verdict(marked && byExchange && marksBefore.marks.length === 2 && ids(marks) === ids(marksBefore),
      `lane 2: every mark still shows on the expired session (${marksBefore.marks.length} -> ${marks.marks.length} marks, same ids: ${ids(marks) === ids(marksBefore) ? 'yes' : 'no'}; ${markText})`);
  } else if (lane === 'byok-draft') {
    const byok = await byokAfter();
    verdict(marked && byExchange && byok.ok, `lane 3: ${byok.text}; ${markText}`);
  } else if (lane === 'quota-refused') {
    const quota = await quotaAfter();
    verdict(marked && byExchange && quota.ok, `lane 4: ${quota.text}; ${markText}`);
  } else if (lane === 'same-account' || lane === 'old-backup') {
    const again = await signInAs(flags.as, 'X again', woke.meng);
    await syncOpts(woke.meng, 'the next sync');
    if (lane === 'old-backup') await syncOpts(woke.meng, 'once more');
    await deviceState('after the same account signed in again');
    const end = await sessionRow();
    const pendingSaved = lookupIn(x, pending.id) !== undefined;
    const hidden = lookupIn(x, saved.id)?.hidden === true;
    const counts = await countsOf(factory);
    const empty = counts === 'drafts [] changes [] local []';
    print(`server: ${saved.id} ${serverLine(x, saved.id)}; ${pending.id} ${serverLine(x, pending.id)}; device ${counts}`);
    const same = await replicaVsVault('device A', factory, x);
    const resumed = again === x && end?.user === x && !end.expired && pendingSaved && hidden && empty;
    if (lane === 'same-account') {
      verdict(marked && byExchange && resumed && same, `lane 5: after the same account signed in again (${again === x ? 'same user' : 'another user'}), the pending draft and change went out at the next sync `
        + `(draft ${pendingSaved ? 'saved' : 'missing'}, hide ${hidden ? 'applied' : 'missing'}, device ${counts}); session expired=${end?.expired ?? 'none'}`);
    } else {
      verdict(lostOnServer && marked && byExchange && resumed && same, `lane 9: the restore lost both lookups on the server (${lostOnServer ? 'yes' : 'no'}); the device marks expired and deletes nothing (${markText}); after the same account signs in again every row is back on the server `
        + `(${saved.id} ${serverLine(x, saved.id)}, ${pending.id} ${serverLine(x, pending.id)}, device ${counts}; replica equals vault: ${same ? 'yes' : 'no'})`);
    }
  } else if (lane === 'other-account') {
    const held = JSON.stringify(await dumpIdbStore(factory));
    auth.as = otherName;
    const refused = await woke.meng.account.signIn().then((done) => done.status, (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`);
    print(`Y signIn as ${otherName}: ${refused}`);
    const unchanged = JSON.stringify(await dumpIdbStore(factory)) === held;
    print(`device data unchanged by Y's sign-in: ${unchanged ? 'yes' : 'NO'}`);
    const first = await callSignOut('X', null, woke.meng);
    const last = first.startsWith('leftovers') && thenChoice !== null ? await callSignOut('X again', thenChoice, woke.meng) : first;
    const y = await signInAs(otherName, 'Y after X signed out', woke.meng);
    await deviceState('after Y signed in');
    verdict(marked && refused === 'refused' && unchanged && last === 'signed_out' && y !== null && y !== x,
      `lane 6: Y's sign-in is refused while X's expired session is on the device (${refused}, device unchanged: ${unchanged ? 'yes' : 'no'}); `
        + `X signs out (${first}${last === first ? '' : `, then ${thenChoice ?? 'none'}: ${last}`}), and then Y signs in (${y === null ? 'refused' : 'signed_in'})`);
  } else if (lane === 'no-secret') {
    verdict(marked && summary.session === 'expired', `lane 7: waking with a session and no secret, ${markText}; pending().session ${summary.session}`);
  } else if (lane === 'sign-out-pending') {
    const held = JSON.stringify(await dumpIdbStore(factory));
    const first = await callSignOut('X', null, woke.meng);
    const unchanged = JSON.stringify(await dumpIdbStore(factory)) === held;
    print(`device data unchanged by the first signOut: ${unchanged ? 'yes' : 'NO'}`);
    const last = first.startsWith('leftovers') && thenChoice !== null ? await callSignOut('X again', thenChoice, woke.meng) : first;
    await deviceState('at the end');
    verdict(marked && byExchange && first === 'leftovers drafts=1 changes=0' && unchanged && (thenChoice === null || last === 'signed_out'),
      `lane 10: sign-out on the expired session with one pending draft asks keep or discard (${first}; device unchanged: ${unchanged ? 'yes' : 'no'}); then ${thenChoice ?? 'none'}: ${last}`);
  }
  woke.close();
}

if (scenario === 'byok-guest') {
  await lookUp(first);
} else if (scenario === 'quota-guest') {
  const words = [flags.text, ...WORDS.filter((word) => word !== flags.text)].slice(0, Math.max(lookups, reply === 'new-key' ? 2 : 1));
  for (const [n, word] of words.entries()) {
    if (reply === 'new-key' && n === 1 && server !== null) {
      server.rotateKey();
      print('rotated the server signing key: every guest token issued so far is refused');
    }
    const settled = await lookUp(capture(word));
    if (settled === null) break;
  }
} else if (scenario === 'discard-late') {
  target = first;
  const settled = await lookUp(first, discardHooks);
  if (!discarded) expectThat(false, `the discard never ran: no step main:${discardAt}`);
  else if (settled !== null) expectThat(settled.error?.code === 'not_found', `the discarded lookup settles with not_found (error=${settled.error?.code ?? 'none'})`);
} else if (scenario === 'discard-replay') {
  await lookUp(first);
  const second = { ...first, id: newLookupId((T0 + made++) as Timestamp) };
  target = second;
  const settled = await lookUp(second, discardHooks);
  if (!discarded) expectThat(false, `the discard never ran: no step main:${discardAt} in the second lookup`);
  else if (settled !== null) expectThat(settled.item.id === second.id && settled.error?.code === 'not_found', `the discarded second lookup settles as itself with not_found, not as a replay (recalled=${settled.recalled ?? 'none'} error=${settled.error?.code ?? 'none'})`);
} else if (scenario === 'marks') {
  await lookUp(first);
  await lookUp(capture(flags.text === 'walked' ? 'slept' : 'walked'));
} else if (scenario === 'recall') {
  const once = await lookUp(first);
  const providerCalls = provider.requests.length;
  const asked = toMeng('/v1/lookups').length;
  const twice = await lookUp({ ...first, id: newLookupId((T0 + made++) as Timestamp) });
  if (once !== null && twice !== null) {
    expectThat(twice.recalled === 'replay' && twice.item.id === once.item.id, `the second lookup replays the first (recalled=${twice.recalled ?? 'none'})`);
    expectThat(provider.requests.length === providerCalls && toMeng('/v1/lookups').length === asked, `no second AI call (${provider.requests.length - providerCalls} more to the provider, ${toMeng('/v1/lookups').length - asked} more to Meng)`);
  }
} else if (scenario === 'usage-lost') {
  for (const word of [flags.text, ...WORDS.filter((word) => word !== flags.text)].slice(0, 3)) await lookUp(capture(word));
  print(`usage rows ${await usageRows()} before the sync`);
  server?.front('/v1/usage', 'html-502');
  print('POST /v1/usage now answers 502 with an HTML body');
  await sync(meng, 'while usage fails');
  print(`usage rows ${await usageRows()} after the failed sync`);
  server?.front('/v1/usage', 'live');
  await sync(meng, 'again, with usage live');
  print(`server counted ${byokLookupsToday()} guest BYOK lookups today; POST /v1/usage reached the server ${server?.reached.filter((line) => line === 'POST /v1/usage').length ?? 0} times`);
} else if (scenario === 'sign-in') {
  for (const word of [flags.text, ...WORDS.filter((word) => word !== flags.text)].slice(0, guestDrafts)) await lookUp(capture(word));
  if (flags['old-replica']) {
    const old = capture('swam');
    const lookup: Lookup = { ...old, answer: null, aiError: null, receipt: null, reusedFrom: null, committedAt: T0, rev: 7 as Lookup['rev'], hidden: false, mode: 'word', lemma: 'swim' as Extract<Lookup, { mode: 'word' }>['lemma'] };
    await seedReplica([{ type: 'lookup', value: lookup }], factory);
    print(`seeded an old replica with no session: lookup ${old.id} "swam"`);
  }
  print(`before sign-in: session ${await sessionLine()}, draft owners [${(await ownersOf()).join(' ')}], usage rows ${await usageRows()}, replica lookups ${await replicaRows()}`);
  let second: TestServer | null = null;
  if (flags['switch-during']) {
    const port = await freePort();
    second = inProcessServer({ origin: `http://127.0.0.1:${port}`, port });
    const { server: http } = await listen(second.app, port, '127.0.0.1');
    atExit(() => { http.closeAllConnections(); http.close(); });
    const elsewhere = second.origin;
    auth.whileOpen = async () => {
      prefs = { ...prefs, backendUrl: elsewhere };
      await meng.switchBackend();
      print(`while the sign-in window is open: backendUrl is now ${elsewhere} (a second server, listening), and switchBackend ran`);
    };
  }
  const signInAs = async (label: string): Promise<string> => {
    const result = await Promise.race([
      meng.account.signIn().then((done) => done.status, (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`),
      steps.crashed.then(() => 'crashed'),
    ]);
    print(`signIn ${label}: ${result}`);
    return result;
  };
  const noticesBefore = notices.length;
  let result: string;
  if (flags.running) {
    let signed = 'never ran';
    const running = capture('cooked');
    await lookUp(running, { section: async () => { signed = await signInAs(`as ${auth.as} while lookup ${running.id} streams`); } });
    result = signed;
  } else result = await signInAs(`as ${auth.as}`);
  if (result !== 'crashed') {
    print(`after sign-in: session ${await sessionLine()}`);
    print(`after sign-in: secrets ${await secretsLine()}`);
    const owners = await ownersOf();
    print(`after sign-in: draft owners [${owners.join(' ')}], guest drafts ${owners.filter((owner) => owner === 'guest').length}, usage rows ${await usageRows()}, replica lookups ${await replicaRows()}`);
    const history = await meng.history({ cursor: null, limit: 20, hidden: 'exclude' });
    print(`after sign-in: history ${history.items.length} items${history.items.map((item) => `\n  ${describe(item)}`).join('')}`);
    const marks = await meng.pageMarks(PAGE);
    print(`after sign-in: pageMarks ${marks.marks.length} marks${marks.marks.map((mark) => `\n  ${mark.lookupId} "${mark.text}" pending=${mark.pending} meaning=${mark.meaning === null ? 'none' : `"${mark.meaning}"`}`).join('')}`);
    print(`after sign-in: onChange since signIn was called: ${notices.slice(noticesBefore).join(' | ') || 'none'}`);
    print(`requests to meng since the start: pulls ${toMeng('/v1/sync').length}`);
  }
  if (flags['then-as'] !== undefined && result === 'signed_in') {
    const before = JSON.stringify(await dumpIdbStore(factory));
    const held = await secretsLine();
    auth.as = flags['then-as'];
    await signInAs(`again, as ${auth.as}`);
    print(`device data unchanged by the second sign-in: ${JSON.stringify(await dumpIdbStore(factory)) === before ? 'yes' : 'NO'}; secrets unchanged: ${(await secretsLine()) === held ? 'yes' : 'NO'}`);
    print(`  revoke requests ${toMeng('/oauth/revoke').length} [${toMeng('/oauth/revoke').map((entry) => entry.outcome).join(' ')}]`);
  }
  if (second !== null) print(`second server access log: ${second.requests.length} requests${second.requests.map((line) => `\n  ${line}`).join('')}`);
} else if (scenario === 'byok-signed-in') {
  const wordAt = (n: number): string => [flags.text, ...WORDS.filter((word) => word !== flags.text)][n] ?? `word${n}`;
  const guests = Array.from({ length: guestDrafts }, (_, n) => capture(wordAt(n)));
  for (const c of guests) await lookUp(c);
  print(`before sign-in: draft owners [${(await ownersOf()).join(' ')}]`);
  const signed = await Promise.race([
    meng.account.signIn().then((done) => done.status, (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`),
    steps.crashed.then(() => 'crashed'),
  ]);
  print(`signIn as ${auth.as}: ${signed}`);
  const mine = Array.from({ length: lookups }, (_, n) => capture(wordAt(guestDrafts + n)));
  if (signed === 'signed_in') {
    const user = auth.held.grant?.user;
    const quota = user === undefined ? undefined : server?.store.write((tx) => tx.accounts.account(user))?.quota;
    if (flags.reserved && mine[0] !== undefined && quota !== undefined) {
      server?.store.write((tx) => tx.ledger.insert({
        lookupId: mine[0]!.id, at: Date.now() as Timestamp, day: new Date().toISOString().slice(0, 10), principal: { kind: 'user', quota },
        receipt: { payer: 'personal_quota', provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: null },
        contract: 'word@1' as LedgerEntry['contract'], outcome: 'reserved', units: 1,
      }));
      print(`wrote a reserved ledger row for ${mine[0]!.id}: a quota lookup for that id is running on the server`);
    }
    for (const c of mine) {
      const settled = await lookUp(c);
      if (settled === null) break;
      print(`after the send right after the lookup: draft ${await draftState(c.id)}`);
    }
    const marksLine = async (): Promise<string> => (await meng.pageMarks(PAGE)).marks.map((mark) => `${mark.lookupId} pending=${mark.pending} meaning=${mark.meaning === null ? 'none' : `"${mark.meaning}"`}`).join(', ') || 'none';
    if (mine.length > 0) print(`pageMarks before any sync: ${await marksLine()}`);
    for (let round = 1; ; round++) {
      const last = draftsReplies.length === 0;
      await sync(meng, `round ${round}`);
      if (mine[0] !== undefined) print(`  draft ${mine[0].id} ${await draftState(mine[0].id)}`);
      if (last) break;
    }
    if (flags.resend && mine[0] !== undefined) {
      const before = draftsPushes;
      await meng.resend(mine[0].id);
      print(`resend ${mine[0].id}: ${draftsPushes - before} pushes, draft ${await draftState(mine[0].id)}`);
    }
    if (flags.replayed && mine[0] !== undefined) {
      const other = newFactory();
      const otherAuth = fakeAuthDriver({ fetch: (input, init) => globalThis.fetch(input, init), as: auth.as });
      const offPrefs: DevicePrefs = { ...prefs, aiForWords: false };
      const second = device({
        factory: other, steps: freeRun(), prefs: () => offPrefs, key: KEY, adapter: anthropicAt(provider.url), dictionary, auth: otherAuth,
        fetch: (input, init) => globalThis.fetch(input, init), version: flags['client-version'],
      });
      print(`second device: signIn as ${otherAuth.as}: ${(await second.meng.account.signIn()).status}, AI for words off`);
      const empty = { ...mine[0], id: newLookupId((T0 + made++) as Timestamp) };
      const settled = await collectSettled(second.meng, empty);
      print(`second device: lookup ${empty.id} at the same place settled ${describe(settled)}`);
      print(`second device: drafts ${((await dumpIdbStore(other)).drafts ?? []).length}, pageMarks ${(await second.meng.pageMarks(PAGE)).marks.map((mark) => `${mark.lookupId} pending=${mark.pending} meaning=${mark.meaning === null ? 'none' : `"${mark.meaning}"`}`).join(', ') || 'none'}`);
      second.opened()?.close();
    }
  }
  if (signed === 'crashed') {
    opened()?.close();
    print(`crashed after ${await steps.crashed}: a new Meng on the same device and secrets syncs`);
    const again = device({
      factory, steps: freeRun(), prefs: () => prefs, key: KEY, adapter: anthropicAt(provider.url), dictionary, auth, config,
      fetch: (input, init) => globalThis.fetch(input, init), version: flags['client-version'],
    });
    await sync(again.meng, 'on a new Meng after the crash');
    again.opened()?.close();
  }
  const saved = vaultLookups();
  const ids = saved.map((lookup) => lookup.id);
  const sentIds = [...guests, ...mine].map((c) => c.id);
  print(`vault lookups ${ids.length}, distinct ${new Set(ids).size}, each sent draft once: ${sentIds.every((id) => ids.filter((one) => one === id).length === 1) ? 'yes' : 'no'}, saved in id order: ${ids.every((id, n) => n === 0 || ids[n - 1]! < id) ? 'yes' : 'no'}`);
  for (const lookup of saved.slice(0, 5)) {
    const row = server?.store.write((tx) => tx.ledger.entry(lookup.id));
    print(`  ${lookup.id} receipt=${lookup.receipt?.payer ?? 'none'} ledger=${row === null || row === undefined ? 'none' : `${row.receipt.payer} units=${row.units} ${row.outcome}`}`);
  }
  print(`byok ledger rows today: ${server?.store.read.usage(new Date().toISOString().slice(0, 10)).filter((row) => row.payer === 'byok').map((row) => `${row.model}=${row.lookups}`).join(' ') || 'none'}`);
  print(`drafts pushes ${draftsPushes}; requests to meng carrying the device key anywhere (URL, header, body): ${sent.filter((entry) => entry.url.origin === backend && entry.leaksKey).length}`);
} else if (scenario === 'quota-signed-in') {
  const signed = await meng.account.signIn().then((done) => done.status, (error: unknown) => `threw: ${error instanceof Error ? error.message : String(error)}`);
  print(`signIn as ${auth.as}: ${signed}`);
  const user = auth.held.grant?.user;
  if (signed !== 'signed_in' || user === undefined || server === null) expectThat(false, 'the sign-in did not finish');
  else {
    if (adoptCount > 0) {
      const vault = createVault(server.store, { owner: user, actor: { kind: 'user', client: 'drive-seed' as ClientId } }, { now: () => Date.now() as Timestamp },
        { quota: null, vaultBytes: 268_435_456, price: () => null, knownModels: new Set() });
      const seeds: LookupDraft[] = Array.from({ length: adoptCount }, (_, n) => ({ capture: capture(`seed${n}`), result: { kind: 'none', aiError: null } }));
      for (let at = 0; at < seeds.length; at += 50) vault.commitDrafts(seeds.slice(at, at + 50));
      print(`wrote ${adoptCount} lookups with no answer into the vault of ${user} on the server; vault lookups now ${server.store.read.changedSince(user, 0 as Lookup['rev'], 25_000).entities.filter((entity) => entity.type === 'lookup').length}`);
      const started = performance.now();
      await sync(meng, `first pull of the ${adoptCount} lookups`);
      print(`  the pull took ${(performance.now() - started).toFixed(0)} ms, ${toMeng('/v1/sync').length} GET /v1/sync requests since the start; replica lookups ${await replicaRows()}`);
    }
    let shared: Capture | null = null;
    if (flags['other-device']) {
      const otherAuth = fakeAuthDriver({ fetch: (input, init) => globalThis.fetch(input, init), as: auth.as });
      const second = device({
        factory: newFactory(), steps: freeRun(), prefs: () => prefs, key: null, adapter: anthropicAt(provider.url), dictionary, auth: otherAuth,
        fetch: (input, init) => globalThis.fetch(input, init), version: flags['client-version'],
      });
      print(`second device: signIn as ${otherAuth.as}: ${(await second.meng.account.signIn()).status}`);
      shared = capture(flags.text);
      print(`second device: lookup ${shared.id} "${shared.text}" settled ${describe(await collectSettled(second.meng, shared))}`);
      second.opened()?.close();
      print(`this device has not synced since: replica lookups ${await replicaRows()}, vault lookups ${vaultLookups().length}`);
    }
    if (flags['expire-access']) {
      server.rotateKey();
      print('rotated the server signing key: the access token this device holds is refused; the grant secret still exchanges');
    }
    const providerBefore = server.providerCalls();
    const refreshesBefore = refreshes;
    const lookupsBefore = toMeng('/v1/lookups').length;
    const words = [flags.text, ...WORDS.filter((word) => word !== flags.text)].slice(0, lookups);
    const mine: Capture[] = [];
    for (const [n, word] of words.entries()) {
      const c = n === 0 && shared !== null ? { ...shared, id: newLookupId((T0 + made++) as Timestamp) } : capture(word);
      mine.push(c);
      const settled = await lookUp(c);
      if (settled === null) break;
      print(`after the lookup: draft ${await draftLine(c.id)}, replica row ${await replicaRow(settled.item.id)}`);
    }
    print(`provider calls on the server during these lookups: ${server.providerCalls() - providerBefore}`);
    print(`token exchanges with the grant secret during these lookups: ${refreshes - refreshesBefore}; lookup requests [${toMeng('/v1/lookups').slice(lookupsBefore).map((entry) => entry.outcome).join(' ')}]`);
    const crashedAt = await Promise.race([steps.crashed, Promise.resolve(null)]);
    const ledgerOf = (c: Capture): string => server.store.write((tx) => tx.ledger.entry(c.id))?.outcome ?? 'none';
    for (let wait = 0; wait < 2000 && mine.some((c) => ledgerOf(c) === 'reserved'); wait++) await new Promise((resolve) => setTimeout(resolve, 1));
    print(`ledger on the server: ${mine.map((c) => `${c.id}=${ledgerOf(c)}`).join(' ')}; vault holds ${mine.filter((c) => vaultLookups().some((lookup) => lookup.id === c.id)).length} of them`);
    let syncing = meng;
    if (crashedAt !== null) {
      opened()?.close();
      print(`crashed after ${crashedAt}: before any sync, draft ${await draftLine(mine.at(-1)!.id)}`);
      syncing = device({
        factory, steps: freeRun(), prefs: () => prefs, key: null, adapter: anthropicAt(provider.url), dictionary, auth, config,
        fetch: (input, init) => globalThis.fetch(input, init), version: flags['client-version'],
      }).meng;
    }
    await sync(syncing, crashedAt === null ? 'after the lookups' : 'on a new Meng after the crash');
    for (const c of mine) print(`  ${c.id}: draft ${await draftLine(c.id)}, replica row ${await replicaRow(c.id)}`);
  }
} else if (SYNC_SCENARIOS.includes(scenario)) {
  await syncScenario();
} else if (scenario === 'restore') {
  await restoreScenario(server!);
} else if (scenario === 'sign-out') {
  await signOutScenario();
} else if (scenario === 'discard') {
  await discardScenario();
} else if (scenario === 'expired') {
  await expiredScenario(server!);
} else {
  await lookUp(first);
  prefs = { ...prefs, ...QUOTA_PREFS, backendUrl: backend };
  print('prefs: BYOK off, so the next lookup goes on the project quota');
  await lookUp(capture(first.text === 'walked' ? 'slept' : 'walked'));
  print(`before switchBackend: guest token ${await tokenHeld()}, usage rows ${await usageRows()}, RemoteConfig ${config.value === null ? 'none' : 'held'}`);
  const elsewhere = `http://127.0.0.1:${await freePort()}`;
  prefs = { ...prefs, backendUrl: elsewhere };
  print(`prefs: backendUrl is now ${elsewhere}`);
  await meng.switchBackend();
  print(`after switchBackend: guest token ${await tokenHeld()}, usage rows ${await usageRows()}, RemoteConfig ${config.value === null ? 'none' : 'held'}, drafts ${((await dumpIdbStore(factory)).drafts ?? []).length}`);
  print(`guest origin after switchBackend: ${(await auth.secrets.read()).origin}`);
}

const crashed = await Promise.race([steps.crashed, Promise.resolve(null)]);
if (crashed !== null) {
  print(`crashed after ${crashed}: the Meng instance is dropped and its connection closed`);
  opened()?.close();
}
if (sweepAfter !== null) {
  if (crashed === null) opened()?.close();
  const before = ((await dumpIdbStore(factory)).drafts ?? []).map(({ value }) => (value as { status: string }).status);
  print(`drafts before the sweep: ${before.join(' ') || 'none'}`);
  const later = (T0 + sweepAfter * 60_000) as Timestamp;
  print(`opened the device again ${sweepAfter} minutes later (clock ${new Date(later).toISOString()}): the start-up sweep closes open drafts older than 15 minutes`);
  const again = deviceOf(later);
  await sync(again.meng, `${sweepAfter} minutes later`);
  again.opened()?.close();
}
const store = await openIdbStore(factory);
print(`reopened the store over the same factory: session ${await sessionLine()}`);
const drafts = (await dumpIdbStore(factory)).drafts ?? [];
print(`drafts ${drafts.length}`);
for (const { key, value } of drafts) print(`  ${describe(await store.reads.item(key as never))} owner=${(value as { owner: string }).owner}`);
const marks = await store.reads.pageMarks(PAGE);
print(`pageMarks ${marks.pageKey} ${marks.marks.length} marks${marks.marks.map((mark) => `\n  ${mark.lookupId} "${mark.text}" pending=${mark.pending} meaning=${mark.meaning === null ? 'none' : `"${mark.meaning}"`}`).join('')}`);
const history = await store.reads.history({ cursor: null, limit: 20, hidden: 'exclude' });
print(`history ${history.items.length} items${history.items.map((item) => `\n  ${describe(item)}`).join('')}`);
print(`onChange ${notices.length} notices: ${notices.join(' | ') || 'none'} (page key ${pageKeyOf(PAGE)})`);
print(`usage rows ${await usageRows()}`);
print(`guest token ${await tokenHeld()}`);
const atMeng = sent.filter((entry) => entry.url.origin === backend);
print(`requests to meng: attempted=${atMeng.length} completed=${atMeng.filter((entry) => /^\d+$/.test(entry.outcome)).length}`);
print(`  token requests ${toMeng('/oauth/token').length} [${toMeng('/oauth/token').map((entry) => entry.outcome).join(' ')}]`);
print(`  lookup requests ${toMeng('/v1/lookups').length} [${toMeng('/v1/lookups').map((entry) => entry.outcome).join(' ')}]`);
print(`  usage requests ${toMeng('/v1/usage').length} [${toMeng('/v1/usage').map((entry) => entry.outcome).join(' ')}]`);
print(`  sign-in requests: authorize ${toMeng('/oauth/authorize').length}, callback ${toMeng('/oauth/idp/google/callback').length}, revoke ${toMeng('/oauth/revoke').length}`);
const toProvider = sent.filter((entry) => entry.url.origin === new URL(provider.url).origin);
print(`requests to the provider: ${toProvider.length}, carrying the device key: ${toProvider.filter((entry) => entry.carriesKey).length}`);
print(`requests elsewhere: ${sent.length - atMeng.length - toProvider.length}`);
print(`dictionary calls ${dictionary.calls}`);
if (quotaSignedIn) {
  const { stored, recomputed, rows } = replicaFingerprint(await dumpIdbStore(factory));
  print(`replica fingerprint over ${rows} rows: stored ${JSON.stringify(stored)}, recomputed from the rows ${JSON.stringify(recomputed)}, equal: ${JSON.stringify(stored?.digests) === JSON.stringify(recomputed.digests) ? 'yes' : 'NO'}`);
}
if (restoreFinal !== null) await restoreFinal();
if (flags.dump) {
  for (const [name, rows] of Object.entries(await dumpIdbStore(factory))) {
    print(`dump ${name} ${rows.length} rows`);
    for (const { key, value } of rows) print(`  ${JSON.stringify(key)} ${JSON.stringify(value)}`);
  }
}
store.close();
for (const { ok, line } of verdicts) expectThat(ok, line);
if (flags['keep-db'] !== undefined && server !== null) {
  server.close();
  copyFileSync(server.file, flags['keep-db']);
  print(`kept the server database at ${flags['keep-db']}`);
}
process.exit(failed ? 1 : 0);
