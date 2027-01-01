import type { Capture, LookupKeys, ProviderId, TokenUsage } from '@meng/domain';
import { LIMITS } from '@meng/domain';
import type { ExplainEvent } from '@meng/prompt';
import { buildPrompt, contractOf, promptInputOf } from '@meng/prompt';

export type ProviderEvent = { type: 'text'; text: string } | { type: 'end'; usage: TokenUsage; stop: 'complete' | 'max_tokens' | 'refused' };
export interface ProviderAdapter {
  id: ProviderId;
  defaultModel: string;
  models: readonly string[];
  stream(request: { model: string; effort: 'low'; system: string; user: string; maxTokens: number }, credentials: { apiKey: string }, signal: AbortSignal): AsyncIterable<ProviderEvent>;
  costMicroUsd(model: string, usage: TokenUsage): number | null;
  /** Whether the vendor takes the key, asked with a request that costs nothing: the list of models. */
  check(credentials: { apiKey: string }, signal: AbortSignal): Promise<KeyCheck>;
}
/** 'unreachable': the vendor did not say yes or no, so the key may still be good. */
export type KeyCheck = 'ok' | 'key_rejected' | 'unreachable';
async function checkWith(send: () => Promise<Response>, rejected: (status: number, text: string) => boolean): Promise<KeyCheck> {
  let response: Response;
  try {
    response = await send();
  } catch {
    return 'unreachable';
  }
  if (response.ok) {
    await response.body?.cancel().catch(() => {});
    return 'ok';
  }
  const text = await response.text().catch(() => '');
  return rejected(response.status, text) ? 'key_rejected' : 'unreachable';
}
export class ProviderError extends Error {
  readonly code: Extract<ExplainEvent, { type: 'failed' }>['code'];
  readonly sent: boolean;
  /** The key's account has no money or limit left. */
  readonly spent: boolean;
  constructor(code: ProviderError['code'], sent: boolean, message: string, spent = false) {
    super(message);
    this.code = code;
    this.sent = sent;
    this.spent = spent;
  }
}

export const ANTHROPIC_API_URL = 'https://api.anthropic.com';
const ANTHROPIC_VERSION = '2026-10-21';
const ANTHROPIC_PRICES: Record<string, TokenUsage> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};
export function anthropicAt(baseUrl: string): ProviderAdapter {
  const root = baseUrl.replace(/\/+$/, '');
  const endpoint = `${root}/v1/messages`;
  return {
    id: 'anthropic',
    defaultModel: 'claude-haiku-5-5',
    models: Object.keys(ANTHROPIC_PRICES),
    stream: (request, credentials, signal) => anthropicStream(endpoint, request, credentials, signal),
    check: ({ apiKey }, signal) => checkWith(
      () => fetch(`${root}/v1/models?limit=1`, { signal, redirect: 'error', headers: { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION, 'anthropic-dangerous-direct-browser-access': 'true' } }),
      refusesKey,
    ),
    costMicroUsd(model, usage) {
      const price = ANTHROPIC_PRICES[model];
      if (price === undefined) return null;
      return Math.round(usage.input * price.input + usage.output * price.output + usage.cacheRead * price.cacheRead + usage.cacheWrite * price.cacheWrite);
    },
  };
}
export const anthropicAdapter: ProviderAdapter = anthropicAt(ANTHROPIC_API_URL);

