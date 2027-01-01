import type {
  AdminAllTime, AdminBucket, AdminOverview, AdminRange, AdminReport, AdminReportDetail, AdminReportImage, AdminReportsQuery, AdminSplit, AdminUser, AdminUsersQuery, Answer, AnswerSection, AppendResult, Budget, Capture, Change, ChangeBody, ChangeId, ChangeResult, ContractId, DictionaryEntry, DictionarySourceId,
  Digest, DraftResult, DraftVerdict, Entity, ErasedLookup, ErrorCode, ExportHeader, ExportPage, FundView, GrantId, GrantView, GroupChange, GroupDraft, GroupId, GroupInvite, GroupJoin, GroupMember, GroupStatus, HeldKeyChange, HeldKeyCounts, HeldKeyDeposit, HeldKeyStatus, HeldKeyView, IgnoreRule, ImportEntity,
  ImportResult, Json, LemmaKey, Lookup, LookupDraft, LookupEvent, LookupId, LookupOutcome, LookupQuery, Me, MemberId, MengError, Page, PageRef, ProviderId, PushDraftsResult,
  QuotaConfig, Receipt, RemoteConfig, ReportDetail, ReportDraft, ReportId, ReportImage, ReportReceipt, Rev, SentenceDraft, SentenceTranslation, SyncCursor, SyncPage, TextQuoteAnchor, Timestamp, TokenUsage, UsageReport, UserId, VaultHead, Word, WordDetail,
  WordKey, WordQuery, WordSummary,
} from '@meng/domain';
import { ERRORS, GROUP, HELD_KEY, INVITE_CODE, LIMITS, REPORT_IMAGE_TYPES, REPORT_KINDS, REPORT_LIMITS, WORD_STATUSES, isLemmaKey, lemmaKey } from '@meng/domain';

export interface Routes {
  'POST /v1/lookups': { request: { capture: Capture; force: boolean; save?: boolean }; response: AsyncIterable<LookupEvent> };
  'POST /v1/translations': { request: SentenceDraft; response: SentenceTranslation };
  'POST /v1/drafts': { request: { drafts: LookupDraft[] }; response: PushDraftsResult };
  'POST /v1/usage': { request: { entries: UsageReport[] }; response: null };
  'POST /v1/changes': { request: { changes: Change[] }; response: AppendResult };
  'GET /v1/sync': { request: { cursor: SyncCursor | null; limit: number }; response: SyncPage };
  'GET /v1/words': { request: WordQuery; response: Page<WordSummary> };
  'GET /v1/words/{lemma}': { request: { lemma: LemmaKey }; response: WordDetail };
  'GET /v1/lookups': { request: LookupQuery; response: Page<Lookup> };
  'GET /v1/ignore-rules': { request: { cursor: string | null; limit: number }; response: Page<IgnoreRule> };
  'GET /v1/vault/export': { request: { cursor: string | null }; response: ExportPage };
  'POST /v1/vault/import': { request: { entities: ImportEntity[] }; response: ImportResult };
  'GET /v1/me': { request: null; response: Me };
  'POST /v1/me/delete': { request: { confirm: 'delete' }; response: null };
  'GET /v1/grants': { request: null; response: GrantView[] };
  'DELETE /v1/grants/{id}': { request: { id: GrantId }; response: null };
  'GET /v1/held-key': { request: null; response: HeldKeyStatus };
  'POST /v1/held-key': { request: HeldKeyDeposit; response: HeldKeyStatus };
  'POST /v1/held-key/change': { request: HeldKeyChange; response: HeldKeyStatus };
  'DELETE /v1/held-key': { request: null; response: HeldKeyStatus };
  'GET /v1/group': { request: null; response: GroupStatus };
  'POST /v1/group': { request: GroupDraft; response: GroupStatus };
  'DELETE /v1/group': { request: null; response: GroupStatus };
  'POST /v1/group/change': { request: GroupChange; response: GroupStatus };
  'POST /v1/group/invite': { request: null; response: GroupStatus };
  'POST /v1/group/remove': { request: { member: MemberId }; response: GroupStatus };
  'POST /v1/group/join': { request: GroupJoin; response: GroupStatus };
  'POST /v1/group/leave': { request: null; response: GroupStatus };
  'POST /v1/group/use': { request: { uses: boolean }; response: GroupStatus };
  'GET /v1/invites/{code}': { request: { code: string }; response: GroupInvite };
  'GET /v1/budget': { request: null; response: Budget };
  'POST /v1/reports': { request: ReportDraft; response: ReportReceipt };
  'DELETE /v1/reports/{id}': { request: { id: ReportId }; response: null };
  'GET /v1/config': { request: null; response: RemoteConfig };
  'GET /v1/admin/overview': { request: { range: AdminRange }; response: AdminOverview };
  'GET /v1/admin/users': { request: AdminUsersQuery; response: Page<AdminUser> };
  'GET /v1/admin/reports': { request: AdminReportsQuery; response: Page<AdminReport> };
  'GET /v1/admin/reports/{id}': { request: { id: ReportId }; response: AdminReportDetail };
  'GET /v1/admin/reports/{id}/images/{index}': { request: { id: ReportId; index: number }; response: AdminReportImage };
  'POST /oauth/token': { request: TokenRequest; response: TokenResponse };
  'POST /oauth/revoke': { request: null; response: null };
}
export type RouteName = keyof Routes;
/** `reportBytes`: the body cap of `POST /v1/reports` alone, room for `REPORT_LIMITS.images` images in base64 and the text. Every other body is capped at `bodyBytes`. */
export const BATCH = {
  drafts: 50, changes: 200, entities: 200, usage: 100, page: 500, bodyBytes: 1_048_576,
  reportBytes: Math.ceil(REPORT_LIMITS.imageBytes / 3) * 4 * REPORT_LIMITS.images + 1_048_576,
} as const;
export function chunk<T>(items: T[], maxItems: number): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let bytes = ENVELOPE_BYTES;
  for (const item of items) {
    const size = utf8.encode(JSON.stringify(item)).length + 1;
    if (current.length > 0 && (current.length >= maxItems || bytes + size > BATCH.bodyBytes)) {
      chunks.push(current);
      current = [];
      bytes = ENVELOPE_BYTES;
    }
    current.push(item);
    bytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}
