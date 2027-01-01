import type {
  AppendResult, Capture, Change, ChangeId, ChangeResult, DictionaryEntry, DraftResult, DraftVerdict, Entity, EntityRef, ErrorCode, ExportPage, GrantId, ImportEntity,
  ImportResult, LemmaKey, LibraryReads, LookupDraft, LookupId, LookupKeys, LookupOutcome, Me, MengError, Open, Page, PageRef, ProviderId, PushDraftsResult, Recall, RecallCandidate,
  RemoteConfig, ReportDraft, ReportReceipt, Rev, SentenceDraft, SentenceTranslation, SyncCursor, Timestamp, UsageReport, UserId, VaultHead, WordKey,
} from '@meng/domain';
import { SAY_FEATURE, captureOfSentence, decideRecall, deriveKeys, newChangeId, replacesEntry, sayOf } from '@meng/domain';
import { answerOfWay, parseAnswer } from '@meng/prompt';
import type { ProviderAdapter } from '@meng/providers';
import { explain } from '@meng/providers';
import type { RouteName, Routes } from '@meng/wire';
import { BATCH, buildRequest, chunk, decodeEvents, readResponse } from '@meng/wire';
import type { ChangeNotice, ChangeOutcome, ClientLookupEvent, HistoryItem, HistoryQuery, Kept, LemmaForms, Meng, PageMarks, PageMarksOptions, PendingSummary } from './index.ts';
import { draftItem } from './index.ts';

/** `version` goes in the `Meng-Client` header. `config` is the bundled `RemoteConfig`, used when none is stored and the server does not answer. */
export function createMeng(opts: {
  store: () => Promise<DeviceStore>;
  auth: AuthDriver;
  prefs: PrefsDriver;
  dictionary: DictionaryPort | null;
  providers: Partial<Record<ProviderId, ProviderAdapter>>;
  fetch?: typeof fetch;
  version?: string;
  now?: () => Timestamp;
  config?: RemoteConfig;
}): Meng {
  const listeners: Array<(notice: ChangeNotice) => void> = [];
  const running = new Map<LookupId, boolean>();
  const now = opts.now ?? ((): Timestamp => Date.now() as Timestamp);
  const sweep = (opened: DeviceStore): Promise<void> => opened.drafts.sweep(staleBefore(now()), [...running.keys()]);
  const recover = async (opened: DeviceStore): Promise<void> => {
    const { origin, grant } = await opts.auth.secrets.read();
    const { dropSecret } = await opened.session.recover(grant === null ? null : { user: grant.user, origin, grant: grant.id });
    if (dropSecret && grant !== null) await opts.auth.secrets.clearGrant(grant.id);
  };
  let opening: Promise<DeviceStore> | null = null;
  const store = (): Promise<DeviceStore> => {
    opening ??= (async () => {
      const opened = await opts.store();
      opened.onChange((notice) => { for (const listener of listeners) queueMicrotask(() => listener(notice)); });
      await recover(opened);
      await sweep(opened);
      return opened;
    })().catch((error: unknown) => {
      opening = null;
      throw error;
    });
    return opening;
  };
  const guest = guestOf(opts, store);
  const account = accountOf(opts, guest, store);
  let pushTail: Promise<unknown> = Promise.resolve();
  const push = (counted: boolean, scope: Scope = {}): Promise<SyncResult> => {
    const run = pushTail.then(async () => pushDrafts(await store(), account, guest, counted, scope));
    pushTail = run.catch(() => {});
    return run;
  };
  const config = configOf(opts, guest);
  const deps: LookupDeps = { store, prefs: opts.prefs, dictionary: opts.dictionary, providers: opts.providers, guest, account, push, config };
  let pulledAt: Timestamp | null = null;
  const verdicts = new Map<ChangeId, ChangeResult | null>();
  const steps: SyncSteps = {
    store, guest, account, sweep, push, client: opts.version ?? '',
    pulled: () => { pulledAt = now(); },
    verdict: (result) => { if (verdicts.has(result.id)) verdicts.set(result.id, result); },
  };
  let signingOut: Promise<unknown> = Promise.resolve();
  let syncing: Promise<SyncResult> | null = null;
  let again: Promise<SyncResult> | null = null;
  const run = (): Promise<SyncResult> => {
    if (syncing === null) {
      syncing = syncRound(steps).finally(() => { syncing = null; });
      return syncing;
    }
    again ??= syncing.catch(() => {}).then(() => {
      again = null;
      return run();
    });
    return again;
  };
  const sync = (options?: { maxAge?: number }): Promise<SyncResult> => {
    if (options?.maxAge !== undefined && pulledAt !== null && now() - pulledAt < options.maxAge) return Promise.resolve(IDLE);
    return run();
  };
  /** A route that only an account has. A guest is refused here, so no guest token is asked for. */
  const signedIn = async <R extends RouteName>(route: R, request: Routes[R]['request']): Promise<Routes[R]['response']> => {
    const opened = await store();
    if (await opened.session.current() === null) throw { code: 'unauthenticated', message: 'this device is not signed in' } satisfies MengError;
    return asked(opened, guest, account, route, request, REQUEST_MS);
  };
  const parkedSeq = async (id: ChangeId): Promise<number | null> => (await (await store()).changes.parked()).find((row) => row.change.id === id)?.seq ?? null;
  return {
    lookup: (capture, options) => {
      if (options?.save === false) return detached<ClientLookupEvent>((emit) => showOnly(deps, capture, { force: options.force ?? false, quota: options.payer === 'quota' }, emit));
      running.set(capture.id, false);
      const discarded = (): boolean => running.get(capture.id) === true;
      return detached<ClientLookupEvent>((emit) => lookUp(deps, capture, { force: options?.force ?? false, quota: options?.payer === 'quota' }, discarded, emit).finally(() => running.delete(capture.id)));
    },
    keep: (capture, kept) => keep(deps, capture, kept),
    kept: async (capture) => {
      const keys = deriveKeys(capture);
      const recall = decideRecall(await (await store()).reads.recall(keys), keys, { force: false, aiAvailable: false });
      return recall.kind === 'replay' ? recall.id : null;
    },
    entryOf: async (capture) => dictionaryOf(await store(), opts.dictionary, deriveKeys(capture), false, NOT_SAVED),
    gloss: async (text) => {
      const port = opts.dictionary;
      if (port?.gloss === undefined || text.length > GLOSS_MAX) return null;
      return within(REQUEST_MS, new AbortController(), (signal) => port.gloss!(text, signal)).catch(() => null);
    },
    pageMarks: async (page, options) => (await store()).reads.pageMarks(page, options),
    formsOf: async (lemmas) => (await store()).reads.formsOf(lemmas),
    markDictionary: async (id) => (await store()).reads.markDictionary(id),
    history: async (query) => (await store()).reads.history(bounded(query)),
    discard: async (id) => {
      if (running.has(id)) running.set(id, true);
      await (await store()).drafts.discard(id, eraseOf(id));
    },
    onChange: (listener) => { listeners.push(listener); },
    sync,
    switchBackend: () => guest.move(),
    translate: (draft) => translate(deps, draft),
    report: async (draft) => report(await store(), guest, account, draft),
    withdrawReport: async (id) => { await asked(await store(), guest, account, 'DELETE /v1/reports/{id}', { id }, REQUEST_MS); },
    change: async (bodies) => {
      const opened = await store();
      const at = Date.now() as Timestamp;
      const changes: Change[] = bodies.map((body) => ({ ...body, id: newChangeId(at), at }));
      const enqueued = await opened.changes.enqueue(changes);
      const { owner } = enqueued;
      const drafted = new Set(enqueued.drafted);
      const refused = (change: Change, code: ErrorCode): ChangeOutcome => ({ id: change.id, status: 'rejected', code });
      if (owner === 'guest') {
        return { results: changes.map((change) => (change.kind === 'ignore.rule' ? { id: change.id, status: 'applied' } : refused(change, 'unauthenticated'))), entities: [] };
      }
      for (const change of changes) if (!drafted.has(change.id)) verdicts.set(change.id, null);
      await sync().catch(() => {});
      const results = changes.map((change): ChangeOutcome => {
        if (drafted.has(change.id)) return refused(change, 'not_found');
        const result = verdicts.get(change.id) ?? { id: change.id, status: 'queued' };
        verdicts.delete(change.id);
        return result;
      });
      return { results, entities: [] };
    },
    exportPage: async (cursor) => (await store()).reads.exportPage(cursor, BATCH.page), importEntities: notImplemented, budget: notImplemented, config: config.read,
    heldKey: { status: () => signedIn('GET /v1/held-key', null), send: notImplemented, change: notImplemented, delete: notImplemented },
    group: {
      status: () => signedIn('GET /v1/group', null), create: notImplemented, change: notImplemented, renew: notImplemented, remove: notImplemented, delete: notImplemented,
      join: notImplemented, leave: () => signedIn('POST /v1/group/leave', null), use: notImplemented, invite: notImplemented, report: notImplemented,
    },
    admin: { overview: notImplemented, users: notImplemented, reports: notImplemented, report: notImplemented, reportImage: notImplemented },
    account: {
      me: async () => me(await store(), guest, account), signIn: () => signIn(opts, store, guest, account, sync),
      signOut: (options) => {
        const run = signingOut.then(async () => {
          const result = await signOut(await store(), guest, account, push, steps.verdict, options?.leftover ?? null, recover);
          if (result.status === 'signed_out') pulledAt = null;
          return result;
        });
        signingOut = run.catch(() => {});
        return run;
      },
      delete: notImplemented, grants: notImplemented,
      revokeGrant: notImplemented,
    },
    words: async (query) => (await store()).reads.words(bounded(query)),
    word: async (lemma) => (await store()).reads.word(lemma),
    lookups: async (query) => (await store()).reads.lookups(bounded(query)),
    ignoreRules: async (query) => (await store()).reads.ignoreRules(bounded(query)),
    resend: async (id) => {
      await (await store()).drafts.resend(id);
      await sync();
    },
    parked: async () => (await (await store()).changes.parked()).map(({ change, error }) => ({ change, error })),
    resendChange: async (id) => {
      const seq = await parkedSeq(id);
      if (seq === null) return;
      await (await store()).changes.unpark(seq);
      await sync();
    },
    dropChange: async (id) => {
      const seq = await parkedSeq(id);
      if (seq !== null) await (await store()).changes.drop(seq);
    },
    retryReturns: async () => {
      const opened = await store();
      const session = await opened.session.current();
      if (session === null) return;
      await opened.replica.retry(session.user);
      await sync();
    },
    checkKey: async (provider, apiKey) => {
      const adapter = opts.providers[provider];
      if (adapter === undefined) return 'unreachable';
      return within(REQUEST_MS, new AbortController(), (signal) => adapter.check({ apiKey }, signal)).catch(() => 'unreachable' as const);
    },
    pending: async () => (await store()).reads.pending(),
  };
}

