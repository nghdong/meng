import type {
  AdminOverview, AdminRange, AdminReport, AdminReportDetail, AdminReportsQuery, AdminUser, AdminUsersQuery, Answer, AnswerSection, Budget, Capture, Change, ChangeBody, ChangeId, ChangeResult, DictionaryEntry, Entity, ErrorCode, ExportPage, GrantId, GrantView, GroupChange, GroupDraft, GroupInvite, GroupJoin, GroupStatus, HeldKeyChange, HeldKeyDeposit, HeldKeyStatus,
  IgnoreRule, ImportEntity, ImportResult, LemmaKey, LibraryReads, LookupDraft, LookupId, Me, MemberId, MengError, Open, Page, PageKey, PageRef, ProviderId, Receipt, RemoteConfig, SaidWay,
  ReportDraft, ReportId, ReportReceipt, SentenceDraft, SentenceTranslation, TextQuoteAnchor, Timestamp, WordKey, WordStatus,
} from '@meng/domain';
import type { KeyCheck } from '@meng/providers';
import { BATCH, chunk, decodeExport, encodeExportHeader, encodeExportLines } from '@meng/wire';

export interface MengLibrary extends LibraryReads {
  /** Extension, signed in: queues the changes and calls `sync()`. A change leaves the device only after that round's pull, and returns 'queued' until it has a verdict.
   *  The extension always returns empty `entities` and redraws through `onChange`. */
  change(bodies: ChangeBody[]): Promise<{ results: ChangeOutcome[]; entities: Entity[] }>;
  account: {
    me(): Promise<Me>;
    /** A failed request throws and changes nothing. */
    signIn(): Promise<{ status: 'signed_in' } | { status: 'refused' }>;
    signOut(opts?: { leftover?: 'keep' | 'discard' }): Promise<{ status: 'signed_out' } | { status: 'leftovers'; drafts: number; changes: number }>;
    delete(): Promise<void>;
    grants(): Promise<GrantView[]>;
    revokeGrant(id: GrantId): Promise<void>;
  };
  /** Webapp: `GET /v1/vault/export`. Extension: the replica, drafts and device-only entries, even when the server does not answer. */
  exportPage(cursor: string | null): Promise<ExportPage>;
  importEntities(entities: ImportEntity[]): Promise<ImportResult>;
  budget(): Promise<Budget>;
  config(): Promise<RemoteConfig>;
  /** The AI key this account keeps at Meng. Every method returns how things stand after it. The extension has `status` only. */
  heldKey: {
    status(): Promise<HeldKeyStatus>;
    /** Meng asks the vendor about the key before it keeps it, so this can take several seconds. The key goes to Meng once, here, and never comes back. */
    send(deposit: HeldKeyDeposit): Promise<HeldKeyStatus>;
    change(change: HeldKeyChange): Promise<HeldKeyStatus>;
    delete(): Promise<HeldKeyStatus>;
  };
  /** The group this account leads or is in. Every method but `invite` returns how things stand after it. The extension has `status` and `leave` only. */
  group: {
    status(): Promise<GroupStatus>;
    create(draft: GroupDraft): Promise<GroupStatus>;
    change(change: GroupChange): Promise<GroupStatus>;
    /** A new invite code. The old one stops at once. */
    renew(): Promise<GroupStatus>;
    remove(member: MemberId): Promise<GroupStatus>;
    delete(): Promise<GroupStatus>;
    join(join: GroupJoin): Promise<GroupStatus>;
    /** Also puts away the note that the lead took this person out. */
    leave(): Promise<GroupStatus>;
    use(uses: boolean): Promise<GroupStatus>;
    /** What an invite code opens. It needs no sign-in. */
    invite(code: string): Promise<GroupInvite>;
    /** Tells the operator about a group. It goes where the reports of the extension go. */
    report(draft: ReportDraft): Promise<ReportReceipt>;
  };
  /** Webapp only, and only for an account that the server lists in `MENG_ADMIN_EMAILS`: anyone else gets 'not_found'. */
  admin: {
    overview(range: AdminRange): Promise<AdminOverview>;
    users(query: AdminUsersQuery): Promise<Page<AdminUser>>;
    reports(query: AdminReportsQuery): Promise<Page<AdminReport>>;
    /** `null` once the report is gone: its sender deleted it, or it expired. */
    report(id: ReportId): Promise<AdminReportDetail | null>;
    /** One image of a report, by its place from 0, as a Blob of its type to show with `URL.createObjectURL`. */
    reportImage(id: ReportId, index: number): Promise<Blob>;
  };
}
export type ChangeOutcome = ChangeResult | { id: ChangeId; status: 'queued' };

