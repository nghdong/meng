import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TokenUsage } from '@meng/domain';
import { askedFor } from './provider.ts';

export const FAKE_USAGE: TokenUsage = { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 };

export function fakeAnswer(request: { system: string; user: string }): string[] {
  const text = /<(page-[0-9a-f]+)>([\s\S]*?)<\/\1>/.exec(request.user)?.[2] ?? '?';
  return {
    word: [`Nghĩa: nghĩa của ${text}\n`, `Từ gốc: ${text.toLowerCase()}\n`, `Giải thích: "${text}" trong câu này.\n`, `Dịch câu: câu có "${text}".`],
    passage: [`Bản dịch của `, `"${text}".`],
    phrase: ['Cách nói: honest\nPhiên âm: /ˈɒnɪst/\nNghĩa: thật thà\n', `Khi dùng: Khi muốn nói "${text}".\n`, "Ví dụ: She's **honest**.\nDịch ví dụ: Cô ấy thật thà.\n"],
    sentence: ['Bản tiếng Anh: The English of it.\n', `Khi dùng: Khi muốn nói "${text}".`],
  }[askedFor(request.system)];
}

export interface ProviderRequest { method: string; path: string; apiKey: string | null; model: string | null; body: unknown }
export interface FakeAnthropic { url: string; requests: ProviderRequest[]; close(): Promise<void> }

export async function fakeAnthropic(options: { delayMs?: number; host?: string; port?: number; log?: (line: string) => void } = {}): Promise<FakeAnthropic> {
  const requests: ProviderRequest[] = [];
  const server = createServer((incoming, outgoing) => {
    let body = '';
    incoming.setEncoding('utf8');
    incoming.on('data', (chunk: string) => { body += chunk; });
    incoming.on('end', () => {
      let parsed: { model?: unknown; system?: unknown; messages?: Array<{ content?: unknown }> } = {};
      try {
        parsed = JSON.parse(body) as typeof parsed;
      } catch {
        parsed = {};
      }
      const key = incoming.headers['x-api-key'];
      const request = { method: incoming.method ?? '', path: incoming.url ?? '', apiKey: typeof key === 'string' ? key : null, model: typeof parsed.model === 'string' ? parsed.model : null, body: parsed };
      requests.push(request);
      options.log?.(`fake-anthropic ${request.method} ${request.path} model=${request.model ?? '-'}`);
      if (incoming.method !== 'POST' || incoming.url !== '/v1/messages') {
        outgoing.writeHead(404).end();
        return;
      }
      const chunks = fakeAnswer({ system: String(parsed.system ?? ''), user: String(parsed.messages?.[0]?.content ?? '') });
      void stream(outgoing, chunks, options.delayMs ?? 0);
    });
  });
  const host = options.host ?? '127.0.0.1';
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, host, () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${host}:${port}`, requests,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

async function stream(outgoing: ServerResponse, chunks: string[], delayMs: number): Promise<void> {
  const send = (event: string, data: unknown): void => { outgoing.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  outgoing.writeHead(200, { 'content-type': 'text/event-stream' });
  send('message_start', { type: 'message_start', message: { usage: { input_tokens: FAKE_USAGE.input, output_tokens: 1 } } });
  for (const text of chunks) {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (outgoing.destroyed) return;
    send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
  }
  send('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: FAKE_USAGE.output } });
  send('message_stop', { type: 'message_stop' });
  outgoing.end();
}

/** Usage: `bun tests/fakes/anthropic.ts [--port 8080] [--delay-ms 0]`. Listens on 0.0.0.0 and prints one line per request. */
if (import.meta.main) {
  const { parseArgs } = await import('node:util');
  const { values } = parseArgs({ options: { port: { type: 'string', default: '8080' }, 'delay-ms': { type: 'string', default: '0' } } });
  const fake = await fakeAnthropic({ host: '0.0.0.0', port: Number(values.port), delayMs: Number(values['delay-ms']), log: (line) => console.log(line) });
  console.log(`fake-anthropic listening on ${fake.url} delay-ms=${values['delay-ms']}`);
  process.once('SIGTERM', () => { void fake.close().then(() => process.exit(0)); });
}