/** Signed in: the account's funds, with its token. A device with no session: the guest's, with the guest token, which this may issue.
 *  An expired session throws 'session_expired' and asks nothing, because the guest token is not this person's. */
const me = (store: DeviceStore, guest: Guest, account: Account): Promise<Me> => asked(store, guest, account, 'GET /v1/me', null, REQUEST_MS);

/** A server that does not serve `POST /v1/reports` yet answers 'not_found' for the route: the device says the server is too old instead. */
async function report(store: DeviceStore, guest: Guest, account: Account, draft: ReportDraft): Promise<ReportReceipt> {
  try {
    return await asked(store, guest, account, 'POST /v1/reports', draft, REPORT_MS);
  } catch (error) {
    if ((error as Partial<MengError> | null)?.code === 'not_found') throw { code: 'server_too_old', message: 'this server takes no reports' } satisfies MengError;
    throw error;
  }
}

/** The server gives up at 25 s, and tells it. */
const TRANSLATE_MS = 29_000;
async function translate(deps: LookupDeps, draft: SentenceDraft): Promise<SentenceTranslation> {
  const moves = deps.guest.moves();
  const prefs = await deps.prefs.read();
  const capture = captureOfSentence(draft, Date.now() as Timestamp);
  const keys: LookupKeys = { ...deriveKeys(capture), mode: 'passage' };
  const explainer = await explainerFor(deps, prefs, keys, false);
  const store = await deps.store();
  if (explainer.kind !== 'byok') {
    if (explainer.kind === 'unusable') throw noAnswer(explainer.code);
    try {
      return await asked(store, deps.guest, deps.account, 'POST /v1/translations', draft, TRANSLATE_MS);
    } catch (error) {
      if ((error as Partial<MengError> | null)?.code === 'not_found') throw { code: 'server_too_old', message: 'this server translates no sentences' } satisfies MengError;
      throw error;
    }
  }
  let whole = false;
  const result = await explained(explainer, capture, keys, () => {}, (_id, complete) => { whole = complete; });
  if (result.kind !== 'explained') throw noAnswer(result.kind === 'none' && result.aiError !== null ? result.aiError : 'provider_unavailable');
  const { provider, model, usage } = result.receipt;
  const used = explainer.keys.find((one) => one.adapter.id === provider && one.model === model);
  if (used !== undefined && prefs.reportUsage && await store.session.current() === null) await deps.guest.push(moves, { provider: used.adapter.id, model, usage });
  if (!whole || result.answer.kind !== 'passage') throw noAnswer('provider_refused');
  return { translation: result.answer.translation, payer: 'byok' };
}

/** One request with the session's token, or with the guest token on a device with no session, renewed once after a `401`. */
async function asked<R extends RouteName>(store: DeviceStore, guest: Guest, account: Account, route: R, request: Routes[R]['request'], ms: number): Promise<Routes[R]['response']> {
  const session = await store.session.current();
  if (session?.expired === true) throw { code: 'session_expired', message: 'the session has expired' } satisfies MengError;
  const ask = async (token: GuestToken): Promise<Reply<R> | 'unauthorized'> => {
    const { method, url, body } = buildRequest(route, token.origin, request);
    let status = 0;
    const reply = await exchange(route, async (signal) => {
      const response = await guest.send(token, { method, url, body }, signal);
      status = response.status;
      return response;
    }, ms);
    return status === 401 ? 'unauthorized' : reply;
  };
  const tokenOf = async (): Promise<GuestToken> => {
    if (session === null) return guest.held().catch((error: unknown) => { throw offlineOr(error); });
    const access = await account.access(session);
    if (access.kind === 'token') return access.token;
    throw { code: access.kind === 'offline' ? 'offline' : access.code, message: 'no access token' } satisfies MengError;
  };
  const first = await tokenOf();
  let reply = await ask(first);
  if (reply === 'unauthorized') {
    if (session === null) reply = await ask(await guest.renew(first).catch((error: unknown) => { throw offlineOr(error); }));
    else {
      account.forget();
      reply = await ask(await tokenOf());
    }
  }
  if (reply === 'unauthorized') throw { code: 'unauthenticated', message: 'the server refused the token' } satisfies MengError;
  if (reply === null) throw { code: 'offline', message: 'the server did not answer' } satisfies MengError;
  if (!reply.ok) throw reply.error;
  return reply.value;
}
const offlineOr = (error: unknown): MengError => ({ code: error instanceof GuestError ? error.code : 'offline', message: 'no guest token' });

const notImplemented = async (): Promise<never> => { throw new Error('not implemented'); };
const bounded = <Q extends { limit: number }>(query: Q): Q => ({ ...query, limit: Math.min(query.limit, BATCH.page) });

function configOf(opts: { auth: AuthDriver; prefs: PrefsDriver; config?: RemoteConfig }, guest: Guest): { read(): Promise<RemoteConfig>; refresh(): Promise<RemoteConfig | null> } {
  let refreshing: Promise<RemoteConfig | null> | null = null;
  const refresh = (): Promise<RemoteConfig | null> => {
    refreshing ??= (async () => {
      const { origin } = await opts.auth.secrets.read();
      const at = origin !== '' ? origin : (await opts.prefs.read()).backendUrl;
      const { method, url, body } = buildRequest('GET /v1/config', at, null);
      const reply = await exchange('GET /v1/config', (signal) => guest.transport(url, { method, body, headers: guest.headers(null), signal }));
      if (reply === null || !reply.ok) return null;
      const now = (await opts.auth.secrets.read()).origin;
      if (!sameOrigin(now !== '' ? now : (await opts.prefs.read()).backendUrl, at)) return null;
      await opts.prefs.config.write(reply.value);
      return reply.value;
    })().finally(() => { refreshing = null; });
    return refreshing;
  };
  return {
    read: async () => {
      const held = await opts.prefs.config.read();
      if (held !== null) {
        refresh().catch(() => {});
        return held;
      }
      const fresh = await refresh().catch(() => null);
      if (fresh !== null) return fresh;
      if (opts.config !== undefined) return opts.config;
      throw { code: 'offline', message: 'no RemoteConfig yet, and the server did not answer' } satisfies MengError;
    },
    refresh,
  };
}
type Config = ReturnType<typeof configOf>;
/** Whether the server says Vietnamese in English and answers without saving. The stored config may be from before the server's update, so a missing feature is
 *  asked about once more: null when it lists the feature, else why the lookup cannot go on. */
