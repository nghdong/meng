import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import type { Capture, LookupId, Timestamp, TokenUsage } from '@meng/domain';
import { LIMITS, deriveKeys } from '@meng/domain';
import type { ExplainEvent } from '@meng/prompt';
import type { ProviderAdapter, ProviderEvent } from '@meng/providers';
import { ProviderError, anthropicAdapter, anthropicAt, explain, googleAdapter, googleAt } from '@meng/providers';

const capture: Capture = {
  id: '01936f3a-0000-7000-8000-000000000001' as LookupId, text: 'ran',
  context: { sentence: 'The dog ran home.', paragraph: 'The dog ran home.', before: 'The dog ', after: ' home.' },
  page: { kind: 'web', url: 'https://example.com/a', title: 'A' }, anchor: null, capturedAt: 0 as Timestamp,
};
const keys = deriveKeys(capture);
const NO_PERMISSION = JSON.stringify({ type: 'error', error: { type: 'permission_error', message: 'Your API key does not have permission to use the specified resource.' } });
const NO_WORKSPACE = JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use. Add the header, or use an API key that is scoped to a workspace.' } });
const USAGE: TokenUsage = { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 };

async function collect(events: AsyncIterable<ExplainEvent>): Promise<ExplainEvent[]> {
  const out: ExplainEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}
function scripted(script: () => AsyncIterable<ProviderEvent>): ProviderAdapter {
  return { ...anthropicAdapter, stream: script };
}
const run = (adapter: ProviderAdapter, signal = new AbortController().signal) =>
  collect(explain({ adapter, apiKey: 'k', model: 'claude-haiku-5-5', capture, keys, signal }));

describe('explain', () => {
  test('asks the adapter for the model it was given, at low effort', async () => {
    const seen: Array<{ model: string; effort: string }> = [];
    const adapter: ProviderAdapter = {
      ...anthropicAdapter,
      async *stream(request) {
        seen.push({ model: request.model, effort: request.effort });
        yield { type: 'end', usage: USAGE, stop: 'complete' };
      },
    };
    for (const model of ['claude-haiku-5-5', 'claude-test-model']) await collect(explain({ adapter, apiKey: 'k', model, capture, keys, signal: new AbortController().signal }));
    assert.deepEqual(seen, [{ model: 'claude-haiku-5-5', effort: 'low' }, { model: 'claude-test-model', effort: 'low' }]);
  });

  test('streams sections, then one end that carries the raw text and the contract', async () => {
    const events = await run(scripted(async function* () {
      yield { type: 'text', text: 'Nghĩa: chạy\nTừ gốc: run\n' };
      yield { type: 'text', text: 'Giải thích: quá khứ.\nDịch câu: Con chó chạy về nhà.' };
      yield { type: 'end', usage: USAGE, stop: 'complete' };
    }));
    const end = events.at(-1);
    assert.deepEqual(end, { type: 'end', raw: 'Nghĩa: chạy\nTừ gốc: run\nGiải thích: quá khứ.\nDịch câu: Con chó chạy về nhà.', contract: 'word@1', usage: USAGE, stop: 'complete' });
    assert.ok(events.slice(0, -1).every((event) => event.type === 'section'));
    assert.ok(events.some((event) => event.type === 'section' && event.key === 'meaning' && event.append.startsWith('chạy')));
  });

  test('raw stops at LIMITS.raw code points, the stream is read to its usage, and the end reports max_tokens', async () => {
    let reachedEnd = false;
    const events = await run(scripted(async function* () {
      yield { type: 'text', text: 'Nghĩa: ' };
      for (let n = 0; n < 30; n++) yield { type: 'text', text: '😀'.repeat(1_000) };
      reachedEnd = true;
      yield { type: 'end', usage: USAGE, stop: 'complete' };
    }));
    const end = events.at(-1);
    assert.ok(end?.type === 'end', JSON.stringify(end?.type));
    assert.deepEqual({ points: Array.from(end.raw).length, stop: end.stop, usage: end.usage, reachedEnd }, { points: LIMITS.raw, stop: 'max_tokens', usage: USAGE, reachedEnd: true });
    const shown = events.flatMap((event) => (event.type === 'section' ? [event.append] : [])).join('');
    assert.ok(Array.from(shown).length <= LIMITS.raw);
  });

  test('turns a thrown ProviderError into one failed event with its code and sent flag', async () => {
    const events = await run(scripted(async function* () { throw new ProviderError('key_rejected', false, 'no'); }));
    assert.deepEqual(events, [{ type: 'failed', code: 'key_rejected', sent: false }]);
  });

  test('a stream that ends without an end event, or throws something else, fails as sent, and as written when text had come', async () => {
    assert.deepEqual(await run(scripted(async function* () { yield { type: 'text', text: 'Nghĩa: ' }; })), [{ type: 'failed', code: 'provider_unavailable', sent: true, wrote: true }]);
    assert.deepEqual(await run(scripted(async function* () { throw new TypeError('boom'); })), [{ type: 'failed', code: 'provider_unavailable', sent: true }]);
  });
});