const ENVELOPE_BYTES = 64;
const utf8 = new TextEncoder();

export function parseRequest<R extends RouteName>(route: R, input: { params: Record<string, string>; query: URLSearchParams; body: unknown }): Routes[R]['request'] {
  const { request } = TABLE[route];
  switch (request.in) {
    case 'none':
      readQuery({}, input.query);
      if (!route.startsWith('GET ') && input.body !== null && input.body !== undefined) fail(STRICT, 'invalid_request', 'expected no body');
      return null as Routes[R]['request'];
    case 'body':
      readQuery({}, input.query);
      return request.decode(input.body, STRICT) as Routes[R]['request'];
    case 'query':
      return readQuery(request.shape, input.query) as Routes[R]['request'];
    case 'path':
      readQuery({}, input.query);
      return Object.fromEntries(Object.entries(request.shape).map(([key, decode]) => {
        const value = Object.hasOwn(input.params, key) ? input.params[key] : fail(at(STRICT, key), 'invalid_request', 'missing path parameter');
        return [key, decode(value, at(STRICT, key))];
      })) as Routes[R]['request'];
  }
}
export function buildRequest<R extends RouteName>(route: R, baseUrl: string, request: Routes[R]['request']): { method: string; url: string; body: string | null } {
  const [method, template] = route.split(' ');
  const base = baseUrl.replace(/\/+$/, '');
  const spec = TABLE[route].request;
  const fields = request as Record<string, unknown> | null;
  switch (spec.in) {
    case 'none': return { method, url: base + template, body: null };
    case 'body': return { method, url: base + template, body: JSON.stringify(request) };
    case 'query': {
      const query = new URLSearchParams();
      for (const [key, field] of Object.entries(spec.shape)) {
        const value = field.write(fields?.[key]);
        if (value !== undefined) query.set(key, value);
      }
      const search = query.toString();
      return { method, url: base + template + (search === '' ? '' : `?${search}`), body: null };
    }
    case 'path': {
      const path = template.replace(/\{(\w+)\}/g, (_, key: string) => encodeURIComponent(String(fields?.[key])));
      return { method, url: base + path, body: null };
    }
  }
}

export function readResponse<R extends RouteName>(route: R, status: number, body: unknown): { ok: true; value: Routes[R]['response'] } | { ok: false; error: MengError } | null {
  const empty = body === null || body === undefined || body === '';
  const json = typeof body === 'string' ? parseJson(body) : body;
  if (status >= 400) {
    const error = loosely(errorBody, json);
    return error === null ? null : { ok: false, error: error.error };
  }
  if (status < 200 || status > 299) return null;
  const { response } = TABLE[route];
  switch (response.in) {
    case 'none': return status === 204 && empty ? { ok: true, value: null as Routes[R]['response'] } : null;
    case 'stream': return null;
    case 'body': {
      const value = loosely(response.decode, json);
      return value === null ? null : { ok: true, value: value as Routes[R]['response'] };
    }
  }
}
export function writeResponse<R extends RouteName>(route: R, value: Routes[R]['response']): string {
  switch (TABLE[route].response.in) {
    case 'none': return '';
    case 'stream': throw new Error(`${route} streams its response through encodeEvent`);
    case 'body': return JSON.stringify(value);
  }
}
export function writeError(error: MengError): { status: number; body: string } {
  const http = Object.hasOwn(ERRORS, error.code) ? ERRORS[error.code as ErrorCode].http : 0;
  const { code, message, retryAt, detail } = error;
  const wire: MengError = { code, message, ...(retryAt === undefined ? {} : { retryAt }), ...(detail === undefined ? {} : { detail }) };
  return { status: http === 0 ? 500 : http, body: JSON.stringify({ error: wire }) };
}

export function encodeEvent(event: LookupEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}
export async function* decodeEvents(chunks: AsyncIterable<Uint8Array>): AsyncIterable<LookupEvent> {
  const decoder = new TextDecoder();
  let buffer = '';
  let type = '';
  let data: string[] = [];
  for await (const bytes of chunks) {
    buffer += decoder.decode(bytes, { stream: true });
    let start = 0;
    for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n', start)) {
      const line = buffer.slice(start, buffer[end - 1] === '\r' && end > start ? end - 1 : end);
      start = end + 1;
      if (line === '') {
        const event = data.length === 0 ? null : eventOf(type, data.join('\n'));
        type = '';
        data = [];
        if (event !== null) yield event;
      } else if (!line.startsWith(':')) {
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? '' : line.slice(line[colon + 1] === ' ' ? colon + 2 : colon + 1);
        if (field === 'event') type = value;
        else if (field === 'data') data.push(value);
      }
    }
    buffer = buffer.slice(start);
  }
}
function eventOf(type: string, data: string): LookupEvent | null {
  const event = loosely(lookupEvent, parseJson(data));
  return event !== null && event.type === type ? event : null;
}

export function encodeExportHeader(header: ExportHeader): string {
  return `${JSON.stringify(header)}\n`;
}
export function encodeExportLines(entities: ImportEntity[]): string {
  return entities.map((entity) => `${JSON.stringify(entity)}\n`).join('');
}
export async function decodeExport(text: AsyncIterable<string>): Promise<{ header: ExportHeader; entities: AsyncIterable<ImportEntity[]> }> {
  const lines = linesOf(text)[Symbol.asyncIterator]();
  let number = 0;
  let first: IteratorResult<string[]> = await lines.next();
  const head = first.done === true ? [] : first.value;
  const at = head.findIndex((line) => line.trim() !== '');
  const header = at === -1 ? null : loosely(exportHeader, parseJson(head[at] as string));
  if (header === null) throw badFile(at === -1 ? 1 : at + 1, 'the first line is not a Meng export header');
  async function* entities(): AsyncIterable<ImportEntity[]> {
    let batch = head.slice(at + 1);
    number = at + 1;
    for (;;) {
      const out: ImportEntity[] = [];
      for (const line of batch) {
        number++;
        if (line.trim() === '') continue;
        const value = parseJson(line);
        if (isRecord(value) && typeof value.type === 'string' && !importEntity.tags.has(value.type)) continue;
        const entity = loosely(importEntity, value);
        if (entity === null) throw badFile(number, 'not an entity');
        out.push(entity);
      }
      if (out.length > 0) yield out;
      first = await lines.next();
      if (first.done === true) return;
      batch = first.value;
    }
  }
  return { header, entities: entities() };
}
const badFile = (line: number, problem: string): MengError => ({ code: 'invalid_request', message: `export file line ${line}: ${problem}` });
async function* linesOf(text: AsyncIterable<string>): AsyncIterable<string[]> {
  let rest = '';
  for await (const piece of text) {
    const parts = (rest + piece).split('\n');
    rest = parts.pop() as string;
    if (parts.length > 0) yield parts.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  }
  if (rest !== '') yield [rest.endsWith('\r') ? rest.slice(0, -1) : rest];
}