async function sayRefused(config: Config): Promise<'server_too_old' | 'offline' | null> {
  const serves = (one: RemoteConfig | null): boolean => one !== null && one.api.features.includes(SAY_FEATURE);
  if (serves(await config.read().catch(() => null))) return null;
  const fresh = await config.refresh().catch(() => null);
  return serves(fresh) ? null : fresh === null ? 'offline' : 'server_too_old';
}
function eraseOf(id: LookupId): Extract<Change, { kind: 'lookup.erase' }> {
  const at = Date.now() as Timestamp;
  return { id: newChangeId(at), at, kind: 'lookup.erase', lookupId: id };
}
const STALE_DRAFT_MS = 15 * 60_000;
const staleBefore = (at: Timestamp): Timestamp => (at - STALE_DRAFT_MS) as Timestamp;
const trimmed = (origin: string): string => origin.replace(/\/+$/, '');
const sameOrigin = (a: string, b: string): boolean => trimmed(a) === trimmed(b);

interface LookupDeps {
  store: () => Promise<DeviceStore>;
  prefs: PrefsDriver;
  dictionary: DictionaryPort | null;
  providers: Partial<Record<ProviderId, ProviderAdapter>>;
  guest: Guest;
  account: Account;
  push(counted: boolean, scope?: Scope): Promise<SyncResult>;
  config: Config;
}
type Explainer =
  | { kind: 'byok'; keys: ByokKey[] }
  | { kind: 'off' }
  | { kind: 'unusable'; code: ErrorCode }
  | { kind: 'quota' };
type Explained =
  | { kind: 'finish'; result: DraftResult; saved: { user: UserId; entities: Entity[] } | null }
  | { kind: 'open'; code: 'offline' | 'in_progress' }
  | { kind: 'server'; user: UserId; verdict: DraftVerdict; entities: Entity[]; shown: LookupId; recalled: 'replay' | 'reuse' };
const finish = (result: DraftResult, saved: { user: UserId; entities: Entity[] } | null = null): Explained => ({ kind: 'finish', result, saved });
const unanswered = (code: Open<ErrorCode> | null): Explained => finish({ kind: 'none', aiError: code });

async function explainerFor(deps: LookupDeps, prefs: DevicePrefs, keys: LookupKeys, quota: boolean): Promise<Explainer> {
  if (keys.mode === 'word' && !prefs.aiForWords) return { kind: 'off' };
  if (prefs.byok.length === 0 || quota) return { kind: 'quota' };
  const usable: ByokKey[] = [];
  for (const choice of prefs.byok) {
    const adapter = deps.providers[choice.provider];
    const apiKey = await deps.prefs.byokKey(choice.id);
    if (adapter !== undefined && apiKey !== null && apiKey !== '') usable.push({ id: choice.id, adapter, apiKey, model: choice.model ?? adapter.defaultModel });
  }
  return usable.length === 0 ? { kind: 'unusable', code: 'key_rejected' } : { kind: 'byok', keys: usable };
}

async function lookUp(deps: LookupDeps, capture: Capture, { force, quota }: { force: boolean; quota: boolean }, discarded: () => boolean, emit: (event: ClientLookupEvent) => void): Promise<void> {
  const moves = deps.guest.moves();
  const store = await deps.store();
  const prefs = await deps.prefs.read();
  const keys = deriveKeys(capture);
  const explainer = await explainerFor(deps, prefs, keys, quota);
  let aim = (_id: LookupId | null): void => {};
  const aimed = new Promise<LookupId | null>((resolve) => { aim = resolve; });
  const dictionary = dictionaryOf(store, deps.dictionary, keys, force, aimed).then((entry) => emit({ type: 'dictionary', entry }));
  dictionary.catch(() => {});

  const recall = decideRecall(await store.reads.recall(keys), keys, { force, aiAvailable: explainer.kind === 'byok' || explainer.kind === 'quota' });
  if (recall.kind === 'replay') {
    const item = await store.reads.item(recall.id);
    if (item !== null) {
      aim(recall.id);
      await dictionary;
      if (!discarded()) {
        emit({ type: 'settled', item, recalled: 'replay', error: item.answer === null && explainer.kind === 'unusable' ? noAnswer(explainer.code) : null });
        return;
      }
    }
  }
  const refused = sayOf(capture) === null || recall.kind === 'reuse' ? null : await sayRefused(deps.config);
  if (refused !== null) {
    await dictionary;
    emit(unsaved(capture, keys, unanswered(refused), null));
    return;
  }
  const owner = discarded() ? null : await store.drafts.open(capture);
  aim(owner === null ? null : capture.id);
  if (owner === null || discarded()) {
    if (owner !== null) await store.drafts.discard(capture.id, eraseOf(capture.id));
    const none: DraftResult = { kind: 'none', aiError: null };
    await dictionary;
    emit({ type: 'settled', item: draftItem({ capture, result: none }, keys.mode, 'ready', null), recalled: null, error: errorOf(null, finish(none)) });
    return;
  }
  const question: Question = { owner, capture, keys, recall, explainer, prefs, moves, ask: { capture, force } };
  const { outcome, answeredBy } = await answered(deps, store, question, emit);
  if (outcome.kind === 'finish') {
    await store.drafts.finish(capture.id, outcome.result);
    if (outcome.saved !== null && !discarded()) await store.replica.adopt(outcome.saved.user, outcome.saved.entities, 'lookup');
  } else if (outcome.kind === 'server') await store.drafts.settle(outcome.user, { verdicts: [outcome.verdict], entities: outcome.entities });
  await reportUsage(deps, question, outcome);
  await dictionary;
  let item = await store.reads.item(outcome.kind === 'server' ? outcome.shown : capture.id);
  if (item !== null && discarded()) {
    await store.drafts.discard(capture.id, eraseOf(capture.id));
    item = null;
  }
  const held = outcome.kind === 'finish' ? draftItem({ capture, result: outcome.result }, keys.mode, 'ready', null)
    : draftItem({ capture, result: { kind: 'none', aiError: null } }, keys.mode, 'open', null);
  emit({
    type: 'settled', item: item ?? held, recalled: recall.kind === 'reuse' ? 'reuse' : outcome.kind === 'server' ? outcome.recalled : null, error: errorOf(item, outcome),
    ...(answeredBy === null ? {} : { key: answeredBy }),
  });
  if (outcome.kind === 'finish' && item !== null) await deps.push(false).catch(() => {});
}

interface Question {
  owner: Owner; capture: Capture; keys: LookupKeys; recall: Recall; explainer: Explainer; prefs: DevicePrefs; moves: ReturnType<Guest['moves']>;
  ask: Routes['POST /v1/lookups']['request'];
}
/** The answer of an older lookup of the word in this sentence, or of whoever explains. `answeredBy`: the id of the saved key that did. */
async function answered(
  deps: LookupDeps, store: DeviceStore, { owner, capture, keys, recall, explainer, ask }: Question, emit: (event: ClientLookupEvent) => void,
): Promise<{ outcome: Explained; answeredBy: string | null }> {
  let answeredBy: string | null = null;
  const outcome: Explained = recall.kind === 'reuse' ? finish({ kind: 'reused', from: recall.from, answer: recall.answer })
    : explainer.kind === 'byok' ? finish(await explained(explainer, capture, keys, emit, (id) => { answeredBy = id; }))
    : explainer.kind === 'quota' ? (owner === 'guest' ? await quotaExplained(deps.guest, ask, emit) : await accountExplained(deps, store, owner, ask, emit))
    : unanswered(explainer.kind === 'unusable' ? explainer.code : null);
  return { outcome, answeredBy };
}
/** Tells the server what a guest's own key used. It comes after the answer is saved, so a device that stops here loses the report and not the answer. */
async function reportUsage({ guest }: LookupDeps, { owner, explainer, prefs, moves }: Question, outcome: Explained): Promise<void> {
  if (owner !== 'guest' || outcome.kind !== 'finish' || outcome.result.kind !== 'explained' || explainer.kind !== 'byok' || !prefs.reportUsage) return;
  const { provider, model, usage } = outcome.result.receipt;
  const used = explainer.keys.find((one) => one.adapter.id === provider && one.model === model);
  if (used !== undefined) await guest.push(moves, { provider: used.adapter.id, model, usage });
}

