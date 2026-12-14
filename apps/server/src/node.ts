import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { App } from './app.ts';

export async function listen(app: App, port: number, host = '0.0.0.0'): Promise<{ server: Server; port: number }> {
  const server = createServer((request, response) => { void answer(app, request, response); });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  return { server, port: (server.address() as AddressInfo).port };
}

async function answer(app: App, incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
  const gone = new AbortController();
  outgoing.on('close', () => { if (!outgoing.writableFinished) gone.abort(); });
  const method = incoming.method ?? 'GET';
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
  }
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const request = new Request(new URL(incoming.url ?? '/', 'http://meng.internal'), {
    method, headers, signal: gone.signal,
    ...(hasBody ? { body: bodyOf(incoming), duplex: 'half' } : {}),
  } as RequestInit);
  let response: Response;
  try {
    response = await app.fetch(request, incoming.socket.remoteAddress ?? '');
  } catch {
    response = new Response(null, { status: 500 });
  }
  if (hasBody && !incoming.complete) await discardRest(incoming);
  const outHeaders: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => { outHeaders[name] = value; });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) outHeaders['set-cookie'] = cookies;
  outgoing.writeHead(response.status, outHeaders);
  if (response.body === null) {
    outgoing.end();
    return;
  }
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (outgoing.destroyed) break;
      if (!outgoing.write(value)) await new Promise<void>((resolve) => { outgoing.once('drain', resolve); outgoing.once('close', resolve); });
    }
  } finally {
    if (outgoing.destroyed) await reader.cancel().catch(() => {});
    outgoing.end();
  }
}

/** Closing the socket while the client is still sending makes the client see ECONNRESET instead of the response, such as a 413. */
const DISCARD_BYTES = 8 * 1_048_576;
function bodyOf(incoming: IncomingMessage): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      incoming.on('data', (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        if ((controller.desiredSize ?? 0) <= 0) incoming.pause();
      });
      incoming.once('end', () => controller.close());
      incoming.once('error', (error) => controller.error(error));
    },
    pull() { incoming.resume(); },
    cancel() { void discardRest(incoming); },
  });
}
const discarding = new WeakMap<IncomingMessage, Promise<void>>();
function discardRest(incoming: IncomingMessage): Promise<void> {
  const known = discarding.get(incoming);
  if (known !== undefined) return known;
  const done = new Promise<void>((resolve) => {
    incoming.removeAllListeners('data').removeAllListeners('end').removeAllListeners('error');
    let discarded = 0;
    incoming.on('data', (chunk: Buffer) => {
      discarded += chunk.byteLength;
      if (discarded > DISCARD_BYTES) incoming.destroy();
    });
    incoming.once('end', () => resolve());
    incoming.once('close', () => resolve());
    incoming.on('error', () => resolve());
    incoming.resume();
  });
  discarding.set(incoming, done);
  return done;
}