export type TokenRequest =
  | { grant_type: 'authorization_code'; code: string; code_verifier: string }
  | { grant_type: 'refresh_token'; refresh_token: string }
  | { grant_type: 'urn:meng:grant:guest' };
export interface TokenResponse { access_token: string; expires_in: number | null; refresh_token: string | null; user: UserId | null; grant: GrantId | null }

interface Ctx { readonly strict: boolean; readonly path: string }
type Decoder<T> = (value: unknown, ctx: Ctx) => T;
interface Optional<T> { readonly optional: Decoder<T> }
type Shape<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? Optional<Exclude<T[K], undefined>> : Decoder<T[K]> };
type TaggedDecoder<T> = Decoder<T> & { readonly tag: string; readonly tags: ReadonlySet<string> };

const STRICT: Ctx = { strict: true, path: '' };
const LOOSE: Ctx = { strict: false, path: '' };
const at = (ctx: Ctx, key: string | number): Ctx => ({ strict: ctx.strict, path: ctx.path === '' ? String(key) : `${ctx.path}.${key}` });
function fail(ctx: Ctx, code: 'invalid_request' | 'too_large', problem: string): never {
  const error: MengError = { code, message: ctx.path === '' ? problem : `${ctx.path}: ${problem}` };
  throw error;
}
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isMengError = (value: unknown): value is MengError => isRecord(value) && typeof value.code === 'string' && typeof value.message === 'string';
function loosely<T>(decode: Decoder<T>, value: unknown): T | null {
  try {
    return decode(value, LOOSE);
  } catch (error) {
    if (isMengError(error)) return null;
    throw error;
  }
}
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
function longerThan(text: string, limit: number): boolean {
  if (text.length <= limit) return false;
  let count = 0;
  for (const _ of text) if (++count > limit) return true;
  return false;
}

const str = <T extends string = string>(limit = Infinity): Decoder<T> => (value, ctx) => {
  if (typeof value !== 'string') return fail(ctx, 'invalid_request', 'expected a string');
  if (ctx.strict && longerThan(value, limit)) fail(ctx, 'too_large', `longer than ${limit} characters`);
  return value as T;
};
const bool: Decoder<boolean> = (value, ctx) => (typeof value === 'boolean' ? value : fail(ctx, 'invalid_request', 'expected a boolean'));
const num: Decoder<number> = (value, ctx) => (typeof value === 'number' && Number.isFinite(value) ? value : fail(ctx, 'invalid_request', 'expected a number'));
const whole = <T extends number = number>(max?: number): Decoder<T> => (value, ctx) => {
  const n = num(value, ctx);
  if (!ctx.strict) return n as T;
  if (!Number.isInteger(n) || n < 0) fail(ctx, 'invalid_request', 'expected a non-negative integer');
  if (max !== undefined && n > max) fail(ctx, 'too_large', `larger than ${max}`);
  if (!Number.isSafeInteger(n)) fail(ctx, 'invalid_request', 'expected a safe integer');
  return n as T;
};
const literal = <const T extends string | number | boolean | null>(expected: T): Decoder<T> => (value, ctx) =>
  (value === expected ? expected : fail(ctx, 'invalid_request', `expected ${JSON.stringify(expected)}`));
