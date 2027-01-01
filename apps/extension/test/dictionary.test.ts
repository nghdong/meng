import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RemoteConfig, WordKey } from '@meng/domain';
import type { DictionarySource } from '../src/background/dictionary.ts';
import { GOOGLE_GLOSS_URLS, dictionaryPort, dictionarySources, glossSources, glossUrlsAt, sourceUrlsAt } from '../src/background/dictionary.ts';

const configWith = (dictionary: Record<string, { enabled: boolean; order: number }>): (() => Promise<RemoteConfig>) =>
  async () => ({ dictionary } as unknown as RemoteConfig);
const WORD = 'ran' as WordKey;
function recorder(answers: Record<string, 'blocked' | 'empty' | 'entry'>) {
  const asked: string[] = [];
  const sources = Object.fromEntries(Object.entries(answers).map(([id, answer]): [string, DictionarySource] => [id, async (word) => {
    asked.push(id);
    if (answer === 'blocked') throw new Error(`${id} is blocked`);
    return answer === 'empty' ? null : { wordKey: word, sources: [id as 'google_gtx'], translation: id, phonetic: null, senses: [], definitions: [], fetchedAt: 1 as never };
  }]));
  return { asked, sources };
}

test('sources are tried in config order, disabled and unknown ones are skipped, a blocked one hands over to the next', async () => {
  const { asked, sources } = recorder({ google_gtx: 'blocked', google_dict: 'entry', free_dictionary: 'entry' });
  const port = dictionaryPort(configWith({
    free_dictionary: { enabled: true, order: 2 }, google_gtx: { enabled: true, order: 0 }, google_dict: { enabled: true, order: 1 }, future_source: { enabled: true, order: -1 },
  }), sources);
  assert.equal((await port.lookup(WORD))?.translation, 'google_dict');
  assert.deepEqual(asked, ['google_gtx', 'google_dict']);

  const second = recorder({ google_gtx: 'entry', google_dict: 'entry', free_dictionary: 'entry' });
  const reordered = dictionaryPort(configWith({
    google_gtx: { enabled: false, order: 0 }, google_dict: { enabled: true, order: 5 }, free_dictionary: { enabled: true, order: 1 },
  }), second.sources);
  assert.equal((await reordered.lookup(WORD))?.translation, 'free_dictionary');
  assert.deepEqual(second.asked, ['free_dictionary'], 'a disabled source is never called');
});

test('a source without an entry hands over too, and no source at all gives null', async () => {
  const { asked, sources } = recorder({ google_gtx: 'empty', google_dict: 'blocked', free_dictionary: 'empty' });
  const port = dictionaryPort(configWith({ google_gtx: { enabled: true, order: 0 }, google_dict: { enabled: true, order: 1 }, free_dictionary: { enabled: true, order: 2 } }), sources);
  assert.equal(await port.lookup(WORD), null);
  assert.deepEqual(asked, ['google_gtx', 'google_dict', 'free_dictionary']);
});

test('the three readers parse their source formats', async () => {
  const bodies: Record<string, unknown> = {
    '/google_gtx': [[['chạy', 'ran', null, null], [null, null, null, 'ræn']], [['động từ', ['chạy', 'vận hành']]]],
    '/google_dict': { sentences: [{ trans: 'đã chạy' }], dict: [{ pos: 'verb', terms: ['chạy'] }] },
    '/free_dictionary/ran': [{ phonetic: '/ræn/', meanings: [{ partOfSpeech: 'verb', definitions: [{ definition: 'past of run', example: 'She ran home.' }] }] }],
  };
  const fetcher = (async (url: string) => new Response(JSON.stringify(bodies[new URL(url).pathname]), { status: 200 })) as typeof fetch;
  const read = dictionarySources(sourceUrlsAt('http://dict.test'), fetcher, () => 7);
  assert.deepEqual(await read.google_gtx(WORD, undefined), {
    wordKey: WORD, sources: ['google_gtx'], translation: 'chạy', phonetic: '/ræn/', senses: [{ pos: 'động từ', terms: ['chạy', 'vận hành'] }], definitions: [], fetchedAt: 7,
  });
  assert.equal((await read.google_dict(WORD, undefined))?.translation, 'đã chạy');
  assert.deepEqual((await read.free_dictionary(WORD, undefined))?.definitions, [{ pos: 'verb', gloss: 'past of run', example: 'She ran home.' }]);
  const blocked = dictionarySources(sourceUrlsAt('http://dict.test'), (async () => new Response('', { status: 429 })) as typeof fetch);
  await assert.rejects(blocked.google_gtx(WORD, undefined), /429/, 'a refusal is a blocked source, not an empty answer');
});

test('the English of Vietnamese text: a word gives a few choices, a sentence its translation, from the sources the config turns on', async () => {
  const asked: string[] = [];
  const bodies: Record<string, unknown> = {
    'thật thà': [[['honest', 'thật thà', null, null]], [['tính từ', ['honest', 'truthful', 'sincere', 'frank']]]],
    'Mai em nghỉ.': [[["I'm off tomorrow.", 'Mai em nghỉ.', null, null]], null],
    'ừ': [[], null],
  };
  const fetcher = (async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    asked.push(`${pathname} ${searchParams.get('sl')}`);
    return pathname === '/google_gtx' ? new Response(JSON.stringify(bodies[searchParams.get('q')!])) : new Response('', { status: 429 });
  }) as typeof fetch;
  const port = dictionaryPort(configWith({ google_dict: { enabled: true, order: 0 }, google_gtx: { enabled: true, order: 1 }, free_dictionary: { enabled: true, order: 2 } }), {}, glossSources(glossUrlsAt('http://dict.test'), fetcher));
  assert.equal(await port.gloss!('thật thà'), 'honest, truthful, sincere');
  assert.deepEqual(asked, ['/google_dict vi', '/google_gtx vi']);
  assert.equal(await port.gloss!('Mai em nghỉ.'), "I'm off tomorrow.");
  assert.equal(await port.gloss!('ừ'), null);
  for (const url of [GOOGLE_GLOSS_URLS.google_gtx('thật thà'), GOOGLE_GLOSS_URLS.google_dict('thật thà')]) {
    const { searchParams } = new URL(url);
    assert.deepEqual([searchParams.get('sl'), searchParams.get('tl'), searchParams.get('q')], ['vi', 'en', 'thật thà']);
  }
});
