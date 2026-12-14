import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { DICTIONARY_SOURCES } from '@meng/domain';

export function fakeDictionaryServer(log: (line: string) => void = () => {}): Server {
  const blocked = new Set<string>();
  return createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fake.dictionary');
    const [, first, rest] = url.pathname.split('/');
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      response.end(JSON.stringify(body));
    };
    if (request.method === 'POST' && (first === 'block' || first === 'unblock') && (DICTIONARY_SOURCES as readonly string[]).includes(rest ?? '')) {
      if (first === 'block') blocked.add(rest!);
      else blocked.delete(rest!);
      log(`dictionary ${first} ${rest}`);
      return send(200, { blocked: [...blocked] });
    }
    const source = first ?? '';
    const word = decodeURIComponent(source === 'free_dictionary' ? rest ?? '' : url.searchParams.get('q') ?? '');
    if (!(DICTIONARY_SOURCES as readonly string[]).includes(source) || word === '') return send(404, { error: 'not found' });
    if (blocked.has(source)) {
      log(`dictionary ${source} ${word} 429`);
      return send(429, { error: 'blocked' });
    }
    log(`dictionary ${source} ${word} 200`);
    const translation = `${word} (${source})`;
    if (source === 'google_gtx') return send(200, [[[translation, word, null, null], [null, null, null, word]], [['danh từ', [translation]]]]);
    if (source === 'google_dict') return send(200, { sentences: [{ trans: translation, orig: word }], dict: [{ pos: 'noun', terms: [translation] }] });
    return send(200, [{ word, phonetic: `/${word}/`, meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: translation, example: null }] }] }]);
  });
}