async function* anthropicStream(
  endpoint: string, request: Parameters<ProviderAdapter['stream']>[0], { apiKey }: { apiKey: string }, signal: AbortSignal,
): AsyncIterable<ProviderEvent> {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: {
        'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION,
        // Chrome adds `Origin` to a BYOK request from the extension. Without this header Anthropic answers 401, the same as a wrong key.
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: request.model, max_tokens: request.maxTokens, stream: true,
        system: request.system, messages: [{ role: 'user', content: request.user }],
        // Thinking tokens count against `max_tokens`, which is small for a word lookup.
        thinking: { type: 'disabled' }, output_config: { effort: request.effort },
      }),
    });
  } catch (error) {
    throw new ProviderError('provider_unavailable', signal.aborted, `anthropic: ${String(error)}`);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    const spent = isSpent(response.status, text);
    const code = refusesKey(response.status, text) ? 'key_rejected' : response.status === 400 || response.status === 404 || response.status === 413 ? 'provider_refused' : 'provider_unavailable';
    throw new ProviderError(code, false, `anthropic: HTTP ${response.status}`, spent);
  }
  if (response.body === null) throw new ProviderError('provider_unavailable', true, 'anthropic: empty body');

  const usage: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let stop: Extract<ProviderEvent, { type: 'end' }>['stop'] = 'complete';
  try {
    for await (const { event, data: text } of serverSentEvents(response.body)) {
      const data = JSON.parse(text) as AnthropicData;
      if (event === 'message_start') readUsage(usage, data.message?.usage);
      else if (event === 'content_block_delta' && data.delta?.type === 'text_delta' && typeof data.delta.text === 'string') yield { type: 'text', text: data.delta.text };
      else if (event === 'message_delta') {
        readUsage(usage, data.usage);
        const reason = data.delta?.stop_reason;
        stop = reason === 'max_tokens' ? 'max_tokens' : reason === 'refusal' ? 'refused' : 'complete';
      } else if (event === 'message_stop') {
        yield { type: 'end', usage, stop };
        return;
      } else if (event === 'error') {
        throw new ProviderError('provider_unavailable', true, `anthropic: ${JSON.stringify(data.error ?? null)}`);
      }
    }
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('provider_unavailable', true, `anthropic: ${String(error)}`);
  }
  throw new ProviderError('provider_unavailable', true, 'anthropic: the stream ended before message_stop');
}

/** Whether Anthropic says the key is no good. A 403 may also come from a proxy on the way, or from Anthropic for where the request came from, and then
 *  the key may still be good. The 400 answers a key scoped to a whole organization: every request must then name a workspace, and Meng knows none. */
function refusesKey(status: number, body: string): boolean {
  if (status === 401) return true;
  const error = errorIn(body);
  return (status === 403 && error?.type === 'permission_error')
    || (status === 400 && typeof error?.message === 'string' && error.message.includes('anthropic-workspace-id'));
}
interface AnthropicError { type?: unknown; message?: unknown; details?: { error_code?: unknown } | null }
function errorIn(body: string): AnthropicError | null {
  try {
    return (JSON.parse(body) as { error?: AnthropicError } | null)?.error ?? null;
  } catch {
    return null;
  }
}
/** Anthropic refuses a key whose account is out of money in four ways: 402, a 400 that says the credit balance is too low, a 400 that says the organization or
 *  the workspace reached its own spend limit, and a 429 whose details name the monthly limit of the tier. Any other 429 passes by itself. */
function isSpent(status: number, body: string): boolean {
  if (status === 402) return true;
  const error = errorIn(body);
  if (status === 429) return error?.details?.error_code === 'enforced_spend_limit_reached';
  return status === 400 && typeof error?.message === 'string' && /credit balance is too low|reached your specified (workspace )?API usage limits/i.test(error.message);
}

interface AnthropicData {
  message?: { usage?: AnthropicUsage }; usage?: AnthropicUsage; error?: unknown;
  delta?: { type?: string; text?: unknown; stop_reason?: unknown };
}
interface AnthropicUsage { input_tokens?: unknown; output_tokens?: unknown; cache_read_input_tokens?: unknown; cache_creation_input_tokens?: unknown }
function readUsage(usage: TokenUsage, from: AnthropicUsage | undefined): void {
  const take = (value: unknown, current: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : current);
  usage.input = take(from?.input_tokens, usage.input);
  usage.output = take(from?.output_tokens, usage.output);
  usage.cacheRead = take(from?.cache_read_input_tokens, usage.cacheRead);
  usage.cacheWrite = take(from?.cache_creation_input_tokens, usage.cacheWrite);
}
async function* serverSentEvents(body: ReadableStream<Uint8Array>): AsyncIterable<{ event: string; data: string }> {
  const decoder = new TextDecoder();
  let buffer = '';
  let event = '';
  let data = '';
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);
      if (line === '') {
        if (data !== '') yield { event, data };
        event = '';
        data = '';
      } else if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
  }
  if (data !== '') yield { event, data };
}

