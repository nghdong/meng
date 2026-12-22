import type { AppendResult, Change, ChangeBody, MengError, Timestamp } from '@meng/domain';
import { REPORT_IMAGE_TYPES, newChangeId } from '@meng/domain';
import type { RouteName, Routes } from '@meng/wire';
import { BATCH, buildRequest, chunk, readResponse } from '@meng/wire';
import type { MengLibrary } from './index.ts';

const REQUEST_MS = 10_000;
/** An image of a report weighs up to 5 MB, a third more in base64. */
const IMAGE_MS = 60_000;
/** The server waits up to 10 seconds for the vendor's word on a key, then for the key service. */
const KEY_MS = 30_000;

type Reply<R extends RouteName> = { ok: true; value: Routes[R]['response'] } | { ok: false; error: MengError };

export function createWebMeng(opts: { baseUrl: string; build?: string; fetch?: typeof fetch; navigate?: (url: string) => void }): MengLibrary {
  const transport = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const navigate = opts.navigate ?? ((url: string) => globalThis.location.assign(url));
  const base = opts.baseUrl.replace(/\/+$/, '');

  async function send<R extends RouteName>(route: R, request: Routes[R]['request'], waitMs = REQUEST_MS): Promise<Reply<R>> {
    const { method, url, body } = buildRequest(route, base, request);
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), waitMs);
    try {
      const response = await transport(url, {
        method, body, signal: deadline.signal, credentials: 'same-origin',
        headers: { 'meng-client': `web/${opts.build ?? 'dev'}`, ...(body === null ? {} : { 'content-type': 'application/json' }) },
      });
      const reply = readResponse(route, response.status, await response.text());
      if (reply !== null) return reply;
    } catch {
    } finally {
      clearTimeout(timer);
    }
    return { ok: false, error: { code: 'offline', message: `${route}: no answer from Meng` } };
  }
  async function call<R extends RouteName>(route: R, request: Routes[R]['request'], waitMs?: number): Promise<Routes[R]['response']> {
    const reply = await send(route, request, waitMs);
    if (!reply.ok) throw reply.error;
    return reply.value;
  }

  return {
    words: (query) => call('GET /v1/words', query),
    word: async (lemma) => {
      const reply = await send('GET /v1/words/{lemma}', { lemma });
      if (reply.ok) return reply.value;
      if (reply.error.code === 'not_found') return null;
      throw reply.error;
    },
    lookups: (query) => call('GET /v1/lookups', query),
    ignoreRules: (query) => call('GET /v1/ignore-rules', query),
    change: async (bodies: ChangeBody[]) => {
      const at = Date.now() as Timestamp;
      const changes: Change[] = bodies.map((body) => ({ ...body, id: newChangeId(at), at }));
      const done: AppendResult = { results: [], entities: [] };
      for (const changesOfBatch of chunk(changes, BATCH.changes)) {
        const { results, entities } = await call('POST /v1/changes', { changes: changesOfBatch });
        done.results.push(...results);
        done.entities.push(...entities);
      }
      return done;
    },
    account: {
      me: () => call('GET /v1/me', null),
      signIn: () => {
        navigate(`${base}/oauth/authorize?client=web`);
        return new Promise(() => {});
      },
      signOut: async () => {
        await call('POST /oauth/revoke', null);
        return { status: 'signed_out' };
      },
      delete: async () => { await call('POST /v1/me/delete', { confirm: 'delete' }); },
      grants: () => call('GET /v1/grants', null),
      revokeGrant: async (id) => { await call('DELETE /v1/grants/{id}', { id }); },
    },
    exportPage: (cursor) => call('GET /v1/vault/export', { cursor }),
    importEntities: (entities) => call('POST /v1/vault/import', { entities }),
    budget: () => call('GET /v1/budget', null),
    config: () => call('GET /v1/config', null),
    heldKey: {
      status: () => call('GET /v1/held-key', null),
      send: (deposit) => call('POST /v1/held-key', deposit, KEY_MS),
      change: (change) => call('POST /v1/held-key/change', change),
      delete: () => call('DELETE /v1/held-key', null),
    },
    group: {
      status: () => call('GET /v1/group', null),
      create: (draft) => call('POST /v1/group', draft),
      change: (change) => call('POST /v1/group/change', change),
      renew: () => call('POST /v1/group/invite', null),
      remove: (member) => call('POST /v1/group/remove', { member }),
      delete: () => call('DELETE /v1/group', null),
      join: (join) => call('POST /v1/group/join', join),
      leave: () => call('POST /v1/group/leave', null),
      use: (uses) => call('POST /v1/group/use', { uses }),
      invite: (code) => call('GET /v1/invites/{code}', { code }),
      report: (draft) => call('POST /v1/reports', draft),
    },
    admin: {
      overview: (range) => call('GET /v1/admin/overview', { range }),
      users: (query) => call('GET /v1/admin/users', query),
      reports: (query) => call('GET /v1/admin/reports', query),
      report: async (id) => {
        const reply = await send('GET /v1/admin/reports/{id}', { id });
        if (reply.ok) return reply.value;
        if (reply.error.code === 'not_found') return null;
        throw reply.error;
      },
      reportImage: async (id, index) => {
        const { type, data } = await call('GET /v1/admin/reports/{id}/images/{index}', { id, index }, IMAGE_MS);
        // The page opens the Blob at the webapp's own origin, where a Blob of HTML would run, so it takes only an image type.
        const known = (REPORT_IMAGE_TYPES as readonly string[]).includes(type);
        return new Blob([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))], { type: known ? type : 'application/octet-stream' });
      },
    },
  };
}