const NOT_SAVED: Promise<LookupId | null> = Promise.resolve(null);
/** The last event of a lookup that leaves nothing on the device. */
function unsaved(capture: Capture, keys: LookupKeys, outcome: Explained, answeredBy: string | null): Extract<ClientLookupEvent, { type: 'settled' }> {
  const result: DraftResult = outcome.kind === 'finish' ? outcome.result : { kind: 'none', aiError: null };
  const item = draftItem({ capture, result }, keys.mode, outcome.kind === 'finish' ? 'ready' : 'open', null);
  return { type: 'settled', item, recalled: result.kind === 'reused' ? 'reuse' : null, error: errorOf(item, outcome), ...(answeredBy === null ? {} : { key: answeredBy }) };
}
/** A lookup that is only shown: no draft, no dictionary entry and nothing in the vault, here or on the server. A lookup the device already has answers it. */
async function showOnly(deps: LookupDeps, capture: Capture, { force, quota }: { force: boolean; quota: boolean }, emit: (event: ClientLookupEvent) => void): Promise<void> {
  const moves = deps.guest.moves();
  const store = await deps.store();
  const prefs = await deps.prefs.read();
  const keys = deriveKeys(capture);
  const explainer = await explainerFor(deps, prefs, keys, quota);
  const dictionary = dictionaryOf(store, deps.dictionary, keys, force, NOT_SAVED).then((entry) => emit({ type: 'dictionary', entry }));
  dictionary.catch(() => {});
  const recall = decideRecall(await store.reads.recall(keys), keys, { force, aiAvailable: explainer.kind === 'byok' || explainer.kind === 'quota' });
  const replayed = recall.kind === 'replay' ? await store.reads.item(recall.id) : null;
  if (replayed !== null) {
    await dictionary;
    emit({ type: 'settled', item: replayed, recalled: 'replay', error: null });
    return;
  }
  const refused = recall.kind === 'reuse' || (explainer.kind !== 'quota' && sayOf(capture) === null) ? null : await sayRefused(deps.config);
  const session = await store.session.current();
  const question: Question = { owner: session?.user ?? 'guest', capture, keys, recall, explainer, prefs, moves, ask: { capture, force, save: false } };
  const { outcome, answeredBy } = refused !== null ? { outcome: unanswered(refused), answeredBy: null } : await answered(deps, store, question, emit);
  await reportUsage(deps, question, outcome);
  await dictionary;
  emit(unsaved(capture, keys, outcome, answeredBy));
}

/** Keeps a word that Meng only showed, as a lookup of its own with the answer it was shown with. */
async function keep(deps: LookupDeps, capture: Capture, kept: Kept): Promise<void> {
  const store = await deps.store();
  const answer = 'way' in kept ? answerOfWay(kept.way) : kept.answer;
  await store.drafts.open(capture);
  await store.drafts.finish(capture.id, answer === null ? { kind: 'none', aiError: null } : { kind: 'reused', from: kept.from, answer });
  await dictionaryOf(store, deps.dictionary, deriveKeys(capture), false, Promise.resolve(capture.id));
  await deps.push(false).catch(() => {});
}

const REQUEST_MS = 10_000;
/** The longest Vietnamese text the dictionary's translator is asked about: it takes the text in an address. */
const GLOSS_MAX = 600;
/** A report may carry up to 20 MB of images over a slow line. */
const REPORT_MS = 120_000;
const STREAM_IDLE_MS = 30_000;