export async function exportFile(library: Pick<MengLibrary, 'exportPage'>): Promise<Blob> {
  const exportedAt = Date.now() as Timestamp;
  const lines: string[] = [];
  let complete = true;
  let cursor: string | null = null;
  do {
    const from = cursor;
    const page: ExportPage = await paced(() => library.exportPage(from));
    complete &&= page.complete;
    lines.push(encodeExportLines(page.entities));
    cursor = page.next;
  } while (cursor !== null);
  return new Blob([encodeExportHeader({ format: 1, exportedAt, complete }), ...lines], { type: 'application/x-ndjson' });
}
/** A malformed file throws 'invalid_request' before the batch with the bad line is sent. */
export async function importFile(library: Pick<MengLibrary, 'importEntities'>, file: Blob): Promise<{ sent: number; added: number; rejected: number }> {
  const done = { sent: 0, added: 0, rejected: 0 };
  const send = async (batch: ImportEntity[]) => {
    const result = await paced(() => library.importEntities(batch));
    done.sent += batch.length;
    done.added += result.added;
    done.rejected += result.rejected.length;
  };
  const { entities } = await decodeExport(textOf(file));
  let held: ImportEntity[] = [];
  for await (const read of entities) {
    held.push(...read);
    if (held.length < BATCH.entities) continue;
    const batches = chunk(held, BATCH.entities);
    held = batches.pop() ?? [];
    for (const batch of batches) await send(batch);
  }
  for (const batch of chunk(held, BATCH.entities)) await send(batch);
  return done;
}
async function paced<T>(send: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await send();
    } catch (error) {
      const { code, retryAt } = (error ?? {}) as Partial<MengError>;
      if (code !== 'rate_limited' || typeof retryAt !== 'number') throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, retryAt - Date.now())));
    }
  }
}
async function* textOf(file: Blob): AsyncIterable<string> {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    yield value;
  }
}

export interface Meng extends MengLibrary {
  /** `payer: 'quota'` uses the Meng quota for this lookup even when the user has saved keys: the popup offers it after every key failed. */
  /** `save: false` only shows the answer: nothing is kept on the device or in the vault, and the `settled` item is no lookup of the history.
   *  A lookup that says Vietnamese in English (`sayOf`), or that only shows, ends as 'server_too_old' at a server without `SAY_FEATURE`. */
  lookup(capture: Capture, opts?: { force?: boolean; payer?: 'quota'; save?: false }): AsyncIterable<ClientLookupEvent>;
  /** Keeps a word Meng only showed, as the lookup `capture`, without asking the AI again. `discard` takes it back. */
  keep(capture: Capture, kept: Kept): Promise<void>;
  /** The lookup this device has of the same word in the same sentence, or null. No network. */
  kept(capture: Capture): Promise<LookupId | null>;
  /** The dictionary's entry for the word of a capture, without keeping it. */
  entryOf(capture: Capture): Promise<Omit<DictionaryEntry, 'rev'> | null>;
  /** The dictionary's English for Vietnamese text, for when the AI cannot answer; null when it has none. Keeps nothing. */
  gloss(text: string): Promise<string | null>;
  /** No network. */
  pageMarks(page: PageRef, options?: PageMarksOptions): Promise<PageMarks>;
  /** The surface forms of each lemma, as `MarkView.forms`, for marks read with `details: false`. At most `BATCH.page` lemmas. No network. */
  formsOf(lemmas: LemmaKey[]): Promise<LemmaForms[]>;
  /** The dictionary entry this device holds for the word of a lookup or draft, as a mark's card shows it; null for a passage. No network. */
  markDictionary(id: LookupId): Promise<Omit<DictionaryEntry, 'rev'> | null>;
  history(query: HistoryQuery): Promise<Page<HistoryItem>>;
  discard(id: LookupId): Promise<void>;
  resend(id: LookupId): Promise<void>;
  parked(): Promise<ParkedChange[]>;
  resendChange(id: ChangeId): Promise<void>;
  dropChange(id: ChangeId): Promise<void>;
  retryReturns(): Promise<void>;
  sync(opts?: { maxAge?: number }): Promise<{ pulled: number; pushed: number; reachable: boolean }>;
  pending(): Promise<PendingSummary>;
  /** Asks the vendor whether it takes `apiKey`, with a request that costs nothing. Saves nothing. */
  checkKey(provider: ProviderId, apiKey: string): Promise<KeyCheck>;
  switchBackend(): Promise<void>;
  /** Translates a sentence of a video's subtitles with the AI, paid like a passage lookup: the saved keys in their order, or Meng's quota on a device with none.
   *  It never goes from a saved key to the quota. Nothing is saved, here or on the server. It throws a `MengError` when there is no translation; a server that
   *  does not translate sentences yet gives 'server_too_old'. */
  translate(draft: SentenceDraft): Promise<SentenceTranslation>;
  /** Sends a report from the report page, with the session's token, or with the guest token on a device with no session.
   *  A server that does not take reports yet gives 'server_too_old'. */
  report(draft: ReportDraft): Promise<ReportReceipt>;
  /** Deletes a report this device's account or guest sent. */
  withdrawReport(id: ReportId): Promise<void>;
  onChange(listener: (notice: ChangeNotice) => void): void;
}

