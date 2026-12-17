import type { AgentScope, WordStatus } from '@meng/domain';
import { AGENT_SCOPES, WORD_STATUSES } from '@meng/domain';

/** The JSON an AI client sends and reads: its OAuth (RFC 7591 registration, RFC 6749 token, RFC 8414 and RFC 9728 metadata) and MCP over JSON-RPC.
 *  These shapes are fixed by those standards, so readers here accept fields they do not know. */

export interface Registration { redirectUris: string[]; name: string | null }
export const REGISTRATION_LIMITS = { redirectUris: 5, uri: 500, name: 60 } as const;
export function readRegistration(body: unknown): Registration | null {
  if (!isRecord(body) || !Array.isArray(body.redirect_uris)) return null;
  const uris = body.redirect_uris;
  if (uris.length === 0 || uris.length > REGISTRATION_LIMITS.redirectUris) return null;
  if (!uris.every((uri) => typeof uri === 'string' && uri.length <= REGISTRATION_LIMITS.uri)) return null;
  const name = typeof body.client_name === 'string' ? body.client_name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, REGISTRATION_LIMITS.name) : '';
  return { redirectUris: uris as string[], name: name === '' ? null : name };
}
export function writeRegistration(client: { clientId: string; issuedAt: number; name: string; redirectUris: string[] }): string {
  return JSON.stringify({
    client_id: client.clientId, client_id_issued_at: client.issuedAt, client_name: client.name, redirect_uris: client.redirectUris,
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
  });
}

export type AgentTokenRequest =
  | { grant_type: 'authorization_code'; code: string; code_verifier: string; redirect_uri: string; client_id: string }
  | { grant_type: 'refresh_token'; refresh_token: string; client_id: string };
export type OAuthErrorCode = 'invalid_request' | 'invalid_grant' | 'invalid_client' | 'unsupported_grant_type' | 'invalid_target' | 'access_denied';
export interface OAuthError { error: OAuthErrorCode; description: string }
/** The token endpoint takes `application/x-www-form-urlencoded`, as RFC 6749 says; `form` holds its fields. */
export function readAgentTokenRequest(form: URLSearchParams): AgentTokenRequest | OAuthError {
  const field = (name: string): string | null => {
    const value = form.get(name);
    return value === null || value === '' ? null : value;
  };
  const clientId = field('client_id');
  if (clientId === null) return { error: 'invalid_client', description: 'client_id is required' };
  switch (form.get('grant_type')) {
    case 'authorization_code': {
      const code = field('code');
      const verifier = field('code_verifier');
      const redirect = field('redirect_uri');
      if (code === null || verifier === null || redirect === null) return { error: 'invalid_request', description: 'code, code_verifier and redirect_uri are required' };
      return { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, client_id: clientId };
    }
    case 'refresh_token': {
      const token = field('refresh_token');
      if (token === null) return { error: 'invalid_request', description: 'refresh_token is required' };
      return { grant_type: 'refresh_token', refresh_token: token, client_id: clientId };
    }
    default:
      return { error: 'unsupported_grant_type', description: 'grant_type must be authorization_code or refresh_token' };
  }
}
export function writeAgentToken(token: { accessToken: string; expiresIn: number; refreshToken: string; scopes: readonly AgentScope[] }): string {
  return JSON.stringify({
    access_token: token.accessToken, token_type: 'Bearer', expires_in: token.expiresIn, refresh_token: token.refreshToken, scope: token.scopes.join(' '),
  });
}
export const writeOAuthError = ({ error, description }: OAuthError): string => JSON.stringify({ error, error_description: description });

/** Space-separated, as OAuth writes it. A scope this server does not know is dropped; 'vault.read' is always kept. */
export function readScopes(scope: string | null): AgentScope[] {
  const asked = new Set(scope === null ? AGENT_SCOPES : scope.split(' '));
  return AGENT_SCOPES.filter((one) => one === 'vault.read' || asked.has(one));
}