type Handler = (request: IncomingMessage, body: string, response: ServerResponse) => void;
describe('anthropicAt', () => {
  let handler: Handler = () => {};
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => handler(request, body, response));
  });
  let adapter: ProviderAdapter;
  before(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    adapter = anthropicAt(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const sse = (response: ServerResponse, events: Array<[string, unknown]>) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [event, data] of events) response.write(`event: ${event}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`);
    response.end();
  };

  test('check asks for one model with the key, and reads 200 as ok, a no from Anthropic as a refused key, and anything else as unreachable', async () => {
    let seen: { path?: string; headers?: IncomingMessage['headers'] } = {};
    let status = 200;
    let answered = '{}';
    handler = (request, _body, response) => {
      seen = { path: request.url, headers: request.headers };
      response.writeHead(status, { 'content-type': 'application/json' }).end(answered);
    };
    assert.equal(await adapter.check({ apiKey: 'sk-test' }, new AbortController().signal), 'ok');
    assert.equal(seen.path, '/v1/models?limit=1');
    assert.equal(seen.headers?.['x-api-key'], 'sk-test');
    assert.equal(seen.headers?.['anthropic-dangerous-direct-browser-access'], 'true');
    status = 401;
    assert.equal(await adapter.check({ apiKey: 'sk-bad' }, new AbortController().signal), 'key_rejected');
    status = 403;
    assert.equal(await adapter.check({ apiKey: 'sk-test' }, new AbortController().signal), 'unreachable', 'a 403 may come from a proxy on the way');
    answered = NO_PERMISSION;
    assert.equal(await adapter.check({ apiKey: 'sk-test' }, new AbortController().signal), 'key_rejected');
    status = 400;
    assert.equal(await adapter.check({ apiKey: 'sk-test' }, new AbortController().signal), 'unreachable', 'any other 400 says nothing about the key');
    answered = NO_WORKSPACE;
    assert.equal(await adapter.check({ apiKey: 'sk-test' }, new AbortController().signal), 'key_rejected', 'a key scoped to the organization');
    answered = '{}';
    status = 529;
    assert.equal(await adapter.check({ apiKey: 'sk-test' }, new AbortController().signal), 'unreachable');
    assert.equal(await anthropicAt('http://127.0.0.1:9').check({ apiKey: 'sk-test' }, new AbortController().signal), 'unreachable');
  });

  test('posts the prompt at low effort with no sampling fields, and reads text, usage and the stop reason', async () => {
    let seen: { path?: string; headers?: IncomingMessage['headers']; body?: Record<string, unknown> } = {};
    handler = (request, body, response) => {
      seen = { path: request.url, headers: request.headers, body: JSON.parse(body) };
      sse(response, [
        ['message_start', { type: 'message_start', message: { usage: { input_tokens: 40, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 } } }],
        ['ping', { type: 'ping' }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Nghĩa: ' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'chạy' } }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 12 } }],
        ['message_stop', { type: 'message_stop' }],
      ]);
    };
    const events: ProviderEvent[] = [];
    for await (const event of adapter.stream({ model: 'claude-haiku-5-5', effort: 'low', system: 'S', user: 'U', maxTokens: 1024 }, { apiKey: 'sk-test' }, new AbortController().signal)) events.push(event);
    assert.deepEqual(events, [
      { type: 'text', text: 'Nghĩa: ' }, { type: 'text', text: 'chạy' },
      { type: 'end', usage: { input: 40, output: 12, cacheRead: 3, cacheWrite: 0 }, stop: 'max_tokens' },
    ]);
    assert.equal(seen.path, '/v1/messages');
    assert.equal(seen.headers?.['x-api-key'], 'sk-test');
    assert.equal(seen.headers?.['anthropic-dangerous-direct-browser-access'], 'true');
    assert.deepEqual(seen.body, {
      model: 'claude-haiku-5-5', max_tokens: 1024, stream: true, system: 'S', messages: [{ role: 'user', content: 'U' }],
      thinking: { type: 'disabled' }, output_config: { effort: 'low' },
    });
  });

  const failureOf = async (signal = new AbortController().signal): Promise<ProviderError> => {
    try {
      for await (const _ of adapter.stream({ model: 'claude-haiku-5-5', effort: 'low', system: 'S', user: 'U', maxTokens: 8 }, { apiKey: 'k' }, signal)) {}
    } catch (error) {
      assert.ok(error instanceof ProviderError);
      return error;
    }
    assert.fail('the stream did not fail');
  };

  test('an HTTP error was not billed: sent is false, and the status picks the code', async () => {
    const cases = [
      [401, '{}', 'key_rejected'], [403, NO_PERMISSION, 'key_rejected'], [403, '{}', 'provider_unavailable'], [403, '<html>blocked</html>', 'provider_unavailable'], [403, 'null', 'provider_unavailable'],
      [400, NO_WORKSPACE, 'key_rejected'], [400, '{}', 'provider_refused'], [429, '{}', 'provider_unavailable'], [529, '{}', 'provider_unavailable'],
    ] as const;
    for (const [status, body, code] of cases) {
      handler = (_request, _body, response) => { response.writeHead(status).end(body); };
      const error = await failureOf();
      assert.deepEqual([error.code, error.sent], [code, false], `HTTP ${status} ${body}`);
    }
  });

  test('a redirect is not followed, so the key goes nowhere else', async () => {
    const paths: Array<string | undefined> = [];
    handler = (request, _body, response) => {
      paths.push(request.url);
      response.writeHead(307, { location: '/elsewhere' }).end();
    };
    assert.equal((await failureOf()).code, 'provider_unavailable');
    assert.deepEqual(paths, ['/v1/messages']);
  });

  test('an account with no money or limit left is told from a passing refusal', async () => {
    const error = (message: string, details?: object) => JSON.stringify({ type: 'error', error: { type: 'some_error', message, ...(details === undefined ? {} : { details }) } });
    const cases: Array<[number, string, boolean]> = [
      [402, error('Billing problem'), true],
      [400, error('Your credit balance is too low to access the Anthropic API.'), true],
      [400, error('You have reached your specified API usage limits. You will regain access on 2027-01-01.'), true],
      [400, error('You have reached your specified workspace API usage limits.'), true],
      [429, error('Monthly spend limit', { error_code: 'enforced_spend_limit_reached' }), true],
      [429, error('Number of request tokens has exceeded your per-minute rate limit'), false],
      [429, 'not json', false],
      [400, error('max_tokens: must be positive'), false],
      [401, error('credit balance is too low'), false],
      [529, error('Overloaded'), false],
    ];
    for (const [status, body, spent] of cases) {
      handler = (_request, _body, response) => { response.writeHead(status, { 'content-type': 'application/json' }).end(body); };
      assert.equal((await failureOf()).spent, spent, `HTTP ${status} ${body}`);
    }
  });

  test('an error event or a cut after the response started is sent', async () => {
    handler = (_request, _body, response) => sse(response, [['message_start', { message: { usage: { input_tokens: 1 } } }], ['error', { error: { type: 'overloaded_error' } }]]);
    const error = await failureOf();
    assert.deepEqual([error.code, error.sent], ['provider_unavailable', true]);
    handler = (_request, _body, response) => sse(response, [['message_start', { message: { usage: { input_tokens: 1 } } }]]);
    assert.equal((await failureOf()).sent, true);
  });

  test('an abort after the request left is sent; a refused connection is not', async () => {
    handler = () => {};
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    assert.equal((await failureOf(controller.signal)).sent, true);

    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const refused = anthropicAt(`http://127.0.0.1:${port}`);
    try {
      for await (const _ of refused.stream({ model: 'm', effort: 'low', system: '', user: '', maxTokens: 1 }, { apiKey: 'k' }, new AbortController().signal)) {}
      assert.fail('the stream did not fail');
    } catch (error) {
      assert.ok(error instanceof ProviderError);
      assert.deepEqual([error.code, error.sent], ['provider_unavailable', false]);
    }
    server.closeAllConnections();
  });

  test('prices Haiku 5.5 in micro USD and knows no other model', () => {
    assert.equal(adapter.costMicroUsd('claude-haiku-5-5', { input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 }), 600);
    assert.equal(adapter.costMicroUsd('claude-unknown', USAGE), null);
    assert.deepEqual(adapter.models, ['claude-haiku-5-5']);
    assert.equal(anthropicAdapter.defaultModel, 'claude-haiku-5-5');
  });
});