/** What is kept with the word, and the lookup it was shown in (`from`): the answer about a word clicked in Meng's English, or one way to say something. */
export type Kept = { from: LookupId; answer: Answer | null } | { from: LookupId; way: SaidWay };

export type ClientLookupEvent =
  | { type: 'dictionary'; entry: Omit<DictionaryEntry, 'rev'> | null }   // always sent, even on reuse: the stored entry, else the dictionary source's
  | { type: 'section'; key: string; label: string; append: string }
  | { type: 'fallback'; from: ProviderId; to: ProviderId | null; code: Open<ErrorCode> | null; key: string; spent?: true }   // the key of `from` (its id: `key`) failed before any text, and `to` takes over; `to` null: it was the last key and every key failed; `spent`: its account has no money or limit left
  | { type: 'settled'; item: HistoryItem; recalled: 'replay' | 'reuse' | null; error: MengError | null; key?: string };   // `key`: the id of the saved key that answered, when one did

/** `details: false` reads only what places the marks: each mark comes with no `forms`, no `phonetic`, no `senses` and a null `status`, which cost a few more
 *  IndexedDB requests per mark. The content script asks for forms only for a quote it did not find as it was saved (`formsOf`), and for the dictionary only
 *  when a card opens (`markDictionary`). */
export interface PageMarksOptions { details?: boolean }
export interface LemmaForms { lemma: LemmaKey; forms: WordKey[] }
/** Non-empty `ignoredBy`: no underline and no hover. */
export interface PageMarks { pageKey: PageKey; ignoredBy: IgnoreRule[]; marks: MarkView[] }
/** From a draft, `pending` is true and `lemma` and `status` are null. `waiting` is true while the AI is still answering a draft: it has neither an answer nor an error yet.
 *  `forms`: up to `LIMITS.forms` surface forms of the lemma, so the page can find its other spots without a stemmer. */
export interface MarkView {
  lookupId: LookupId; pending: boolean; waiting: boolean; mode: 'word' | 'passage'; text: string; anchor: TextQuoteAnchor | null; pageIndex: number | null; sentence: string;
  lemma: LemmaKey | null; status: Open<WordStatus> | null; forms: WordKey[];
  meaning: string | null; sections: AnswerSection[]; phonetic: string | null; senses: DictionaryEntry['senses'];
  /** The dictionary form the AI's answer gave, for display. A draft has it too, though its `lemma` is null. */
  answerLemma?: string | null;
}

/** `page`: a URL, or `pdf:` plus the fingerprint. */
export interface HistoryQuery { cursor: string | null; limit: number; mode?: 'word' | 'passage'; hidden: 'exclude' | 'include' | 'only'; search?: string; page?: string }
/** `at: 'device'` with 'ready': waiting to be sent when signed in, or kept on the device for a guest. 'rejected': the server refused it, see `error`. */
export type HistoryItem = {
  id: LookupId; mode: 'word' | 'passage'; text: string; context: Capture['context']; page: PageRef; capturedAt: Timestamp;
  answer: Answer | null; aiError: Open<ErrorCode> | null; receipt: Receipt | null;
} & (
  | { at: 'server'; lemma: LemmaKey | null; status: Open<WordStatus> | null; hidden: boolean }
  | { at: 'device'; draft: 'open' | 'ready' | 'rejected'; error: Open<ErrorCode> | null }
);

export function draftItem(draft: LookupDraft, mode: 'word' | 'passage', status: 'open' | 'ready' | 'rejected', error: Open<ErrorCode> | null): HistoryItem {
  const { capture, result } = draft;
  return {
    id: capture.id, mode, text: capture.text, context: capture.context, page: capture.page, capturedAt: capture.capturedAt,
    answer: result.kind === 'none' ? null : result.answer,
    aiError: result.kind === 'none' ? result.aiError : null,
    receipt: result.kind === 'explained' ? result.receipt : null,
    at: 'device', draft: status, error,
  };
}

export type { KeyCheck } from '@meng/providers';
export interface ParkedChange { change: Change; error: Open<ErrorCode> | null }
export interface PendingSummary {
  session: 'none' | 'active' | 'expired';
  drafts: { open: number; ready: number; rejected: number };
  changes: { queued: number; parked: number };
  unreturned: number;
  replica: 'complete' | 'partial' | 'diverged' | 'none';
  syncedAt: Timestamp | null;
}
export interface ChangeNotice { pages: PageKey[] | 'all' }