export const GOOGLE_API_URL = 'https://generativelanguage.googleapis.com';
/** Paid-tier prices of the Gemini API in micro USD per token. Thinking tokens are billed as output. Implicit caching has no write price. */
const GOOGLE_PRICES: Record<string, TokenUsage> = {
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0 },
  // The introductory price, which aggregators say doubles on 2027-01-01. Gemini 4 Hydrogen has no published price yet.
  'gemini-3.8-flash': { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0 },
};
export function googleAt(baseUrl: string): ProviderAdapter {
  const root = baseUrl.replace(/\/+$/, '');
  return {
    id: 'google',
    defaultModel: 'gemini-3.5-flash-lite',
    models: Object.keys(GOOGLE_PRICES),
    stream: (request, credentials, signal) => googleStream(root, request, credentials, signal),
    check: ({ apiKey }, signal) => checkWith(
      () => fetch(`${root}/v1beta/models?pageSize=1`, { signal, redirect: 'error', headers: { 'x-goog-api-key': apiKey } }),
      (status, text) => status === 401 || text.includes('API_KEY_INVALID') || (status === 403 && text.includes('PERMISSION_DENIED')),
    ),
    costMicroUsd(model, usage) {
      const price = GOOGLE_PRICES[model];
      if (price === undefined) return null;
      return Math.round(usage.input * price.input + usage.output * price.output + usage.cacheRead * price.cacheRead + usage.cacheWrite * price.cacheWrite);
    },
  };
}
export const googleAdapter: ProviderAdapter = googleAt(GOOGLE_API_URL);
/**
 * Gemini 3.5 models take `minimal` (proven on Flash-Lite, the only one Meng sends). Gemini 3.8 Flash and Gemini 4 Hydrogen answer `minimal` with 400 INVALID_ARGUMENT and take `low`
 * at the least (tried on 2026-12-15), so any other model gets `low`, which every Gemini 3 model takes.
 */
export function googleThinkingLevel(model: string): 'minimal' | 'low' {
  return model.startsWith('gemini-3.5-') ? 'minimal' : 'low';
}