export function writeResourceMetadata(metadata: { resource: string; issuer: string; name: string }): string {
  return JSON.stringify({
    resource: metadata.resource, authorization_servers: [metadata.issuer], scopes_supported: AGENT_SCOPES, bearer_methods_supported: ['header'],
    resource_name: metadata.name,
  });
}
export function writeServerMetadata(issuer: string, paths: { authorize: string; token: string; register: string }): string {
  return JSON.stringify({
    issuer, authorization_endpoint: issuer + paths.authorize, token_endpoint: issuer + paths.token, registration_endpoint: issuer + paths.register,
    response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], scopes_supported: AGENT_SCOPES, authorization_response_iss_parameter_supported: true,
  });
}

/** The MCP revisions this server speaks, newest first. `initialize` answers the client's own revision when it is here, else the newest. */
export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;
export type RpcId = string | number;
export type RpcMessage =
  | { kind: 'request'; id: RpcId; method: string; params: Record<string, unknown> }
  | { kind: 'notification'; method: string }
  | { kind: 'response' };
export function readRpc(body: unknown): RpcMessage | null {
  if (!isRecord(body) || body.jsonrpc !== '2.0') return null;
  if (typeof body.method !== 'string') return 'result' in body || 'error' in body ? { kind: 'response' } : null;
  if (!('id' in body)) return { kind: 'notification', method: body.method };
  const { id } = body;
  if (typeof id !== 'string' && !(typeof id === 'number' && Number.isFinite(id))) return null;
  const params = body.params === undefined ? {} : body.params;
  return isRecord(params) ? { kind: 'request', id, method: body.method, params } : null;
}
export const RPC_ERRORS = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;
export const writeRpcResult = (id: RpcId, result: unknown): string => JSON.stringify({ jsonrpc: '2.0', id, result });
export const writeRpcError = (id: RpcId | null, code: number, message: string): string => JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
export function initializeResult(asked: unknown, server: { name: string; version: string; instructions: string }): unknown {
  const version = MCP_VERSIONS.find((one) => one === asked) ?? MCP_VERSIONS[0];
  return { protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: { name: server.name, version: server.version }, instructions: server.instructions };
}
/** What a tool hands back to the AI: one text block of JSON, which every MCP client shows to its model. */
export const toolResult = (value: unknown, isError = false): unknown => ({ content: [{ type: 'text', text: JSON.stringify(value) }], isError });

export const SORTS = ['recent', 'most_looked', 'alpha'] as const;
export type ToolCall =
  | { tool: 'list_words'; status: WordStatus | null; search: string | null; sort: (typeof SORTS)[number]; limit: number; cursor: string | null }
  | { tool: 'get_word'; word: string }
  | { tool: 'list_lookups'; search: string | null; mode: 'word' | 'passage' | null; since: number | null; limit: number; cursor: string | null }
  | { tool: 'set_word_status'; word: string; status: WordStatus };
export type ToolName = ToolCall['tool'];
/** At most this many rows per call, well under `BATCH.page`, so one answer stays a small part of the AI's context. */
export const TOOL_PAGE = 100;
const TOOL_TEXT = 200;