function oneOf<T extends string>(members: readonly T[] | Record<T, true>): Decoder<T> {
  const known: ReadonlySet<string> = new Set(Array.isArray(members) ? members : Object.keys(members));
  return (value, ctx) => (typeof value === 'string' && known.has(value) ? value as T : fail(ctx, 'invalid_request', 'unknown value'));
}
const nullable = <T>(decode: Decoder<T>): Decoder<T | null> => (value, ctx) => (value === null ? null : decode(value, ctx));
const optional = <T>(decode: Decoder<T>): Optional<T> => ({ optional: decode });
const array = <T>(decode: Decoder<T>, max = Infinity): Decoder<T[]> => (value, ctx) => {
  if (!Array.isArray(value)) return fail(ctx, 'invalid_request', 'expected an array');
  if (ctx.strict && value.length > max) fail(ctx, 'too_large', `more than ${max} items`);
  return value.map((item, index) => decode(item, at(ctx, index)));
};
const entities = <T>(decode: TaggedDecoder<T>, max = Infinity): Decoder<T[]> => (value, ctx) => {
  const kept = !ctx.strict && Array.isArray(value)
    ? value.filter((item) => !isRecord(item) || typeof item[decode.tag] !== 'string' || decode.tags.has(item[decode.tag] as string))
    : value;
  return array(decode, max)(kept, ctx);
};
function object<T>(shape: Shape<T>): Decoder<T> {
  const fields = Object.entries(shape as Record<string, Decoder<unknown> | Optional<unknown>>);
  return (value, ctx) => {
    if (!isRecord(value)) return fail(ctx, 'invalid_request', 'expected an object');
    if (ctx.strict) for (const key of Object.keys(value)) if (!Object.hasOwn(shape, key)) fail(at(ctx, key), 'invalid_request', 'unknown field');
    const out: [string, unknown][] = [];
    for (const [key, field] of fields) {
      if (typeof field === 'function') {
        if (!Object.hasOwn(value, key)) fail(at(ctx, key), 'invalid_request', 'missing field');
        out.push([key, field(value[key], at(ctx, key))]);
      } else if (Object.hasOwn(value, key)) out.push([key, field.optional(value[key], at(ctx, key))]);
    }
    return Object.fromEntries(out) as T;
  };
}
function tagged<T extends Record<K, string>, K extends keyof T & string>(tag: K, cases: { [V in T[K]]: Decoder<Extract<T, Record<K, V>>> }): TaggedDecoder<T> {
  const decoders: Record<string, Decoder<T>> = cases;
  const decode: Decoder<T> = (value, ctx) => {
    const label = isRecord(value) ? value[tag] : undefined;
    if (typeof label !== 'string' || !Object.hasOwn(decoders, label)) return fail(at(ctx, tag), 'invalid_request', 'unknown or missing tag');
    return decoders[label](value, ctx);
  };
  return Object.assign(decode, { tag, tags: new Set(Object.keys(cases)) });
}
const refine = <T>(decode: Decoder<T>, holds: (value: T) => boolean, problem: string): Decoder<T> => (value, ctx) => {
  const out = decode(value, ctx);
  if (ctx.strict && !holds(out)) fail(ctx, 'invalid_request', problem);
  return out;
};
const map = <T>(decode: Decoder<T>, strictly: (value: T) => T): Decoder<T> => (value, ctx) => {
  const out = decode(value, ctx);
  return ctx.strict ? strictly(out) : out;
};
const record = <T>(decode: Decoder<T>): Decoder<Record<string, T>> => (value, ctx) => {
  if (!isRecord(value)) return fail(ctx, 'invalid_request', 'expected an object');
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item, at(ctx, key))]));
};
const json: Decoder<Json> = (value) => value as Json;

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const uuid7 = <T extends LookupId | ChangeId>(): Decoder<T> => refine(str<T>(), (id) => UUID_V7.test(id), 'expected a UUIDv7');
const lookupId = uuid7<LookupId>();
const changeId = uuid7<ChangeId>();
const timestamp = whole<Timestamp>();
const rev = whole<Rev>();
const tokens = whole(LIMITS.tokens);
const contract = refine(str<ContractId>(), (id) => /^(word|passage)@(0|[1-9][0-9]*)$/.test(id), 'expected a contract id');
const openString = str();
const providerId = oneOf<ProviderId>({ anthropic: true, openai: true, google: true });
const lemma = str<LemmaKey>(LIMITS.lemma);
const lemmaKeyOnly = refine(lemma, (key) => isLemmaKey(key), 'not a lemma key');
const scope = oneOf<IgnoreRule['scope']>({ page: true, host: true });
const hostLowercase = <T extends { scope: IgnoreRule['scope']; value: string }>(rule: T): T => (rule.scope === 'host' ? { ...rule, value: rule.value.toLowerCase() } : rule);

const pageRef = tagged<PageRef, 'kind'>('kind', {
  web: object({ kind: literal('web'), url: str(LIMITS.url), title: str(LIMITS.title) }),
  pdf: object({ kind: literal('pdf'), fingerprint: str(LIMITS.url), url: nullable(str(LIMITS.url)), title: str(LIMITS.title), pageIndex: whole() }),
});
const anchor = object<TextQuoteAnchor>({ exact: str(LIMITS.text), prefix: str(LIMITS.anchorContext), suffix: str(LIMITS.anchorContext) });
const context = object<Capture['context']>({
  sentence: str(LIMITS.sentence), paragraph: str(LIMITS.paragraph), before: str(LIMITS.neighbor), after: str(LIMITS.neighbor),
});
const capture = object<Capture>({ id: lookupId, text: str(LIMITS.text), context, page: pageRef, anchor: nullable(anchor), capturedAt: timestamp });

const sentenceDraft = object<SentenceDraft>({
  id: lookupId, text: refine(str(LIMITS.sentence), (text) => text.trim() !== '', 'empty sentence'), before: str(LIMITS.neighbor), after: str(LIMITS.neighbor), title: str(LIMITS.title),
});
const sections = array(object<AnswerSection>({ key: str(LIMITS.raw), label: str(LIMITS.raw), text: str(LIMITS.raw) }));
const answer = tagged<Answer, 'kind'>('kind', {
  word: object({ kind: literal('word'), contract, meaning: str(LIMITS.raw), lemma: nullable(str<LemmaKey>(LIMITS.raw)), sections }),
  passage: object({ kind: literal('passage'), contract, translation: str(LIMITS.raw), sections }),
  unparsed: object({ kind: literal('unparsed'), contract, raw: str(LIMITS.raw) }),
});
const usage = object<TokenUsage>({ input: tokens, output: tokens, cacheRead: tokens, cacheWrite: tokens });
const receipt = object<Receipt>({ payer: openString, provider: openString, model: str(LIMITS.model), usage, costMicroUsd: nullable(num) });
const explained = object<Extract<DraftResult, { kind: 'explained' }>>({ kind: literal('explained'), raw: str(LIMITS.raw), contract, answer, receipt });
const draftResult = tagged<DraftResult, 'kind'>('kind', {
  explained,
  reused: object({ kind: literal('reused'), from: lookupId, answer }),
  none: object({ kind: literal('none'), aiError: nullable(openString) }),
});
const draft = object<LookupDraft>({ capture, result: draftResult });
const usageReport = object<UsageReport>({
  provider: providerId, model: str(LIMITS.model), usage,
});

const CHANGE_KINDS = { 'word.status': true, 'lookup.lemma': true, 'lookup.hidden': true, 'lookup.erase': true, 'ignore.rule': true } satisfies Record<ChangeBody['kind'], true>;
const changeKind = oneOf<ChangeBody['kind']>(CHANGE_KINDS);
type ChangeOf<K extends ChangeBody['kind']> = Extract<Change, { kind: K }>;
const wordStatusChange = object<ChangeOf<'word.status'>>({ id: changeId, at: timestamp, kind: literal('word.status'), lemma, status: oneOf(WORD_STATUSES) });
const lookupLemmaChange = object<ChangeOf<'lookup.lemma'>>({ id: changeId, at: timestamp, kind: literal('lookup.lemma'), lookupId, lemma });
const lookupHiddenChange = object<ChangeOf<'lookup.hidden'>>({ id: changeId, at: timestamp, kind: literal('lookup.hidden'), lookupId, hidden: bool });
const lookupEraseChange = object<ChangeOf<'lookup.erase'>>({ id: changeId, at: timestamp, kind: literal('lookup.erase'), lookupId });
const ignoreRuleChange = map(object<ChangeOf<'ignore.rule'>>({
  id: changeId, at: timestamp, kind: literal('ignore.rule'), scope, value: str(LIMITS.url), subdomains: bool, ignored: bool,
}), hostLowercase);
const change: Decoder<Change> = (value, ctx) => {
  const kind = changeKind(isRecord(value) ? value.kind : undefined, at(ctx, 'kind'));
  switch (kind) {
    case 'word.status': return wordStatusChange(value, ctx);
    case 'lookup.lemma': return lookupLemmaChange(value, ctx);
    case 'lookup.hidden': return lookupHiddenChange(value, ctx);
    case 'lookup.erase': return lookupEraseChange(value, ctx);
    case 'ignore.rule': return ignoreRuleChange(value, ctx);
  }
};