async function* googleStream(
  root: string, request: Parameters<ProviderAdapter['stream']>[0], { apiKey }: { apiKey: string }, signal: AbortSignal,
): AsyncIterable<ProviderEvent> {
  let response: Response;
  try {
    response = await fetch(`${root}/v1beta/models/${encodeURIComponent(request.model)}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: request.system }] },
        contents: [{ role: 'user', parts: [{ text: request.user }] }],
        // Thinking tokens count against `maxOutputTokens`, so `effort` 'low' maps to the lowest level the model takes.
        generationConfig: { maxOutputTokens: request.maxTokens, thinkingConfig: { thinkingLevel: googleThinkingLevel(request.model) } },
      }),
    });
  } catch (error) {
    throw new ProviderError('provider_unavailable', signal.aborted, `google: ${String(error)}`);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    // Google answers a wrong key with 400 INVALID_ARGUMENT and the reason API_KEY_INVALID, not with 401.
    const badKey = response.status === 401 || response.status === 403 || text.includes('API_KEY_INVALID');
    const code = badKey ? 'key_rejected' : response.status === 400 || response.status === 404 || response.status === 413 ? 'provider_refused' : 'provider_unavailable';
    throw new ProviderError(code, false, `google: HTTP ${response.status}`);
  }
  if (response.body === null) throw new ProviderError('provider_unavailable', true, 'google: empty body');

  const usage: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let stop: Extract<ProviderEvent, { type: 'end' }>['stop'] | null = null;
  try {
    for await (const { data } of serverSentEvents(response.body)) {
      const chunk = JSON.parse(data) as GoogleChunk;
      if (chunk.error !== undefined) throw new ProviderError('provider_unavailable', true, `google: ${JSON.stringify(chunk.error)}`);
      readGoogleUsage(usage, chunk.usageMetadata);
      if (chunk.promptFeedback?.blockReason !== undefined) stop = 'refused';
      const candidate = chunk.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (part.thought !== true && typeof part.text === 'string' && part.text !== '') yield { type: 'text', text: part.text };
      }
      const reason = candidate?.finishReason;
      if (typeof reason === 'string' && reason !== 'FINISH_REASON_UNSPECIFIED') stop = reason === 'STOP' ? 'complete' : reason === 'MAX_TOKENS' ? 'max_tokens' : 'refused';
    }
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('provider_unavailable', true, `google: ${String(error)}`);
  }
  if (stop === null) throw new ProviderError('provider_unavailable', true, 'google: the stream ended before a finish reason');
  yield { type: 'end', usage, stop };
}

interface GoogleChunk {
  candidates?: Array<{ content?: { parts?: Array<{ text?: unknown; thought?: unknown }> }; finishReason?: unknown }>;
  usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown; thoughtsTokenCount?: unknown; cachedContentTokenCount?: unknown };
  promptFeedback?: { blockReason?: unknown };
  error?: unknown;
}
function readGoogleUsage(usage: TokenUsage, from: GoogleChunk['usageMetadata']): void {
  if (from === undefined) return;
  const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const cached = count(from.cachedContentTokenCount);
  // `promptTokenCount` includes the cached tokens. `input` here counts only the uncached ones, as Anthropic's `input_tokens` does.
  usage.input = Math.max(0, count(from.promptTokenCount) - cached);
  usage.cacheRead = cached;
  usage.output = count(from.candidatesTokenCount) + count(from.thoughtsTokenCount);
}

/** `maxTokens`: a lower cap on the answer than the prompt's own. */
export async function* explain(request: {
  adapter: ProviderAdapter; apiKey: string; model: string; capture: Capture; keys: LookupKeys; signal: AbortSignal; maxTokens?: number;
}): AsyncIterable<ExplainEvent> {
  const { adapter, apiKey, model, capture, keys, signal, maxTokens = Infinity } = request;
  let wrote = false;
  let failure: Extract<ExplainEvent, { type: 'failed' }> = { type: 'failed', code: 'provider_unavailable', sent: true };
  try {
    const prompt = buildPrompt(contractOf(capture, keys), promptInputOf(capture, keys));
    let raw = '';
    let room: number = LIMITS.raw;
    let cut = false;
    for await (const event of adapter.stream({ model, effort: 'low', system: prompt.system, user: prompt.user, maxTokens: Math.min(prompt.maxTokens, maxTokens) }, { apiKey }, signal)) {
      if (event.type === 'end') {
        yield { type: 'end', raw, contract: prompt.contract, usage: event.usage, stop: cut ? 'max_tokens' : event.stop };
        return;
      }
      wrote ||= event.text !== '';
      if (cut) continue;
      const points = Array.from(event.text);
      const text = points.length <= room ? event.text : points.slice(0, room).join('');
      cut = points.length > room;
      room -= Math.min(points.length, room);
      raw += text;
      for (const section of prompt.parser.push(text)) yield { type: 'section', ...section };
    }
  } catch (error) {
    if (error instanceof ProviderError) failure = { type: 'failed', code: error.code, sent: error.sent, ...(error.spent ? { spent: true } : {}) };
  }
  yield wrote ? { ...failure, wrote } : failure;
}