const statusSchema = { type: 'string', enum: WORD_STATUSES, description: 'learning: still learning it. known: the user knows it. skipped: the user does not want to learn it.' };
const pageSchema = {
  limit: { type: 'integer', minimum: 1, maximum: TOOL_PAGE, description: `How many rows, 1 to ${TOOL_PAGE}. Default 30.` },
  cursor: { type: 'string', description: 'The `next` value of the previous answer, to read the next page.' },
};
export const TOOLS: ReadonlyArray<{ name: ToolName; title: string; description: string; inputSchema: unknown; annotations: unknown }> = [
  {
    name: 'list_words', title: 'List saved words',
    description: 'Lists the English words the user looked up while reading with Meng, one row per word (lemma): its status, the latest meaning in Vietnamese, how many times it was looked up and when last. Use it to find what to review, quiz or practise.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        status: statusSchema, search: { type: 'string', description: 'Only words whose text or looked-up sentence contains this.' },
        sort: { type: 'string', enum: SORTS, description: 'recent (default): last looked up first. most_looked: looked up in the most sentences first. alpha: A to Z.' },
        ...pageSchema,
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_word', title: 'Get one word',
    description: 'One saved word with every sentence the user met it in, the page each came from, the meaning and the explanation Meng gave each time. Use it to explain a word in the context the user actually read.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['word'], properties: { word: { type: 'string', description: 'The word, as list_words gives it.' } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'list_lookups', title: 'List lookups',
    description: 'Every lookup in time order, newest first, words and passages alike: what the user selected, its sentence, the meaning or translation, the page and the time. Use it for questions about a period, such as this week.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        search: { type: 'string', description: 'Only lookups whose text, sentence or meaning contains this.' },
        mode: { type: 'string', enum: ['word', 'passage'], description: 'Only word lookups, or only passage lookups.' },
        since: { type: 'string', description: 'An ISO 8601 date or time. Only lookups made at or after it.' },
        ...pageSchema,
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'set_word_status', title: 'Set a word status',
    description: 'Marks a saved word as learning, known or skipped, as the user asks. Meng stops underlining known and skipped words on the pages the user reads. The user can change it back at any time.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['word', 'status'], properties: { word: { type: 'string' }, status: statusSchema } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

/** `params` of a `tools/call` request. A string is a message for the AI about what it sent wrong. */
export function readToolCall(params: Record<string, unknown>): ToolCall | string {
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!isRecord(args)) return 'arguments must be an object';
  const text = (key: string, required = false): string | null | Error => {
    const value = args[key];
    if (value === undefined || value === null || value === '') return required ? new Error(`${key} is required`) : null;
    return typeof value === 'string' && value.length <= TOOL_TEXT ? value : new Error(`${key} must be a string of at most ${TOOL_TEXT} characters`);
  };
  const member = <T extends string>(key: string, members: readonly T[], fallback: T | null): T | null | Error => {
    const value = args[key];
    if (value === undefined || value === null) return fallback;
    return typeof value === 'string' && (members as readonly string[]).includes(value) ? value as T : new Error(`${key} must be one of ${members.join(', ')}`);
  };
  const limit = (): number | Error => {
    const value = args.limit;
    if (value === undefined || value === null) return 30;
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= TOOL_PAGE ? value : new Error(`limit must be an integer from 1 to ${TOOL_PAGE}`);
  };
  const first = (...values: unknown[]): string | null => {
    const failed = values.find((value) => value instanceof Error);
    return failed instanceof Error ? failed.message : null;
  };
  switch (params.name) {
    case 'list_words': {
      const [status, search, sort, count, cursor] = [member('status', WORD_STATUSES, null), text('search'), member('sort', SORTS, 'recent'), limit(), text('cursor')];
      return first(status, search, sort, count, cursor) ?? {
        tool: 'list_words', status: status as WordStatus | null, search: search as string | null, sort: sort as (typeof SORTS)[number], limit: count as number, cursor: cursor as string | null,
      };
    }
    case 'get_word': {
      const word = text('word', true);
      return first(word) ?? { tool: 'get_word', word: word as string };
    }
    case 'list_lookups': {
      const [search, mode, since, count, cursor] = [text('search'), member('mode', ['word', 'passage'] as const, null), text('since'), limit(), text('cursor')];
      const sinceAt = typeof since === 'string' ? Date.parse(since) : null;
      if (Number.isNaN(sinceAt)) return 'since must be an ISO 8601 date or time';
      return first(search, mode, since, count, cursor) ?? {
        tool: 'list_lookups', search: search as string | null, mode: mode as 'word' | 'passage' | null, since: sinceAt, limit: count as number, cursor: cursor as string | null,
      };
    }
    case 'set_word_status': {
      const [word, status] = [text('word', true), member('status', WORD_STATUSES, null)];
      if (status === null) return 'status is required';
      return first(word, status) ?? { tool: 'set_word_status', word: word as string, status: status as WordStatus };
    }
    default:
      return `there is no tool named ${JSON.stringify(params.name)}`;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