const lookupFacts = {
  id: lookupId, capturedAt: timestamp, text: str(LIMITS.text), context, page: pageRef, anchor: nullable(anchor), answer: nullable(answer),
  aiError: nullable(openString), receipt: nullable(receipt), reusedFrom: nullable(lookupId),
};
const lookup = tagged<Lookup, 'mode'>('mode', {
  word: object({ ...lookupFacts, mode: literal('word'), committedAt: timestamp, rev, hidden: bool, lemma }),
  passage: object({ ...lookupFacts, mode: literal('passage'), committedAt: timestamp, rev, hidden: bool, lemma: literal(null) }),
});
const word = object<Word>({ lemma, rev, status: openString });
const dictionaryFields = {
  wordKey: str<WordKey>(LIMITS.raw), sources: array(str(LIMITS.raw)), translation: nullable(str(LIMITS.raw)), phonetic: nullable(str(LIMITS.raw)),
  senses: array(object<DictionaryEntry['senses'][number]>({ pos: str(LIMITS.raw), terms: array(str(LIMITS.raw)) })),
  definitions: array(object<DictionaryEntry['definitions'][number]>({ pos: str(LIMITS.raw), gloss: str(LIMITS.raw), example: nullable(str(LIMITS.raw)) })),
  fetchedAt: timestamp,
};
const dictionaryEntry = object<DictionaryEntry>({ ...dictionaryFields, rev });
const ignoreFields = { scope, value: str(LIMITS.url), subdomains: bool, ignored: bool };
const ignoreRule = object<IgnoreRule>({ ...ignoreFields, rev });
const entity = tagged<Entity, 'type'>('type', {
  lookup: object({ type: literal('lookup'), value: lookup }),
  'lookup.erased': object({ type: literal('lookup.erased'), value: object<ErasedLookup>({ id: lookupId, rev, erasedAt: timestamp }) }),
  word: object({ type: literal('word'), value: word }),
  dictionary: object({ type: literal('dictionary'), value: dictionaryEntry }),
  ignore: object({ type: literal('ignore'), value: ignoreRule }),
});

type ImportLookup = Extract<ImportEntity, { type: 'lookup' }>['value'];
const importLookup = refine(
  object<ImportLookup>({ ...lookupFacts, mode: oneOf<ImportLookup['mode']>({ word: true, passage: true }), lemma: nullable(lemma), hidden: bool }),
  (value) => value.mode !== 'word' || (isLemmaKey(lemmaKey(value.text)) && (value.lemma === null || value.lemma === '' || isLemmaKey(value.lemma))),
  'a word-mode lookup needs a text and a lemma that are lemma keys',
);
const importEntity = tagged<ImportEntity, 'type'>('type', {
  lookup: object({ type: literal('lookup'), value: importLookup }),
  word: object({ type: literal('word'), value: object<Omit<Word, 'rev'>>({ lemma: lemmaKeyOnly, status: openString }) }),
  dictionary: object({ type: literal('dictionary'), value: object<Omit<DictionaryEntry, 'rev'>>(dictionaryFields) }),
  ignore: object({ type: literal('ignore'), value: map(object<Omit<IgnoreRule, 'rev'>>(ignoreFields), hostLowercase) }),
});