describe('googleAt', () => {
  let handler: Handler = () => {};
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => handler(request, body, response));
  });
  let adapter: ProviderAdapter;
  before(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    adapter = googleAt(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const sse = (response: ServerResponse, chunks: unknown[]) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\r\n\r\n`);
    response.end();
  };
  test('check lists one model with the key, and reads API_KEY_INVALID as a refused key even under 400', async () => {
    let seen: { path?: string; key?: string | string[] } = {};
    let reply: [number, string] = [200, '{"models":[]}'];
    handler = (request, _body, response) => {
      seen = { path: request.url, key: request.headers['x-goog-api-key'] };
      response.writeHead(reply[0], { 'content-type': 'application/json' }).end(reply[1]);
    };
    assert.equal(await adapter.check({ apiKey: 'g-test' }, new AbortController().signal), 'ok');
    assert.deepEqual(seen, { path: '/v1beta/models?pageSize=1', key: 'g-test' });
    reply = [400, '{"error":{"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}'];
    assert.equal(await adapter.check({ apiKey: 'g-bad' }, new AbortController().signal), 'key_rejected');
    reply = [400, '{"error":{"status":"FAILED_PRECONDITION","message":"User location is not supported"}}'];
    assert.equal(await adapter.check({ apiKey: 'g-test' }, new AbortController().signal), 'unreachable');
  });
  const request = { model: 'gemini-3.5-flash-lite', effort: 'low' as const, system: 'S', user: 'U', maxTokens: 1024 };
  const events = async (): Promise<ProviderEvent[]> => {
    const out: ProviderEvent[] = [];
    for await (const event of adapter.stream(request, { apiKey: 'g-test' }, new AbortController().signal)) out.push(event);
    return out;
  };
  const failure = async (): Promise<ProviderError> => {
    try {
      await events();
    } catch (error) {
      assert.ok(error instanceof ProviderError);
      return error;
    }
    assert.fail('the stream did not fail');
  };

  test('streams the prompt with the key in a header and minimal thinking, skips thought parts, and reads usage and the finish reason', async () => {
    let seen: { path?: string; headers?: IncomingMessage['headers']; body?: Record<string, unknown> } = {};
    handler = (incoming, body, response) => {
      seen = { path: incoming.url, headers: incoming.headers, body: JSON.parse(body) };
      sse(response, [
        { candidates: [{ content: { role: 'model', parts: [{ text: 'thinking…', thought: true }] } }] },
        { candidates: [{ content: { role: 'model', parts: [{ text: 'Nghĩa: ' }] } }], usageMetadata: { promptTokenCount: 43 } },
        { candidates: [{ content: { role: 'model', parts: [{ text: 'chạy' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 43, cachedContentTokenCount: 3, candidatesTokenCount: 10, thoughtsTokenCount: 2 } },
      ]);
    };
    assert.deepEqual(await events(), [
      { type: 'text', text: 'Nghĩa: ' }, { type: 'text', text: 'chạy' },
      { type: 'end', usage: { input: 40, output: 12, cacheRead: 3, cacheWrite: 0 }, stop: 'complete' },
    ]);
    assert.equal(seen.path, '/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse');
    assert.equal(seen.headers?.['x-goog-api-key'], 'g-test');
    assert.deepEqual(seen.body, {
      systemInstruction: { parts: [{ text: 'S' }] }, contents: [{ role: 'user', parts: [{ text: 'U' }] }],
      generationConfig: { maxOutputTokens: 1024, thinkingConfig: { thinkingLevel: 'minimal' } },
    });
  });

  test('a model outside Gemini 3.5 gets thinking level low, since Gemini 3.8 Flash and Gemini 4 Hydrogen refuse minimal', async () => {
    const levels: unknown[] = [];
    handler = (incoming, body, response) => {
      levels.push([incoming.url, (JSON.parse(body) as { generationConfig: { thinkingConfig: { thinkingLevel: string } } }).generationConfig.thinkingConfig.thinkingLevel]);
      sse(response, [{ candidates: [{ content: { parts: [{ text: 'a' }] }, finishReason: 'STOP' }] }]);
    };
    for (const model of ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-35-flash']) {
      for await (const _ of adapter.stream({ ...request, model }, { apiKey: 'g-test' }, new AbortController().signal));
    }
    assert.deepEqual(levels, [
      ['/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse', 'low'],
      ['/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse', 'low'],
      ['/v1beta/models/gemini-3.5-flash:streamGenerateContent?alt=sse', 'minimal'],
      ['/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse', 'minimal'],
      ['/v1beta/models/gemini-flash-latest:streamGenerateContent?alt=sse', 'low'],
      ['/v1beta/models/gemini-35-flash:streamGenerateContent?alt=sse', 'low'],
    ]);
  });

  test('MAX_TOKENS is a cut, a safety stop or a blocked prompt is a refusal', async () => {
    handler = (_incoming, _body, response) => sse(response, [{ candidates: [{ content: { parts: [{ text: 'a' }] }, finishReason: 'MAX_TOKENS' }] }]);
    assert.deepEqual((await events()).at(-1), { type: 'end', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stop: 'max_tokens' });
    handler = (_incoming, _body, response) => sse(response, [{ candidates: [{ finishReason: 'SAFETY' }] }]);
    assert.deepEqual((await events()).map((event) => event.type === 'end' && event.stop), ['refused']);
    handler = (_incoming, _body, response) => sse(response, [{ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' }, usageMetadata: { promptTokenCount: 9 } }]);
    assert.deepEqual(await events(), [{ type: 'end', usage: { input: 9, output: 0, cacheRead: 0, cacheWrite: 0 }, stop: 'refused' }]);
  });

  test('an HTTP error was not billed, and a wrong key is key_rejected although Google answers 400', async () => {
    const invalidKey = JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } });
    for (const [status, body, code] of [
      [400, invalidKey, 'key_rejected'], [403, '{}', 'key_rejected'], [400, '{"error":{"status":"INVALID_ARGUMENT"}}', 'provider_refused'],
      [404, '{}', 'provider_refused'], [429, '{}', 'provider_unavailable'], [503, '{}', 'provider_unavailable'],
    ] as const) {
      handler = (_incoming, _body, response) => { response.writeHead(status).end(body); };
      const error = await failure();
      assert.deepEqual([error.code, error.sent], [code, false], `HTTP ${status} ${body}`);
    }
  });

  test('a stream that ends with no finish reason, or carries an error, failed after the request was sent', async () => {
    handler = (_incoming, _body, response) => sse(response, [{ candidates: [{ content: { parts: [{ text: 'Nghĩa: ' }] } }] }]);
    assert.deepEqual(await failure().then((error) => [error.code, error.sent]), ['provider_unavailable', true]);
    handler = (_incoming, _body, response) => sse(response, [{ error: { code: 500, status: 'INTERNAL' } }]);
    assert.deepEqual(await failure().then((error) => [error.code, error.sent]), ['provider_unavailable', true]);
  });

  test('prices Gemini 3.5 Flash-Lite and 3.8 Flash in micro USD, thinking tokens as output, and knows no other model', () => {
    assert.equal(adapter.costMicroUsd('gemini-3.5-flash-lite', { input: 1000, output: 1000, cacheRead: 1000, cacheWrite: 0 }), 2830);
    assert.equal(adapter.costMicroUsd('gemini-3.8-flash', { input: 1000, output: 1000, cacheRead: 1000, cacheWrite: 0 }), 4575);
    assert.equal(adapter.costMicroUsd('gemini-4-hydrogen', USAGE), null);
    assert.equal(adapter.costMicroUsd('gemini-unknown', USAGE), null);
    assert.deepEqual(adapter.models, ['gemini-3.5-flash-lite', 'gemini-3.8-flash']);
    assert.deepEqual([googleAdapter.id, googleAdapter.defaultModel], ['google', 'gemini-3.5-flash-lite']);
  });
});
