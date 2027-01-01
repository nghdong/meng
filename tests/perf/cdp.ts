import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

type Params = Record<string, unknown>;
type Listener = (params: Params, sessionId: string | undefined) => void;
export interface Session {
  id: string;
  send<T = Params>(method: string, params?: Params): Promise<T>;
  /** Runs `fn` in the page's main world with `args` and returns its JSON value. A promise is awaited. */
  run<T, A extends unknown[]>(fn: (...args: A) => T | Promise<T>, ...args: A): Promise<T>;
}

/** One WebSocket to the browser, with every target attached in flat mode, so a page, the service worker and the side panel share it. */
export class Browser {
  private seq = 0;
  private readonly waiting = new Map<number, { resolve(value: Params): void; reject(error: Error): void; method: string }>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private constructor(private readonly socket: WebSocket, readonly process: ChildProcess, private readonly profile: string) {
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; method?: string; params?: Params; result?: Params; error?: { message: string }; sessionId?: string };
      if (message.id !== undefined) {
        const entry = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error) entry?.reject(new Error(`${entry.method}: ${message.error.message}`));
        else entry?.resolve(message.result ?? {});
      } else if (message.method !== undefined) {
        for (const listener of this.listeners.get(message.method) ?? []) listener(message.params ?? {}, message.sessionId);
      }
    };
  }

  /** Starts Chrome headless on a fresh profile. `--enable-unsafe-extension-debugging` lets CDP load the extension, which Chrome 137+ no longer takes from `--load-extension`.
   *  `extra`: more switches, such as the host rules that send a hostname to a local server. */
  static async launch(chrome: string, headed = false, extra: readonly string[] = []): Promise<Browser> {
    const profile = mkdtempSync(join(tmpdir(), 'meng-perf-chrome-'));
    const args = [
      `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-sandbox', '--window-size=1280,900',
      ...extra, ...(headed ? [] : ['--headless=new']), 'about:blank',
    ];
    const child = spawn(chrome, args, { stdio: 'ignore' });
    const portFile = join(profile, 'DevToolsActivePort');
    for (let tries = 0; tries < 200 && !existsSync(portFile); tries++) await sleep(50);
    if (!existsSync(portFile)) throw new Error(`Chrome did not open a debugging port: ${chrome}`);
    const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n');
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    return new Browser(socket, child, profile);
  }

  send<T = Params>(method: string, params: Params = {}, sessionId?: string): Promise<T> {
    const id = ++this.seq;
    this.socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    return new Promise((resolve, reject) => this.waiting.set(id, { resolve: resolve as (value: Params) => void, reject, method }));
  }

  on(method: string, listener: Listener): () => void {
    const set = this.listeners.get(method) ?? new Set();
    set.add(listener);
    this.listeners.set(method, set);
    return () => set.delete(listener);
  }

  async attach(targetId: string): Promise<Session> {
    const { sessionId } = await this.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    return this.session(sessionId);
  }

  session(sessionId: string): Session {
    const send = <T>(method: string, params?: Params): Promise<T> => this.send<T>(method, params, sessionId);
    return {
      id: sessionId,
      send,
      async run(fn, ...args) {
        const result = await send<{ result: { value?: unknown }; exceptionDetails?: { text: string; exception?: { description?: string } } }>('Runtime.evaluate', {
          expression: `(${fn.toString()})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true,
        });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value as never;
      },
    };
  }

  async targets(): Promise<{ targetId: string; type: string; url: string; browserContextId?: string }[]> {
    return (await this.send<{ targetInfos: { targetId: string; type: string; url: string; browserContextId?: string }[] }>('Target.getTargets')).targetInfos;
  }

  async waitTarget(match: (target: { type: string; url: string }) => boolean, ms = 10_000): Promise<{ targetId: string; type: string; url: string }> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const found = (await this.targets()).find(match);
      if (found !== undefined) return found;
      await sleep(5);
    }
    throw new Error('no such target');
  }

  async close(): Promise<void> {
    try {
      await Promise.race([this.send('Browser.close'), sleep(3000)]);
    } catch {}
    this.socket.close();
    this.process.kill('SIGKILL');
    await sleep(200);
    rmSync(this.profile, { recursive: true, force: true });
  }
}

export const until = async (check: () => Promise<boolean>, ms: number, what: string, every = 20): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(every);
  }
  throw new Error(`timed out after ${ms} ms waiting for ${what}`);
};

/** A V8 CPU profile, as `Profiler.stop` returns it. */
export interface CpuProfile { nodes: { id: number; parent?: number; children?: number[]; callFrame: { functionName: string; url: string } }[]; samples: number[]; timeDeltas: number[] }
/** How long each call of the function `name` in a frame of `url` took, what it called included. */
export function callsOf(profile: CpuProfile, url: (frameUrl: string) => boolean, name: string): number[] {
  const inside = new Set<number>();
  const enter = (node: CpuProfile['nodes'][number], over: boolean): void => {
    const within = over || (node.callFrame.functionName === name && url(node.callFrame.url));
    if (within) inside.add(node.id);
    for (const child of node.children ?? []) enter(byId.get(child)!, within);
  };
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  if (profile.nodes[0] !== undefined) enter(profile.nodes[0], false);
  const calls: number[] = [];
  let on = false;
  profile.samples.forEach((id, i) => {
    if (inside.has(id)) {
      if (!on) calls.push(0);
      calls[calls.length - 1]! += (profile.timeDeltas[i + 1] ?? 0) / 1000;
    }
    on = inside.has(id);
  });
  return calls;
}
/** `ms`: time with a frame of `url` on the stack. `blockMs`: the most of that time inside one stretch of busy samples, the nearest a profile gets to "one task".
 *  A stretch ends where no script runs: at an idle sample, or at one in the browser's own code between two tasks, so that turns that follow each other closely
 *  (`nextTurn`) count one by one. */
export function profileTime(profile: CpuProfile, url: (frameUrl: string) => boolean): { ms: number; blockMs: number } {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const parentOf = new Map<number, number>();
  for (const node of profile.nodes) for (const child of node.children ?? []) parentOf.set(child, node.id);
  const ours = new Map<number, boolean>();
  const isOurs = (id: number): boolean => {
    const known = ours.get(id);
    if (known !== undefined) return known;
    const node = byId.get(id);
    const parent = parentOf.get(id) ?? node?.parent;
    const value = node !== undefined && (url(node.callFrame.url) || (parent !== undefined && isOurs(parent)));
    ours.set(id, value);
    return value;
  };
  let ms = 0;
  let block = 0;
  let blockMs = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    const id = profile.samples[i]!;
    const delta = (profile.timeDeltas[i + 1] ?? 0) / 1000;
    const name = byId.get(id)?.callFrame.functionName;
    if (name === '(idle)' || name === '(program)') {
      block = 0;
      continue;
    }
    if (isOurs(id)) {
      ms += delta;
      block += delta;
      blockMs = Math.max(blockMs, block);
    }
  }
  return { ms, blockMs };
}