const exportHeader = object<ExportHeader>({ format: literal(1), exportedAt: timestamp, complete: bool });
const errorShape = object<MengError>({ code: openString, message: openString, retryAt: optional(timestamp), detail: optional(json) });
const errorBody = object<{ error: MengError }>({ error: errorShape });
const page = <T>(item: Decoder<T>): Decoder<Page<T>> => object<Page<T>>({ items: array(item), next: nullable(openString) });
const vaultHead = object<VaultHead>({ rev, digests: record(num) as Decoder<VaultHead['digests']> });
const wordSummary = object<WordSummary>({ word, spots: num, lookups: num, lastLookupAt: timestamp, meaning: nullable(openString) });
const changeResult = tagged<ChangeResult, 'status'>('status', {
  applied: object({ id: changeId, status: literal('applied') }),
  duplicate: object({ id: changeId, status: literal('duplicate') }),
  rejected: object({ id: changeId, status: literal('rejected'), code: openString }),
});
const draftVerdict = tagged<DraftVerdict, 'status'>('status', {
  saved: object({ id: lookupId, status: literal('saved') }),
  replayed: object({ id: lookupId, status: literal('replayed'), by: lookupId }),
  in_progress: object({ id: lookupId, status: literal('in_progress') }),
  rejected: object({ id: lookupId, status: literal('rejected'), code: openString }),
});
const outcome = tagged<LookupOutcome, 'kind'>('kind', {
  answered: object({ kind: literal('answered'), explained, entities: nullable(entities(entity)) }),
  unanswered: object({ kind: literal('unanswered'), error: errorShape, entities: nullable(entities(entity)) }),
  reused: object({ kind: literal('reused'), entities: entities(entity) }),
  replayed: object({ kind: literal('replayed'), by: lookupId, entities: entities(entity) }),
});
const lookupEvent = tagged<LookupEvent, 'type'>('type', {
  section: object({ type: literal('section'), key: openString, label: openString, append: openString }),
  done: object({ type: literal('done'), outcome }),
});
const fundView = object<FundView>({ owner: openString, used: num, limit: num, resetsAt: nullable(timestamp) });
const me = object<Me>({
  principal: tagged<Me['principal'], 'kind'>('kind', {
    guest: object({ kind: literal('guest') }),
    user: object<Extract<Me['principal'], { kind: 'user' }>>({ kind: literal('user'), email: nullable(openString), admin: optional(bool) }),
  }),
  funds: array(fundView),
});
const grantView = object<GrantView>({
  id: str<GrantId>(), client: openString, agent: nullable(object<NonNullable<GrantView['agent']>>({ name: openString, host: openString })),
  createdAt: timestamp, lastUsedAt: timestamp, current: bool,
});
const dictionarySource = object<RemoteConfig['dictionary'][DictionarySourceId]>({ enabled: bool, order: num });
const remoteConfig = object<RemoteConfig>({
  api: object<RemoteConfig['api']>({ version: literal(1), features: array(openString) }),
  server: object<RemoteConfig['server']>({ version: openString }),
  minClient: object<RemoteConfig['minClient']>({ extension: openString }),
  payers: object<RemoteConfig['payers']>({ project: bool }),
  dictionary: object<RemoteConfig['dictionary']>({ google_gtx: dictionarySource, google_dict: dictionarySource, free_dictionary: dictionarySource }),
  contracts: object<RemoteConfig['contracts']>({ word: contract, passage: contract }),
  quota: nullable(object<QuotaConfig>({
    guestLifetime: num, anonymousPoolPerDay: num, personalPerDay: num, projectPerMonth: num,
    weights: object<QuotaConfig['weights']>({ word: num, passage: num }),
  })),
  lookupsKept: optional(num),
});
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const reportImage = object<ReportImage>({
  type: oneOf(REPORT_IMAGE_TYPES), name: str(REPORT_LIMITS.imageName),
  data: refine(str(Math.ceil(REPORT_LIMITS.imageBytes / 3) * 4), (data) => data.length % 4 === 0 && BASE64.test(data), 'expected base64'),
});
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const reportDraft = object<ReportDraft>({
  kind: oneOf(REPORT_KINDS), message: str(REPORT_LIMITS.message),
  replyTo: nullable(refine(str(REPORT_LIMITS.replyTo), (email) => EMAIL.test(email), 'expected an email address')),
  details: array(object<ReportDetail>({ key: str(REPORT_LIMITS.detailKey), value: str(REPORT_LIMITS.detailValue) }), REPORT_LIMITS.details),
  images: array(reportImage, REPORT_LIMITS.images),
});
const heldKeyStatus = object<HeldKeyStatus>({
  accepting: openString,
  key: nullable(object<HeldKeyView>({
    provider: openString, model: openString, hint: openString, createdAt: timestamp, state: openString, pausedBy: nullable(openString), trouble: nullable(openString),
    restUntil: nullable(timestamp), capMicroUsd: num, spentMicroUsd: num, lookups: num,
  })),
  offers: array(object<HeldKeyStatus['offers'][number]>({ provider: openString, models: array(openString) })), backupDays: nullable(num),
});
const heldKeyDeposit = object<HeldKeyDeposit>({
  provider: providerId, model: str(LIMITS.model), secret: str(HELD_KEY.secretLength), capMicroUsd: whole(), mine: literal(true),
});
const groupMember = object<GroupMember>({ id: str<MemberId>(), name: openString, email: nullable(openString), joinedAt: timestamp, usedToday: num });
const groupStatus = object<GroupStatus>({
  led: nullable(object<NonNullable<GroupStatus['led']>>({
    id: str<GroupId>(), name: openString, lead: openString, size: num, perDay: num, state: openString, pausedBy: nullable(openString),
    invite: object({ code: openString, until: timestamp }), members: array(groupMember), usedToday: num, createdAt: timestamp,
  })),
  joined: nullable(object<NonNullable<GroupStatus['joined']>>({
    id: str<GroupId>(), name: openString, lead: openString, state: openString, uses: bool, members: num, perDay: num, usedToday: num, spentToday: bool, joinedAt: timestamp,
  })),
  removed: nullable(object<NonNullable<GroupStatus['removed']>>({ name: openString, lead: openString })),
});
const groupName = str(GROUP.nameLength);
const inviteCode = refine(str(), (code) => INVITE_CODE.test(code), 'expected an invite code');
const adminRange = oneOf<AdminRange>({ day: true, week: true, month: true });
const adminSplit = object<AdminSplit>({ users: num, guests: num });
const budget = object<Budget>({ period: openString, used: num, limit: num });
const adminOverview = object<AdminOverview>({
  range: adminRange, now: timestamp, firstDay: openString, lastDay: openString,
  accounts: object<AdminOverview['accounts']>({ total: num, joined: num }),
  totals: object<AdminOverview['totals']>({ lookups: adminSplit, guestsOwnKey: num, people: adminSplit, units: num, costMicroUsd: num }),
  buckets: array(object<AdminBucket>({
    start: timestamp, lookups: adminSplit, guestsOwnKey: num, people: adminSplit, seen: nullable(adminSplit), units: num, costMicroUsd: num,
  })),
  seenToday: object<AdminOverview['seenToday']>({ users: num, guests: num, runs: num }),
  seen: object<AdminOverview['seen']>({ users: num, guests: num, runs: num }),
  allTime: object<AdminAllTime>({ accounts: num, joinedThisMonth: num, extensions: num, guestsThisMonth: num, guestsLookedUp: num, guestLookups: num }),
  budget: nullable(budget), personalPerDay: nullable(num), heldKeys: optional(nullable(object<HeldKeyCounts>({ total: num, paused: num, resting: num, groups: num }))),
});
const adminReport = object<AdminReport>({
  id: str<ReportId>(), at: timestamp, kind: openString, from: nullable(openString), excerpt: openString, replyTo: nullable(openString), images: num,
});
const adminReportDetail = object<AdminReportDetail>({
  id: str<ReportId>(), at: timestamp, keptUntil: timestamp, kind: openString, from: nullable(openString), message: openString, replyTo: nullable(openString),
  details: array(object<ReportDetail>({ key: openString, value: openString })),
  images: array(object<AdminReportDetail['images'][number]>({ type: openString, name: openString, bytes: num })),
});
const reportCode = refine(str<ReportId>(), (id) => /^M-[0-9A-Z]{6}$/.test(id), 'expected a report code');
/** A path segment holds a string, so the place of an image arrives as digits. */
const imageIndex: Decoder<number> = (value, ctx) =>
  (typeof value === 'string' && /^[0-9]$/.test(value) && Number(value) < REPORT_LIMITS.images ? Number(value) : fail(ctx, 'invalid_request', 'expected the place of an image'));
