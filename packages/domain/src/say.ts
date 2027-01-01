import type { AnswerSection, Capture } from './model.ts';

/** In `api.features` of `GET /v1/config` where the server says Vietnamese text in English, and answers a lookup it does not save. An older server would
 *  explain the Vietnamese as if it were English, and keep it as an English word. */
export const SAY_FEATURE = 'say';
/** A lookup of Vietnamese text asks how to say it in English. `phrase`: a word or a few, answered with two or three ways to say it. `sentence`: a sentence or
 *  more, answered with its English. */
export type SayShape = 'phrase' | 'sentence';
/** The page of such a lookup names what it asks: the device decides it when the person types, and a server or a device that reads the lookup later must
 *  decide the same. Its context is empty. */
export const SAY_URL: Record<SayShape, string> = { phrase: 'meng:say', sentence: 'meng:say-sentence' };
/** A longer text on the page of a phrase is a sentence. */
export const SAY_PHRASE_MAX = 80;
export function sayOf({ page, text }: Pick<Capture, 'page' | 'text'>): SayShape | null {
  if (page.kind !== 'web') return null;
  if (page.url === SAY_URL.sentence) return 'sentence';
  if (page.url !== SAY_URL.phrase) return null;
  return [...text].length > SAY_PHRASE_MAX ? 'sentence' : 'phrase';
}

/** One way to say it. `use`: when to choose this one. All but `text` may be missing, as they are while the answer streams. */
export interface SaidWay { text: string; ipa: string | null; meaning: string | null; use: string | null; example: string | null; exampleTranslation: string | null }
export type SaidField = keyof SaidWay;
export interface Said { ways: SaidWay[]; tip: string | null }
/** The most ways an answer holds. */
export const SAID_MAX: Record<SayShape, number> = { phrase: 3, sentence: 2 };
const SAID_TIP = 'tip';
/** The section that holds a field of the way at `index`. The first way's English is the `translation` of the answer itself, which an older device shows. */
export const saidKey = (field: SaidField | typeof SAID_TIP, index: number): string =>
  (field === SAID_TIP ? SAID_TIP : field === 'text' && index === 0 ? 'translation' : `${field}.${index + 1}`);
/** Reads the answer back from its sections, whole or still streaming. */
export function saidOf(translation: string, sections: Pick<AnswerSection, 'key' | 'text'>[]): Said {
  const texts = new Map(sections.map(({ key, text }) => [key, text]));
  const ways: SaidWay[] = [];
  for (let index = 0; index < SAID_MAX.phrase; index++) {
    const textOf = (field: SaidField): string | null => texts.get(saidKey(field, index)) ?? null;
    const text = index === 0 ? translation : textOf('text');
    if (text === null || text === '') break;
    ways.push({
      text, ipa: textOf('ipa'), meaning: textOf('meaning'), use: textOf('use'), example: textOf('example'), exampleTranslation: textOf('exampleTranslation'),
    });
  }
  return { ways, tip: texts.get(SAID_TIP) ?? null };
}