async function within<T>(ms: number, cut: AbortController, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      cut.abort();
      reject(new Error(`no answer within ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([run(cut.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** Tries each key in the user's order. A key that fails before the provider streamed any text hands the lookup to the next one,
 *  with a `fallback` event. A key that fails after text arrived ends the lookup, so one answer never mixes two providers and is never paid twice.
 *  The key that ends the lookup with an error emits `fallback` with `to` null, so the popup can offer the Meng quota. It never switches by itself.
 *  When every key failed before any text and one of them was refused, the lookup ends as `key_rejected` whatever the last key said: the reader has
 *  a key to fix, and a busy last key (429) must not hide that behind "Meng is having trouble". */
async function explained(explainer: Extract<Explainer, { kind: 'byok' }>, capture: Capture, keys: LookupKeys, emit: (event: ClientLookupEvent) => void, answered: (id: string, complete: boolean) => void): Promise<DraftResult> {
  let failed: DraftResult = { kind: 'none', aiError: 'provider_unavailable' };
  let refused = false;
  for (const [index, key] of explainer.keys.entries()) {
    const attempt = await explainedWith(key, capture, keys, emit);
    if (attempt.kind === 'answered') {
      answered(key.id, attempt.complete);
      return attempt.result;
    }
    failed = attempt.result;
    const code = attempt.result.kind === 'none' ? attempt.result.aiError : null;
    if (code === 'key_rejected') refused = true;
    const spent = attempt.spent ? { spent: true as const } : {};
    const next = explainer.keys[index + 1];
    if (attempt.kind === 'streamed' || next === undefined) {
      emit({ type: 'fallback', from: key.adapter.id, to: null, code, key: key.id, ...spent });
      return attempt.kind === 'silent' && refused ? { kind: 'none', aiError: 'key_rejected' } : failed;
    }
    emit({ type: 'fallback', from: key.adapter.id, to: next.adapter.id, code, key: key.id, ...spent });
  }
  return failed;
}

/** `spent`: the vendor said the key's account has no money or limit left. `complete`: the answer was not cut for length. */
type Attempt = { kind: 'answered'; result: DraftResult; spent: boolean; complete: boolean } | { kind: 'streamed' | 'silent'; result: DraftResult; spent: boolean };
async function explainedWith(key: ByokKey, capture: Capture, keys: LookupKeys, emit: (event: ClientLookupEvent) => void): Promise<Attempt> {
  const { adapter, apiKey, model } = key;
  const idle = new AbortController();
  let streamed = false;
  const watched: ProviderAdapter = {
    ...adapter,
    async *stream(request, credentials, signal) {
      const events = adapter.stream(request, credentials, signal)[Symbol.asyncIterator]();
      for (;;) {
        const next = await within(STREAM_IDLE_MS, idle, () => events.next());
        if (next.done === true) return;
        if (next.value.type === 'text') streamed = true;
        yield next.value;
      }
    },
  };
  const failed = (aiError: Open<ErrorCode>, spent = false): Attempt => ({ kind: streamed ? 'streamed' : 'silent', result: { kind: 'none', aiError }, spent });
  for await (const event of explain({ adapter: watched, apiKey, model, capture, keys, signal: idle.signal })) {
    if (event.type === 'section') emit({ type: 'section', key: event.key, label: event.label, append: event.append });
    else if (event.type === 'end') {
      const { raw, contract, usage, stop } = event;
      return { kind: 'answered', spent: false, complete: stop === 'complete', result: { kind: 'explained', raw, contract, answer: parseAnswer(raw, contract), receipt: { payer: 'byok', provider: adapter.id, model, usage, costMicroUsd: adapter.costMicroUsd(model, usage) } } };
    } else return failed(idle.signal.aborted ? 'offline' : event.code, event.spent === true);
  }
  return failed('provider_unavailable');
}

interface GuestToken { origin: string; token: string }
interface Guest {
  held(): Promise<GuestToken>;
  renew(failed: GuestToken): Promise<GuestToken>;
  send(token: GuestToken, request: { method: string; url: string; body: string | null }, signal: AbortSignal): Promise<Response>;
  moves(): number;
  move(): Promise<void>;
  push(since: number, report: UsageReport): Promise<void>;
  take(token: GuestToken, limit: number): Promise<UsageReport[]>;
  signedIn(origin: string, grant: NonNullable<DeviceSecrets['grant']>): Promise<void>;
  signedOut(): Promise<void>;
  headers(token: string | null): Record<string, string>;
  transport: typeof fetch;
}
class GuestError extends Error {
  readonly code: Open<ErrorCode>;
  constructor(code: Open<ErrorCode>) {
    super(`no guest token: ${code}`);
    this.code = code;
  }
}
type Reply<R extends RouteName> = { ok: true; value: Routes[R]['response'] } | { ok: false; error: MengError } | null;
async function exchange<R extends RouteName>(route: R, run: (signal: AbortSignal) => Promise<Response>, ms = REQUEST_MS): Promise<Reply<R>> {
  try {
    return await within(ms, new AbortController(), async (signal) => {
      const response = await run(signal);
      return readResponse(route, response.status, await response.text());
    });
  } catch {
    return null;
  }
}

function guestOf(opts: { auth: AuthDriver; prefs: PrefsDriver; fetch?: typeof fetch; version?: string }, store: () => Promise<DeviceStore>): Guest {
  const transport = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  let tail: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task);
    tail = run.catch(() => {});
    return run;
  };
  let moves = 0;
  const headers = (token: string | null): Record<string, string> => ({
    'content-type': 'application/json',
    ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    ...(opts.version === undefined ? {} : { 'meng-client': `extension/${opts.version}` }),
  });
  const issuing = new Map<string, Promise<GuestToken>>();
  const issue = (origin: string): Promise<GuestToken> => {
    const known = issuing.get(origin);
    if (known !== undefined) return known;
    const asking = (async () => {
      const { method, url, body } = buildRequest('POST /oauth/token', origin, { grant_type: 'urn:meng:grant:guest' });
      const reply = await exchange('POST /oauth/token', (signal) => transport(url, { method, body, headers: headers(null), signal }));
      if (reply === null) throw new GuestError('offline');
      if (!reply.ok) throw new GuestError(reply.error.code === 'rate_limited' ? 'guest_grant_limited' : reply.error.code);
      const token = reply.value.access_token;
      await inTurn(async () => {
        const { origin: recorded, grant } = await opts.auth.secrets.read();
        if (grant === null && (recorded === '' || sameOrigin(recorded, origin))) await opts.auth.secrets.write({ origin, guestToken: token });
      });
      return { origin, token };
    })().finally(() => issuing.delete(origin));
    issuing.set(origin, asking);
    return asking;
  };
  return {
    async held() {
      const secrets = await opts.auth.secrets.read();
      if (secrets.guestToken !== null) return { origin: secrets.origin, token: secrets.guestToken };
      return issue(secrets.origin !== '' ? secrets.origin : (await opts.prefs.read()).backendUrl);
    },
    async renew(failed) {
      const secrets = await opts.auth.secrets.read();
      if (secrets.guestToken !== null && secrets.guestToken !== failed.token && sameOrigin(secrets.origin, failed.origin)) return { origin: secrets.origin, token: secrets.guestToken };
      return issue(failed.origin);
    },
    send: (token, { method, url, body }, signal) => transport(url, { method, body, headers: headers(token.token), signal }),
    moves: () => moves,
    move: () => inTurn(async () => {
      const [secrets, { backendUrl }] = await Promise.all([opts.auth.secrets.read(), opts.prefs.read()]);
      if (secrets.grant !== null || sameOrigin(secrets.origin, backendUrl)) return;
      // Crash order: the new origin is written last, so a crash before it leaves the old origin and the next call starts over.
      await (await store()).usage.clear();
      await opts.prefs.config.write(null);
      await opts.auth.secrets.write({ origin: backendUrl, guestToken: null });
      moves++;
    }),
    push: (since, report) => inTurn(async () => {
      if (moves !== since) return;
      // Crash order: the origin is written before the report, so a report never sits in the queue without the origin it belongs to.
      if ((await opts.auth.secrets.read()).origin === '') await opts.auth.secrets.write({ origin: (await opts.prefs.read()).backendUrl });
      await (await store()).usage.push(report);
    }),
    take: (token, limit) => inTurn(async () => (sameOrigin((await opts.auth.secrets.read()).origin, token.origin) ? (await store()).usage.take(limit) : [])),
    signedIn: (origin, grant) => inTurn(async () => {
      const recorded = (await opts.auth.secrets.read()).origin;
      if (recorded !== '' && !sameOrigin(recorded, origin)) await opts.prefs.config.write(null);
      await opts.auth.secrets.write({ origin, grant, guestToken: null });
    }),
    signedOut: () => inTurn(() => opts.auth.secrets.write({ guestToken: null })),
    headers, transport,
  };
}

async function quotaExplained(guest: Guest, asking: Question['ask'], emit: (event: ClientLookupEvent) => void): Promise<Explained> {
  const tokenOr = async (get: () => Promise<GuestToken>): Promise<GuestToken | Explained> => {
    try {
      return await get();
    } catch (error) {
      return unanswered(error instanceof GuestError ? error.code : 'offline');
    }
  };
  const first = await tokenOr(() => guest.held());
  if ('kind' in first) return first;
  const once = await askServer(guest, first, asking, emit);
  if (once.kind !== 'unauthorized') return once.kind === 'done' ? guestOutcome(once.outcome) : once;
  const fresh = await tokenOr(() => guest.renew(first));
  if ('kind' in fresh) return fresh;
  const twice = await askServer(guest, fresh, asking, emit);
  return twice.kind === 'unauthorized' ? unanswered('unauthenticated') : twice.kind === 'done' ? guestOutcome(twice.outcome) : twice;
}

async function accountExplained(deps: LookupDeps, store: DeviceStore, user: UserId, asking: Question['ask'], emit: (event: ClientLookupEvent) => void): Promise<Explained> {
  const session = await store.session.current();
  if (session?.user !== user) return unanswered('unauthenticated');
  if (session.expired) return unanswered('session_expired');
  const ask = async (): Promise<Asked> => {
    const access = await deps.account.access(session);
    if (access.kind === 'offline') return unanswered('offline');
    if (access.kind === 'refused') return unanswered(access.code);
    return askServer(deps.guest, access.token, asking, emit);
  };
  let asked = await ask();
  if (asked.kind === 'unauthorized') {
    deps.account.forget();
    asked = await ask();
  }
  if (asked.kind === 'unauthorized') return unanswered('unauthenticated');
  return asked.kind === 'done' ? accountOutcome(asked.outcome, user, asking.capture.id) : asked;
}

type Asked = Explained | { kind: 'done'; outcome: LookupOutcome } | { kind: 'unauthorized' };

async function askServer(guest: Guest, token: GuestToken, asking: Question['ask'], emit: (event: ClientLookupEvent) => void): Promise<Asked> {
  const cut = new AbortController();
  const offline: Explained = { kind: 'open', code: 'offline' };
  const request = buildRequest('POST /v1/lookups', token.origin, asking);
  let response: Response;
  try {
    response = await within(REQUEST_MS, cut, (signal) => guest.send(token, request, signal));
  } catch {
    return offline;
  }
  if (response.ok && response.body !== null && (response.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
    try {
      for await (const event of decodeEvents(chunksOf(response.body, cut))) {
        if (event.type === 'section') emit({ type: 'section', key: event.key, label: event.label, append: event.append });
        else return { kind: 'done', outcome: event.outcome };
      }
    } catch {
    }
    return offline;
  }
  let reply: Reply<'POST /v1/lookups'>;
  try {
    reply = readResponse('POST /v1/lookups', response.status, await within(REQUEST_MS, cut, () => response.text()));
  } catch {
    reply = null;
  }
  if (reply === null || reply.ok) return offline;
  if (response.status === 401) return { kind: 'unauthorized' };
  return reply.error.code === 'in_progress' ? { kind: 'open', code: 'in_progress' } : unanswered(reply.error.code);
}

function guestOutcome(outcome: LookupOutcome): Explained {
  switch (outcome.kind) {
    case 'answered': return finish(outcome.explained);
    case 'unanswered': return unanswered(outcome.error.code);
    case 'reused':
    case 'replayed': return unanswered(null);
  }
}

function accountOutcome(outcome: LookupOutcome, user: UserId, id: LookupId): Explained {
  const saved = (entities: Entity[] | null) => (entities === null ? null : { user, entities });
  switch (outcome.kind) {
    case 'answered': return finish(outcome.explained, saved(outcome.entities));
    case 'unanswered': return finish({ kind: 'none', aiError: outcome.error.code }, saved(outcome.entities));
    case 'reused': return { kind: 'server', user, verdict: { id, status: 'saved' }, entities: outcome.entities, shown: id, recalled: 'reuse' };
    case 'replayed': return { kind: 'server', user, verdict: { id, status: 'replayed', by: outcome.by }, entities: outcome.entities, shown: outcome.by, recalled: 'replay' };
  }
}

async function* chunksOf(body: ReadableStream<Uint8Array>, cut: AbortController): AsyncIterable<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const next = await within(STREAM_IDLE_MS, cut, () => reader.read());
      if (next.done) return;
      yield next.value;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

interface SyncResult { pulled: number; pushed: number; reachable: boolean }
const IDLE: SyncResult = { pulled: 0, pushed: 0, reachable: true };
interface SyncSteps {
  store: () => Promise<DeviceStore>;
  guest: Guest;
  account: Account;
  sweep: (opened: DeviceStore) => Promise<void>;
  push: (counted: boolean, scope?: Scope) => Promise<SyncResult>;
  client: string;
  pulled: () => void;
  verdict: (result: ChangeResult) => void;
}
async function syncRound({ store, guest, account, sweep, push, client, pulled: onPulled, verdict }: SyncSteps): Promise<SyncResult> {
  const opened = await store();
  await sweep(opened);
  const session = await opened.session.current();
  if (session !== null) {
    const pulled = await pullReplica(opened, account, guest, session, client);
    if (pulled.kind === 'stop') return { pulled: pulled.count, pushed: 0, reachable: true };
    const settled = pulled.kind === 'pulled';
    const counted = settled || pulled.kind === 'reached';
    if (settled) onPulled();
    const scope = { user: session.user };
    const drafts = await push(counted, scope);
    const local = await pushLocal(opened, account, guest, counted, scope);
    const changes = settled ? await sendChanges(opened, account, guest, verdict, scope) : IDLE;
    return {
      pulled: pulled.count, pushed: drafts.pushed + changes.pushed,
      reachable: pulled.kind !== 'offline' && drafts.reachable && local.reachable && changes.reachable,
    };
  }
  if (!(await opened.usage.queued())) return IDLE;
  let token: GuestToken;
  try {
    token = await guest.held();
  } catch (error) {
    return { pulled: 0, pushed: 0, reachable: error instanceof GuestError && error.code !== 'offline' };
  }
  let pushed = 0;
  for (;;) {
    const entries = await guest.take(token, BATCH.usage);
    if (entries.length === 0) return { pulled: 0, pushed, reachable: true };
    const request = buildRequest('POST /v1/usage', token.origin, { entries });
    const reply = await exchange('POST /v1/usage', (signal) => guest.send(token, request, signal));
    if (reply === null) return { pulled: 0, pushed, reachable: false };
    if (!reply.ok) {
      if (reply.error.code === 'unauthenticated') await guest.renew(token).catch(() => {});
      return { pulled: 0, pushed, reachable: true };
    }
    pushed += entries.length;
  }
}

type Pulled = { kind: 'pulled' | 'reached' | 'stop' | 'offline' | 'failed'; count: number };
async function pullReplica(store: DeviceStore, account: Account, guest: Guest, session: DeviceSession, client: string): Promise<Pulled> {
  if (session.expired || session.leaving) return { kind: 'failed', count: 0 };
  const before = await store.replica.state(session.user);
  if (before === null) return { kind: 'stop', count: 0 };
  const pulled = await pullPages(store, account, guest, session, before.cursor);
  if (pulled.kind !== 'pulled') return pulled;
  const verdict = await store.replica.compare(session.user, before.highestRev, pulled.head, client);
  switch (verdict) {
    case 'stop': return { kind: 'stop', count: pulled.count };
    case 'equal': return { kind: 'pulled', count: pulled.count };
    case 'again': {
      const again = await pullPages(store, account, guest, session, null);
      if (again.kind !== 'pulled') return { kind: again.kind, count: pulled.count + again.count };
      const returned = await returnRows(store, account, guest, session);
      if (returned !== 'pulled') return { kind: returned, count: pulled.count + again.count };
      return { kind: await recheck(store, account, guest, session, client), count: pulled.count + again.count };
    }
    case 'offer': {
      const returned = await returnRows(store, account, guest, session);
      if (returned !== 'pulled') return { kind: returned, count: pulled.count };
      return { kind: await recheck(store, account, guest, session, client), count: pulled.count };
    }
  }
}

async function recheck(store: DeviceStore, account: Account, guest: Guest, session: DeviceSession, client: string): Promise<'pulled' | 'reached' | 'stop'> {
  const state = await store.replica.state(session.user);
  if (state === null) return 'stop';
  const pulled = await pullPages(store, account, guest, session, state.cursor);
  if (pulled.kind === 'stop') return 'stop';
  if (pulled.kind !== 'pulled') return 'reached';
  const verdict = await store.replica.compare(session.user, state.highestRev, pulled.head, client);
  return verdict === 'equal' ? 'pulled' : verdict === 'stop' ? 'stop' : 'reached';
}

const expiredBy = (access: Access): boolean => access.kind === 'refused' && access.code === 'session_expired';
async function pullPages(
  store: DeviceStore, account: Account, guest: Guest, session: DeviceSession, from: SyncCursor | null,
): Promise<{ kind: 'pulled'; head: VaultHead; count: number } | { kind: 'stop' | 'offline' | 'failed'; count: number }> {
  let cursor = from;
  let count = 0;
  let renewed = false;
  for (;;) {
    const access = await account.access(session);
    if (expiredBy(access)) return { kind: 'stop', count };
    if (access.kind !== 'token') return { kind: access.kind === 'offline' ? 'offline' : 'failed', count };
    const request = buildRequest('GET /v1/sync', access.token.origin, { cursor, limit: BATCH.page });
    const reply = await exchange('GET /v1/sync', (signal) => guest.send(access.token, request, signal));
    if (reply === null) return { kind: 'offline', count };
    if (!reply.ok) {
      if (reply.error.code !== 'unauthenticated' || renewed) return { kind: 'failed', count };
      account.forget();
      renewed = true;
      continue;
    }
    const page = reply.value;
    if (!(await store.replica.adopt(session.user, page.entities, { cursor: page.cursor }))) return { kind: 'stop', count };
    count += page.entities.length;
    cursor = page.cursor;
    if (page.more) continue;
    if (page.head === null) return { kind: 'failed', count };
    return { kind: 'pulled', head: page.head, count };
  }
}

async function returnRows(store: DeviceStore, account: Account, guest: Guest, session: DeviceSession): Promise<'pulled' | 'reached' | 'stop'> {
  const { user } = session;
  const offered = new Set<string>();
  for (;;) {
    const rows = await store.replica.unconfirmed(user, BATCH.entities);
    if (rows === null) return 'stop';
    const fresh = rows.filter((row) => !offered.has(JSON.stringify(row.ref)));
    if (fresh.length === 0) return rows.length === 0 ? 'pulled' : 'reached';
    for (const row of fresh) offered.add(JSON.stringify(row.ref));
    const granted = await account.access(session);
    if (expiredBy(granted)) return 'stop';
    if (granted.kind !== 'token') return 'reached';
    const sent = await sendBatches(account, guest, granted.token, 'POST /v1/vault/import', chunk(fresh, BATCH.entities), (batch) => ({ entities: batch.map((row) => row.entity) }), {
      async settle(batch, result) {
        await store.replica.confirm(user, batch.map((row) => row.ref), result);
        return true;
      },
      async strike(row, code) {
        await store.replica.strike(user, row.ref, code);
        return true;
      },
    });
    if (!sent.done) return 'reached';
  }
}

interface Account {
  access(session: DeviceSession): Promise<Access>;
  remember(origin: string, grant: GrantId, token: string, expiresIn: number | null): void;
  forget(): void;
  release(grant: GrantId | null): Promise<void>;
}
type Access = { kind: 'token'; token: GuestToken } | { kind: 'offline' } | { kind: 'refused'; code: Open<ErrorCode> };
const ACCESS_MARGIN_MS = 30_000;
function accountOf(opts: { auth: AuthDriver }, guest: Guest, store: () => Promise<DeviceStore>): Account {
  let held: { origin: string; grant: GrantId; token: string; until: number } | null = null;
  const remember = (origin: string, grant: GrantId, token: string, expiresIn: number | null): void => {
    held = { origin, grant, token, until: expiresIn === null ? Number.POSITIVE_INFINITY : Date.now() + expiresIn * 1000 - ACCESS_MARGIN_MS };
  };
  const kept = (origin: string, grant: GrantId): string | null =>
    (held !== null && held.grant === grant && sameOrigin(held.origin, origin) && held.until > Date.now() ? held.token : null);
  const refresh = (origin: string, secret: string): Promise<Reply<'POST /oauth/token'>> => {
    const { method, url, body } = buildRequest('POST /oauth/token', origin, { grant_type: 'refresh_token', refresh_token: secret });
    return exchange('POST /oauth/token', (signal) => guest.transport(url, { method, body, headers: guest.headers(null), signal }));
  };
  return {
    async access(session) {
      const { origin, grant } = await opts.auth.secrets.read();
      if (grant === null || grant.user !== session.user || !sameOrigin(origin, session.origin)) return { kind: 'refused', code: 'unauthenticated' };
      const token = kept(origin, grant.id);
      if (token !== null) return { kind: 'token', token: { origin, token } };
      const reply = await refresh(origin, grant.secret);
      if (reply === null) return { kind: 'offline' };
      if (!reply.ok) {
        if (reply.error.code === 'session_expired') {
          await (await store()).session.expire(session.user, grant.id);
          await opts.auth.secrets.clearGrant(grant.id);
        }
        return { kind: 'refused', code: reply.error.code };
      }
      remember(origin, grant.id, reply.value.access_token, reply.value.expires_in);
      return { kind: 'token', token: { origin, token: reply.value.access_token } };
    },
    remember,
    forget: () => { held = null; },
    async release(grant) {
      const { origin, grant: stored } = await opts.auth.secrets.read();
      if (grant === null || stored?.id !== grant) return;
      let token = kept(origin, grant);
      if (token === null) {
        const reply = await refresh(origin, stored.secret);
        token = reply?.ok === true ? reply.value.access_token : null;
      }
      if (held?.grant === grant) held = null;
      if (token !== null) {
        const revoke = buildRequest('POST /oauth/revoke', origin, null);
        await exchange('POST /oauth/revoke', (signal) => guest.transport(revoke.url, { method: revoke.method, body: revoke.body, headers: guest.headers(token), signal }));
      }
      await opts.auth.secrets.clearGrant(grant);
    },
  };
}

interface Scope { user?: UserId; final?: boolean }
async function sendingAs(store: DeviceStore, { user, final = false }: Scope): Promise<DeviceSession | null> {
  const session = await store.session.current();
  if (session === null || session.expired || session.leaving !== final || (user !== undefined && session.user !== user)) return null;
  return session;
}

async function pushDrafts(store: DeviceStore, account: Account, guest: Guest, counted: boolean, scope: Scope = {}): Promise<SyncResult> {
  const session = await sendingAs(store, scope);
  if (session === null) return IDLE;
  const { user } = session;
  const final = scope.final === true;
  if (!final) {
    const replica = await store.replica.state(user);
    if (replica === null || replica.owing) return IDLE;
  }
  const held = await store.drafts.ready(user, final, BATCH.page);
  if (held.length === 0) return IDLE;
  const granted = await account.access(session);
  if (granted.kind === 'offline') return { ...IDLE, reachable: false };
  if (granted.kind === 'refused') return IDLE;
  let pushed = 0;
  const sent = await sendBatches(account, guest, granted.token, 'POST /v1/drafts', chunk(held.map((row) => row.draft), BATCH.drafts), (drafts) => ({ drafts }), {
    async settle(_, result) {
      await store.drafts.settle(user, result);
      pushed += result.verdicts.filter((verdict) => verdict.status !== 'in_progress').length;
      return true;
    },
    async strike(draft, code) {
      if (counted) await store.drafts.strike(draft.capture.id, code);
      return true;
    },
  });
  return { pulled: 0, pushed, reachable: sent.reachable };
}

async function pushLocal(store: DeviceStore, account: Account, guest: Guest, counted: boolean, scope: Scope = {}): Promise<SyncResult> {
  const session = await sendingAs(store, scope);
  if (session === null) return IDLE;
  const { user } = session;
  const held = await store.local.unsent(user, BATCH.entities);
  if (held.length === 0) return IDLE;
  const granted = await account.access(session);
  if (granted.kind === 'offline') return { ...IDLE, reachable: false };
  if (granted.kind === 'refused') return IDLE;
  let pushed = 0;
  const sent = await sendBatches(account, guest, granted.token, 'POST /v1/vault/import', chunk(held, BATCH.entities), (entities) => ({ entities }), {
    async settle(entities, result) {
      for (const { index } of result.rejected) {
        const entity = entities[index];
        if (entity?.type === 'dictionary' || entity?.type === 'ignore') await store.local.strike(entity);
      }
      if (!(await store.replica.adopt(user, result.entities))) return false;
      pushed += entities.length - result.rejected.length;
      return true;
    },
    async strike(entity) {
      if (counted && (entity.type === 'dictionary' || entity.type === 'ignore')) await store.local.strike(entity);
      return true;
    },
  });
  return { pulled: 0, pushed, reachable: sent.reachable };
}

async function sendChanges(store: DeviceStore, account: Account, guest: Guest, verdict: (result: ChangeResult) => void, scope: Scope = {}): Promise<SyncResult> {
  const session = await sendingAs(store, scope);
  if (session === null) return IDLE;
  const final = scope.final === true;
  const { user } = session;
  let after = 0;
  let pushed = 0;
  for (;;) {
    const held = (await store.changes.next(user, final, BATCH.changes)).filter((row) => row.seq > after);
    const last = held.at(-1);
    if (last === undefined) return { pulled: 0, pushed, reachable: true };
    after = last.seq;
    const granted = await account.access(session);
    if (granted.kind === 'offline') return { pulled: 0, pushed, reachable: false };
    if (granted.kind === 'refused') return { pulled: 0, pushed, reachable: true };
    const sent = await sendBatches(account, guest, granted.token, 'POST /v1/changes', chunk(held, BATCH.changes), (rows) => ({ changes: rows.map((row) => row.change) }), {
      async settle(rows, result) {
        await store.changes.settle(user, rows.map((row) => row.seq), result);
        for (const one of result.results) verdict(one);
        pushed += result.results.filter((one) => one.status === 'applied').length;
        return true;
      },
      async strike(row, code) {
        if (!final) await store.changes.strike(row.seq, code);
        return false;
      },
    });
    if (!sent.done) return { pulled: 0, pushed, reachable: sent.reachable };
  }
}

const NOT_COUNTED = new Set([401, 426, 429, 503]);
type Sent<R extends RouteName> = { kind: 'reply'; value: Routes[R]['response'] } | { kind: 'stopped'; status: number | null } | { kind: 'failed'; code: Open<ErrorCode> };
async function post<R extends RouteName>(guest: Guest, access: GuestToken, route: R, body: Routes[R]['request']): Promise<Sent<R>> {
  const request = buildRequest(route, access.origin, body);
  let answer: { status: number; reply: Reply<R> };
  try {
    answer = await within(REQUEST_MS, new AbortController(), async (signal) => {
      const response = await guest.send(access, request, signal);
      return { status: response.status, reply: readResponse(route, response.status, await response.text()) };
    });
  } catch {
    return { kind: 'stopped', status: null };
  }
  const { status, reply } = answer;
  if (NOT_COUNTED.has(status)) return { kind: 'stopped', status };
  if (reply?.ok === true) return { kind: 'reply', value: reply.value };
  return { kind: 'failed', code: reply === null ? 'internal' : reply.error.code };
}
async function sendBatches<T, R extends RouteName>(
  account: Account, guest: Guest, access: GuestToken, route: R, batches: T[][], body: (items: T[]) => Routes[R]['request'],
  on: { settle(items: T[], value: Routes[R]['response']): Promise<boolean>; strike(item: T, code: Open<ErrorCode>): Promise<boolean> },
): Promise<{ done: boolean; reachable: boolean }> {
  let reachable = true;
  const send = async (items: T[]): Promise<boolean> => {
    const sent = await post(guest, access, route, body(items));
    switch (sent.kind) {
      case 'reply': return on.settle(items, sent.value);
      case 'stopped':
        if (sent.status === 401) account.forget();
        reachable = sent.status !== null;
        return false;
      case 'failed': {
        const [only] = items;
        if (items.length === 1 && only !== undefined) return on.strike(only, sent.code);
        for (const one of items) if (!(await send([one]))) return false;
        return true;
      }
    }
  };
  for (const batch of batches) if (!(await send(batch))) return { done: false, reachable };
  return { done: true, reachable };
}

async function signIn(opts: { auth: AuthDriver; prefs: PrefsDriver }, store: () => Promise<DeviceStore>, guest: Guest, account: Account, sync: () => Promise<SyncResult>): Promise<{ status: 'signed_in' } | { status: 'refused' }> {
  const origin = trimmed((await opts.prefs.read()).backendUrl);
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const { code } = await opts.auth.authorize(`${origin}/oauth/authorize?${new URLSearchParams({ client: 'extension', code_challenge: challenge, code_challenge_method: 'S256' })}`);
  const token = buildRequest('POST /oauth/token', origin, { grant_type: 'authorization_code', code, code_verifier: verifier });
  const reply = await exchange('POST /oauth/token', (signal) => guest.transport(token.url, { method: token.method, body: token.body, headers: guest.headers(null), signal }));
  if (reply === null) throw { code: 'offline', message: 'sign-in failed: offline' } satisfies MengError;
  if (!reply.ok) throw reply.error;
  const { access_token: access, expires_in: expiresIn, refresh_token: secret, user, grant } = reply.value;
  if (secret === null || user === null || grant === null) throw new Error('sign-in failed: the token response carries no grant');
  if (!(await (await store()).session.signIn(user, origin, grant))) {
    const revoke = buildRequest('POST /oauth/revoke', origin, null);
    await exchange('POST /oauth/revoke', (signal) => guest.transport(revoke.url, { method: revoke.method, body: revoke.body, headers: guest.headers(access), signal }));
    return { status: 'refused' };
  }
  await guest.signedIn(origin, { id: grant, user, secret });
  account.remember(origin, grant, access, expiresIn);
  await sync().catch(() => {});
  return { status: 'signed_in' };
}
async function signOut(
  store: DeviceStore, guest: Guest, account: Account, push: (counted: boolean, scope: Scope) => Promise<SyncResult>, verdict: (result: ChangeResult) => void,
  leftover: 'keep' | 'discard' | null, recover: (store: DeviceStore) => Promise<void>,
): Promise<{ status: 'signed_out' } | { status: 'leftovers'; drafts: number; changes: number }> {
  const left = await store.session.beginSignOut();
  if (left === null) {
    if ((await store.session.current()) === null) return { status: 'signed_out' };
    throw new Error('sign-out failed: another sign-out is running');
  }
  const scope = { user: left.user, final: true };
  await push(false, scope).catch(() => IDLE);
  await sendChanges(store, account, guest, verdict, scope).catch(() => IDLE);
  let ended: Awaited<ReturnType<DeviceStore['session']['endSignOut']>>;
  try {
    ended = await store.session.endSignOut(left.user, leftover);
  } catch (error) {
    await recover(store).catch(() => {});
    throw error;
  }
  if (!ended.done) return { status: 'leftovers', drafts: ended.drafts, changes: ended.changes };
  await account.release(left.grant);
  await guest.signedOut();
  return { status: 'signed_out' };
}
const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function dictionaryOf(
  store: DeviceStore, port: DictionaryPort | null, keys: LookupKeys, force: boolean, aimed: Promise<LookupId | null>,
): Promise<Omit<DictionaryEntry, 'rev'> | null> {
  if (keys.mode !== 'word') return null;
  const held = await store.local.dictionary(keys.wordKey);
  if ((held !== null && !force) || port === null) return held;
  let fetched: Omit<DictionaryEntry, 'rev'> | null;
  try {
    fetched = await within(REQUEST_MS, new AbortController(), (signal) => port.lookup(keys.wordKey, signal));
  } catch {
    return held;
  }
  if (fetched === null || (held !== null && !replacesEntry(held, fetched))) return held;
  const lookup = await aimed;
  if (lookup !== null) await store.local.put(lookup, [{ type: 'dictionary', value: fetched }]);
  return fetched;
}

function errorOf(item: HistoryItem | null, outcome: Explained): MengError | null {
  if (item === null) return { code: 'not_found', message: 'the draft was discarded while its lookup ran' };
  if (outcome.kind === 'open') return { code: outcome.code, message: `the outcome of the lookup is not known yet: ${outcome.code}` };
  if (outcome.kind === 'finish' && outcome.result.kind === 'none' && outcome.result.aiError !== null) return noAnswer(outcome.result.aiError);
  return null;
}
const noAnswer = (code: Open<ErrorCode>): MengError => ({ code, message: `the lookup has no answer: ${code}` });

function detached<E>(run: (emit: (event: E) => void) => Promise<void>): AsyncIterable<E> {
  const buffer: E[] = [];
  let state: { done: false } | { done: true; error: unknown } | { done: true } = { done: false };
  let wake: (() => void) | null = null;
  const notify = (): void => {
    wake?.();
    wake = null;
  };
  run((event) => {
    buffer.push(event);
    notify();
  }).then(() => {
    state = { done: true };
    notify();
  }, (error: unknown) => {
    state = { done: true, error };
    notify();
  });
  return {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const next = buffer.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        if (state.done) {
          if ('error' in state) throw state.error;
          return;
        }
        await new Promise<void>((resolve) => { wake = resolve; });
      }
    },
  };
}

export type Owner = 'guest' | UserId;
export interface DeviceSession { user: UserId; origin: string; grant: GrantId | null; leaving: boolean; expired: boolean }
export interface StoredDraft { draft: LookupDraft; owner: Owner; status: 'open' | 'ready' | 'rejected'; error: Open<ErrorCode> | null; attempts: number }
export interface QueuedChange { seq: number; change: Change; attempts: number; parked: boolean; error: Open<ErrorCode> | null }

export interface DeviceStore {
  session: {
    current(): Promise<DeviceSession | null>;
    signIn(user: UserId, origin: string, grant: GrantId): Promise<boolean>;
    expire(user: UserId, grant: GrantId): Promise<void>;
    beginSignOut(): Promise<{ user: UserId; grant: GrantId | null } | null>;
    endSignOut(user: UserId, leftover: 'keep' | 'discard' | null): Promise<{ done: true } | { done: false; drafts: number; changes: number }>;
    recover(held: { user: UserId; origin: string; grant: GrantId } | null): Promise<{ dropSecret: boolean }>;
  };
  drafts: {
    open(capture: Capture): Promise<Owner>;
    finish(id: LookupId, result: DraftResult): Promise<void>;
    discard(id: LookupId, erase: Extract<Change, { kind: 'lookup.erase' }>): Promise<void>;
    ready(user: UserId, final: boolean, limit: number): Promise<StoredDraft[]>;
    settle(user: UserId, result: PushDraftsResult): Promise<void>;
    strike(id: LookupId, error: Open<ErrorCode>): Promise<void>;
    sweep(before: Timestamp, running: LookupId[]): Promise<void>;
    resend(id: LookupId): Promise<void>;
  };
  replica: {
    adopt(user: UserId, entities: Entity[], from?: { cursor: SyncCursor } | 'lookup'): Promise<boolean>;
    /** `highestRev`: the highest rev among rows the current generation confirmed. `owing`: rows of an older generation are still to be sent back and not parked. */
    state(user: UserId): Promise<{ cursor: SyncCursor | null; highestRev: Rev; owing: boolean } | null>;
    compare(user: UserId, highestBefore: Rev, head: VaultHead, client: string): Promise<'equal' | 'again' | 'offer' | 'stop'>;
    unconfirmed(user: UserId, limit: number): Promise<Array<{ ref: EntityRef; entity: ImportEntity }> | null>;
    confirm(user: UserId, offered: EntityRef[], result: ImportResult): Promise<void>;
    strike(user: UserId, ref: EntityRef, error: Open<ErrorCode>): Promise<void>;
    retry(user: UserId): Promise<void>;
  };
  changes: {
    enqueue(changes: Change[]): Promise<{ owner: Owner; drafted: ChangeId[] }>;
    next(user: UserId, final: boolean, limit: number): Promise<QueuedChange[]>;
    settle(user: UserId, seqs: number[], result: AppendResult): Promise<void>;
    strike(seq: number, error: Open<ErrorCode>): Promise<void>;
    parked(): Promise<QueuedChange[]>;
    unpark(seq: number): Promise<void>;
    drop(seq: number): Promise<void>;
  };
  local: {
    put(lookup: LookupId, entities: Array<Extract<ImportEntity, { type: 'dictionary' | 'ignore' }>>): Promise<void>;
    unsent(user: UserId, limit: number): Promise<ImportEntity[]>;
    strike(entity: Extract<ImportEntity, { type: 'dictionary' | 'ignore' }>): Promise<void>;
    dictionary(word: WordKey): Promise<Omit<DictionaryEntry, 'rev'> | null>;
  };
  usage: { push(report: UsageReport): Promise<void>; take(limit: number): Promise<UsageReport[]>; queued(): Promise<boolean>; clear(): Promise<void> };
  reads: LibraryReads & {
    pageMarks(page: PageRef, options?: PageMarksOptions): Promise<PageMarks>;
    formsOf(lemmas: LemmaKey[]): Promise<LemmaForms[]>;
    markDictionary(id: LookupId): Promise<Omit<DictionaryEntry, 'rev'> | null>;
    recall(keys: LookupKeys): Promise<RecallCandidate[]>;
    history(query: HistoryQuery): Promise<Page<HistoryItem>>;
    item(id: LookupId): Promise<HistoryItem | null>;
    pending(): Promise<PendingSummary>;
    exportPage(cursor: string | null, limit: number): Promise<ExportPage>;
  };
  onChange(listener: (notice: ChangeNotice) => void): void;
  close(): void;
}

/** Kept in `chrome.storage.local` at the access level for trusted contexts only. */
export interface DeviceSecrets { origin: string; grant: { id: GrantId; user: UserId; secret: string } | null; guestToken: string | null }
export interface AuthDriver {
  /** Opens `chrome.identity.launchWebAuthFlow` at `url`, the server's `GET /oauth/authorize`, and returns the authorization code.
   *  The driver adds the extension's own `redirect_uri` (`chrome.identity.getRedirectURL()`). Writes nothing on the device. */
  authorize(url: string): Promise<{ code: string }>;
  secrets: {
    read(): Promise<DeviceSecrets>;
    write(patch: Partial<DeviceSecrets>): Promise<void>;
    /** Deletes the session secret only while it still belongs to `grant`, so a late sign-out step never deletes a secret a new sign-in just wrote. */
    clearGrant(grant: GrantId): Promise<void>;
  };
}

/** `byok`: the user's own keys, in the order they are tried. Empty: lookups use the Meng quota. */
export interface DevicePrefs { backendUrl: string; byok: ByokChoice[]; aiForWords: boolean; reportUsage: boolean }
/** `id` names the saved key, so one provider can hold several. A key saved when there was one per provider has its provider's id as its `id`. */
export interface ByokChoice { id: string; provider: ProviderId; model: string | null }
interface ByokKey { id: string; adapter: ProviderAdapter; apiKey: string; model: string }
export interface PrefsDriver {
  read(): Promise<DevicePrefs>;
  byokKey(id: string): Promise<string | null>;
  config: { read(): Promise<RemoteConfig | null>; write(config: RemoteConfig | null): Promise<void> };
}
export interface DictionaryPort {
  lookup(word: WordKey, signal?: AbortSignal): Promise<Omit<DictionaryEntry, 'rev'> | null>;
  /** The English of Vietnamese text, or null. */
  gloss?(text: string, signal?: AbortSignal): Promise<string | null>;
}