const adminUser = object<AdminUser>({
  user: str<UserId>(), email: nullable(openString), joinedAt: timestamp, lastActiveAt: nullable(timestamp),
  devices: object<AdminUser['devices']>({ extension: num, web: num }), lookups: num, ownKey: num, units: num, costMicroUsd: num, usedToday: num,
  saved: num, bytes: num, series: array(num),
});
const tokenRequest = tagged<TokenRequest, 'grant_type'>('grant_type', {
  authorization_code: object({ grant_type: literal('authorization_code'), code: openString, code_verifier: openString }),
  refresh_token: object({ grant_type: literal('refresh_token'), refresh_token: openString }),
  'urn:meng:grant:guest': object({ grant_type: literal('urn:meng:grant:guest') }),
});
const tokenResponse = object<TokenResponse>({
  access_token: openString, expires_in: nullable(num), refresh_token: nullable(openString), user: nullable(str<UserId>()), grant: nullable(str<GrantId>()),
});

interface QueryField<T> { read(raw: string | undefined, ctx: Ctx): T; write(value: T): string | undefined }
type QueryShape<T> = { [K in keyof T]-?: QueryField<T[K]> };
const cursorParam = <T extends string>(): QueryField<T | null> => ({
  read: (raw) => (raw === undefined ? null : raw as T),
  write: (value) => value ?? undefined,
});
const limitParam: QueryField<number> = {
  read: (raw, ctx) => {
    if (raw === undefined) return BATCH.page;
    const n = /^[0-9]+$/.test(raw) ? Number(raw) : 0;
    return n > 0 ? Math.min(n, BATCH.page) : fail(ctx, 'invalid_request', 'expected a positive integer');
  },
  write: (value) => String(value),
};
const param = <T extends string>(decode: Decoder<T>): QueryField<T> => ({
  read: (raw, ctx) => (raw === undefined ? fail(ctx, 'invalid_request', 'missing parameter') : decode(raw, ctx)),
  write: (value) => value,
});
const optionalParam = <T extends string>(decode: Decoder<T>): QueryField<T | undefined> => ({
  read: (raw, ctx) => (raw === undefined ? undefined : decode(raw, ctx)),
  write: (value) => value,
});
const listParam = <T extends string>(decode: Decoder<T>): QueryField<T[] | undefined> => ({
  read: (raw, ctx) => (raw === undefined ? undefined : raw === '' ? [] : raw.split(',').map((item, index) => decode(item, at(ctx, index)))),
  write: (value) => value?.join(','),
});
function readQuery<T>(shape: QueryShape<T>, query: URLSearchParams): T {
  const seen = new Set<string>();
  for (const key of query.keys()) {
    if (!Object.hasOwn(shape, key)) fail(at(STRICT, key), 'invalid_request', 'unknown parameter');
    if (seen.has(key)) fail(at(STRICT, key), 'invalid_request', 'repeated parameter');
    seen.add(key);
  }
  const fields = Object.entries(shape as Record<string, QueryField<unknown>>);
  const out = fields.map(([key, field]) => [key, field.read(query.get(key) ?? undefined, at(STRICT, key))] as const);
  return Object.fromEntries(out.filter(([, value]) => value !== undefined)) as T;
}

type RequestCodec<T> = [T] extends [null] ? { in: 'none' }
  : { in: 'body'; decode: Decoder<T> } | { in: 'query'; shape: QueryShape<T> } | { in: 'path'; shape: { [K in keyof T]: Decoder<T[K]> } };
