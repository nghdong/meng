import type { DictionaryPort } from '@meng/client/extension';
import type { DictionaryEntry, DictionarySourceId, RemoteConfig, Timestamp, WordKey } from '@meng/domain';

type Entry = Omit<DictionaryEntry, 'rev'>;
export type DictionarySource = (word: WordKey, signal: AbortSignal | undefined) => Promise<Entry | null>;

export function dictionaryPort(config: () => Promise<RemoteConfig>, sources: Partial<Record<string, DictionarySource>>): DictionaryPort {
  return {
    async lookup(word, signal) {
      const order = Object.entries((await config()).dictionary)
        .filter(([, source]) => source.enabled)
        .sort(([, a], [, b]) => a.order - b.order);
      for (const [id] of order) {
        const source = Object.hasOwn(sources, id) ? sources[id] : undefined;
        if (source === undefined) continue;
        try {
          const entry = await source(word, signal);
          if (entry !== null) return entry;
        } catch (error) {
          if (signal?.aborted) throw error;
        }
      }
      return null;
    },
  };
}

export type SourceUrls = Record<DictionarySourceId, (word: WordKey) => string>;
export const GOOGLE_SOURCE_URLS: SourceUrls = {
  google_gtx: (word) => `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&dt=bd&dt=rm&q=${encodeURIComponent(word)}`,
  google_dict: (word) => `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=vi&q=${encodeURIComponent(word)}`,
  free_dictionary: (word) => `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`,
};
export const sourceUrlsAt = (base: string): SourceUrls => ({
  google_gtx: (word) => `${base}/google_gtx?q=${encodeURIComponent(word)}`,
  google_dict: (word) => `${base}/google_dict?q=${encodeURIComponent(word)}`,
  free_dictionary: (word) => `${base}/free_dictionary/${encodeURIComponent(word)}`,
});

export function dictionarySources(urls: SourceUrls, fetcher: typeof fetch, now: () => number = Date.now): Record<DictionarySourceId, DictionarySource> {
  const read = async (url: string, signal: AbortSignal | undefined): Promise<unknown> => {
    const response = await fetcher(url, signal === undefined ? {} : { signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`dictionary source answered ${response.status}`);
    return response.json();
  };
  const made = (word: WordKey, id: DictionarySourceId, fields: Partial<Entry>): Entry => ({
    wordKey: word, sources: [id], translation: null, phonetic: null, senses: [], definitions: [], fetchedAt: now() as Timestamp, ...fields,
  });
  return {
    google_gtx: async (word, signal) => {
      const body = await read(urls.google_gtx(word), signal);
      if (!Array.isArray(body)) return null;
      const lines = Array.isArray(body[0]) ? (body[0] as unknown[][]) : [];
      const translation = lines.map((line) => (Array.isArray(line) && typeof line[0] === 'string' ? line[0] : '')).join('').trim();
      const phonetic = lines.map((line) => (Array.isArray(line) && typeof line[3] === 'string' ? line[3] : null)).find((text) => text !== null) ?? null;
      const senses = (Array.isArray(body[1]) ? (body[1] as unknown[][]) : []).flatMap((sense) =>
        Array.isArray(sense) && typeof sense[0] === 'string' && Array.isArray(sense[1]) ? [{ pos: sense[0], terms: sense[1].filter((term): term is string => typeof term === 'string') }] : []);
      if (translation === '' && senses.length === 0) return null;
      return made(word, 'google_gtx', { translation: translation === '' ? null : translation, phonetic: phonetic === null ? null : `/${phonetic}/`, senses });
    },
    google_dict: async (word, signal) => {
      const body = await read(urls.google_dict(word), signal) as { sentences?: Array<{ trans?: unknown }>; dict?: Array<{ pos?: unknown; terms?: unknown }> } | unknown[] | null;
      if (body === null) return null;
      if (Array.isArray(body)) {
        const first = body[0];
        const translation = typeof first === 'string' ? first : Array.isArray(first) && typeof first[0] === 'string' ? first[0] : null;
        return translation === null ? null : made(word, 'google_dict', { translation });
      }
      const translation = body.sentences?.map((sentence) => (typeof sentence.trans === 'string' ? sentence.trans : '')).join('').trim() ?? '';
      const senses = (body.dict ?? []).flatMap((sense) =>
        typeof sense.pos === 'string' && Array.isArray(sense.terms) ? [{ pos: sense.pos, terms: sense.terms.filter((term): term is string => typeof term === 'string') }] : []);
      if (translation === '' && senses.length === 0) return null;
      return made(word, 'google_dict', { translation: translation === '' ? null : translation, senses });
    },
    free_dictionary: async (word, signal) => {
      const body = await read(urls.free_dictionary(word), signal);
      if (!Array.isArray(body) || body.length === 0) return null;
      const first = body[0] as { phonetic?: unknown; phonetics?: Array<{ text?: unknown }>; meanings?: Array<{ partOfSpeech?: unknown; definitions?: Array<{ definition?: unknown; example?: unknown }> }> };
      const phonetic = typeof first.phonetic === 'string' ? first.phonetic : first.phonetics?.map((one) => one.text).find((text): text is string => typeof text === 'string') ?? null;
      const definitions = (first.meanings ?? []).flatMap((meaning) => (meaning.definitions ?? []).slice(0, 3).flatMap((one) =>
        typeof meaning.partOfSpeech === 'string' && typeof one.definition === 'string'
          ? [{ pos: meaning.partOfSpeech, gloss: one.definition, example: typeof one.example === 'string' ? one.example : null }] : []));
      if (definitions.length === 0) return null;
      return made(word, 'free_dictionary', { phonetic, definitions });
    },
  };
}