type ResponseCodec<T> = [T] extends [null] ? { in: 'none' } : [T] extends [AsyncIterable<LookupEvent>] ? { in: 'stream' } : { in: 'body'; decode: Decoder<T> };
type RouteCodec<R extends RouteName> = { request: RequestCodec<Routes[R]['request']>; response: ResponseCodec<Routes[R]['response']> };
const ROUTES: { [R in RouteName]: RouteCodec<R> } = {
  'POST /v1/lookups': { request: { in: 'body', decode: object<Routes['POST /v1/lookups']['request']>({ capture, force: bool, save: optional(bool) }) }, response: { in: 'stream' } },
  'POST /v1/translations': {
    request: { in: 'body', decode: sentenceDraft }, response: { in: 'body', decode: object<SentenceTranslation>({ translation: str(LIMITS.raw), payer: openString }) },
  },
  'POST /v1/drafts': {
    request: { in: 'body', decode: object({ drafts: array(draft, BATCH.drafts) }) },
    response: { in: 'body', decode: object<PushDraftsResult>({ verdicts: array(draftVerdict), entities: entities(entity) }) },
  },
  'POST /v1/usage': { request: { in: 'body', decode: object({ entries: array(usageReport, BATCH.usage) }) }, response: { in: 'none' } },
  'POST /v1/changes': {
    request: { in: 'body', decode: object({ changes: array(change, BATCH.changes) }) },
    response: { in: 'body', decode: object<AppendResult>({ results: array(changeResult), entities: entities(entity) }) },
  },
  'GET /v1/sync': {
    request: { in: 'query', shape: { cursor: cursorParam<SyncCursor>(), limit: limitParam } },
    response: { in: 'body', decode: object<SyncPage>({ entities: entities(entity), cursor: str<SyncCursor>(), more: bool, head: nullable(vaultHead) }) },
  },
  'GET /v1/words': {
    request: {
      in: 'query',
      shape: {
        cursor: cursorParam(), limit: limitParam, statuses: listParam(oneOf(WORD_STATUSES)), search: optionalParam(str()),
        sort: param(oneOf<WordQuery['sort']>({ most_looked: true, recent: true, alpha: true })),
      },
    },
    response: { in: 'body', decode: page(wordSummary) },
  },
  'GET /v1/words/{lemma}': {
    request: { in: 'path', shape: { lemma: lemmaKeyOnly } },
    response: { in: 'body', decode: object<WordDetail>({ summary: wordSummary, forms: array(str<WordKey>()), dictionary: array(dictionaryEntry) }) },
  },
  'GET /v1/lookups': {
    request: {
      in: 'query',
      shape: {
        cursor: cursorParam(), limit: limitParam, mode: optionalParam(oneOf<NonNullable<LookupQuery['mode']>>({ word: true, passage: true })),
        hidden: param(oneOf<LookupQuery['hidden']>({ exclude: true, include: true, only: true })), search: optionalParam(str()),
        page: optionalParam(str(LIMITS.url)), lemma: optionalParam(lemmaKeyOnly),
      },
    },
    response: { in: 'body', decode: page(lookup) },
  },
  'GET /v1/ignore-rules': { request: { in: 'query', shape: { cursor: cursorParam(), limit: limitParam } }, response: { in: 'body', decode: page(ignoreRule) } },
  'GET /v1/vault/export': {
    request: { in: 'query', shape: { cursor: cursorParam() } },
    response: { in: 'body', decode: object<ExportPage>({ entities: entities(importEntity), next: nullable(openString), complete: bool }) },
  },
  'POST /v1/vault/import': {
    request: { in: 'body', decode: object({ entities: entities(importEntity, BATCH.entities) }) },
    response: {
      in: 'body',
      decode: object<ImportResult>({
        added: num, rejected: array(object<ImportResult['rejected'][number]>({ index: num, code: openString })), entities: entities(entity),
      }),
    },
  },
  'GET /v1/me': { request: { in: 'none' }, response: { in: 'body', decode: me } },
  'POST /v1/me/delete': { request: { in: 'body', decode: object({ confirm: literal('delete') }) }, response: { in: 'none' } },
  'GET /v1/grants': { request: { in: 'none' }, response: { in: 'body', decode: array(grantView) } },
  'DELETE /v1/grants/{id}': { request: { in: 'path', shape: { id: refine(str<GrantId>(), (id) => id !== '', 'empty grant id') } }, response: { in: 'none' } },
  'GET /v1/held-key': { request: { in: 'none' }, response: { in: 'body', decode: heldKeyStatus } },
  'POST /v1/held-key': { request: { in: 'body', decode: heldKeyDeposit }, response: { in: 'body', decode: heldKeyStatus } },
  'POST /v1/held-key/change': { request: { in: 'body', decode: object<HeldKeyChange>({ paused: optional(bool), capMicroUsd: optional(whole()) }) }, response: { in: 'body', decode: heldKeyStatus } },
  'DELETE /v1/held-key': { request: { in: 'none' }, response: { in: 'body', decode: heldKeyStatus } },
  'GET /v1/group': { request: { in: 'none' }, response: { in: 'body', decode: groupStatus } },
  'POST /v1/group': {
    request: { in: 'body', decode: object<GroupDraft>({ name: groupName, lead: groupName, size: whole(), perDay: whole() }) }, response: { in: 'body', decode: groupStatus },
  },
  'DELETE /v1/group': { request: { in: 'none' }, response: { in: 'body', decode: groupStatus } },
  'POST /v1/group/change': {
    request: { in: 'body', decode: object<GroupChange>({ paused: optional(bool), size: optional(whole()), perDay: optional(whole()) }) },
    response: { in: 'body', decode: groupStatus },
  },
  'POST /v1/group/invite': { request: { in: 'none' }, response: { in: 'body', decode: groupStatus } },
  'POST /v1/group/remove': { request: { in: 'body', decode: object({ member: str<MemberId>(64) }) }, response: { in: 'body', decode: groupStatus } },
  'POST /v1/group/join': { request: { in: 'body', decode: object<GroupJoin>({ code: inviteCode, name: groupName, leave: bool }) }, response: { in: 'body', decode: groupStatus } },
  'POST /v1/group/leave': { request: { in: 'none' }, response: { in: 'body', decode: groupStatus } },
  'POST /v1/group/use': { request: { in: 'body', decode: object({ uses: bool }) }, response: { in: 'body', decode: groupStatus } },
  'GET /v1/invites/{code}': {
    request: { in: 'path', shape: { code: inviteCode } },
    response: { in: 'body', decode: object<GroupInvite>({ id: str<GroupId>(), name: openString, lead: openString, size: num, perDay: num, full: bool }) },
  },
  'GET /v1/budget': { request: { in: 'none' }, response: { in: 'body', decode: budget } },
  'POST /v1/reports': { request: { in: 'body', decode: reportDraft }, response: { in: 'body', decode: object<ReportReceipt>({ id: str<ReportId>(), keptUntil: timestamp }) } },
  'DELETE /v1/reports/{id}': { request: { in: 'path', shape: { id: reportCode } }, response: { in: 'none' } },
  'GET /v1/config': { request: { in: 'none' }, response: { in: 'body', decode: remoteConfig } },
  'GET /v1/admin/overview': { request: { in: 'query', shape: { range: param(adminRange) } }, response: { in: 'body', decode: adminOverview } },
  'GET /v1/admin/users': {
    request: { in: 'query', shape: { range: param(adminRange), cursor: cursorParam(), limit: limitParam } },
    response: { in: 'body', decode: page(adminUser) },
  },
  'GET /v1/admin/reports': { request: { in: 'query', shape: { cursor: cursorParam(), limit: limitParam } }, response: { in: 'body', decode: page(adminReport) } },
  'GET /v1/admin/reports/{id}': { request: { in: 'path', shape: { id: reportCode } }, response: { in: 'body', decode: adminReportDetail } },
  'GET /v1/admin/reports/{id}/images/{index}': {
    request: { in: 'path', shape: { id: reportCode, index: imageIndex } },
    response: { in: 'body', decode: object<AdminReportImage>({ type: openString, name: openString, data: openString }) },
  },
  'POST /oauth/token': { request: { in: 'body', decode: tokenRequest }, response: { in: 'body', decode: tokenResponse } },
  'POST /oauth/revoke': { request: { in: 'none' }, response: { in: 'none' } },
};
const TABLE = ROUTES as Record<RouteName, {
  request: { in: 'none' } | { in: 'body'; decode: Decoder<unknown> } | { in: 'query'; shape: QueryShape<Record<string, unknown>> }
    | { in: 'path'; shape: Record<string, Decoder<unknown>> };
  response: { in: 'none' } | { in: 'stream' } | { in: 'body'; decode: Decoder<unknown> };
}>;
