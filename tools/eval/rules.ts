import type { Answer } from '@meng/domain';
import { lemmaKey } from '@meng/domain';
import { leadOf } from '../../apps/extension/src/content/popup.ts';
import type { EvalCase } from './cases.ts';

/**
 * What the prompt asks of an answer and what the popup needs to show it, checked by code. A failed check names the rule.
 * parsed: `parseAnswer` found a meaning. complete: the model stopped on its own. sections: lemma, explanation and translation are all there.
 * format: the answer opens on the meaning line and has no markdown. lead: the popup finds a first sense to bold.
 * short: the meaning has at most 10 words. noPhrase, noQuotes, noEcho: the meaning has no "ở đây"-style lead-in, no quotes, no English word.
 * brackets: the meaning has no bracket. (The popup still bolds a bracket after one bare word, for answers stored before the prompt said so.)
 * brief: the explanation has at most two sentences and 35 words. The limits are the prompt's own.
 * lone: a word looked up alone gets no translation, and its answer never speaks of a sentence or a context it does not have.
 */
export const ANSWER_RULES = ['parsed', 'complete', 'sections', 'format', 'lead', 'short', 'noPhrase', 'noQuotes', 'noEcho', 'brackets', 'brief', 'lone'] as const;
export type AnswerRule = (typeof ANSWER_RULES)[number];
export interface RuleResult { failed: AnswerRule[]; words: number; lemmaOk: boolean }

const MAX_WORDS = 10;
const MAX_EXPLANATION_WORDS = 35;
const PHRASES = /ở đây|nghĩa là|có nghĩa|tức là/iu;
const QUOTES = /["“”‘’«»]/u;
const SPEAKS_OF_SENTENCE = /(?:trong|ở) (?:câu|đoạn)|câu (?:này|văn)|đoạn (?:này|văn)|ngữ cảnh|văn cảnh|tình huống này|ở đây/iu;
const MARKDOWN = /\*\*|__|`|^\s*#|^\s*[-*•]\s/mu;

export function checkAnswer(input: { raw: string; answer: Answer | null; stop: string }, testCase: EvalCase): RuleResult {
  const failed: AnswerRule[] = [];
  const word = input.answer?.kind === 'word' ? input.answer : null;
  const meaning = word?.meaning ?? '';
  const section = (key: string): string => word?.sections.find((part) => part.key === key)?.text.trim() ?? '';
  const words = countWords(meaning);
  if (word === null) failed.push('parsed');
  if (input.stop !== 'complete') failed.push('complete');
  const lone = testCase.kind === 'lone';
  if (word !== null && (word.lemma === null || section('explanation') === '' || (!lone && section('translation') === ''))) failed.push('sections');
  if (lone && (section('translation') !== '' || SPEAKS_OF_SENTENCE.test(section('explanation')))) failed.push('lone');
  if (MARKDOWN.test(input.raw) || !/^\s*Nghĩa\s*:/u.test(input.raw)) failed.push('format');
  if (word !== null && leadOf(meaning) === null) failed.push('lead');
  if (words > MAX_WORDS) failed.push('short');
  if (PHRASES.test(meaning)) failed.push('noPhrase');
  if (QUOTES.test(meaning)) failed.push('noQuotes');
  if ([testCase.text, ...testCase.lemmas].some((english) => echoes(meaning, english))) failed.push('noEcho');
  if (/[(（]/u.test(meaning)) failed.push('brackets');
  const explanation = section('explanation');
  if (sentences(explanation) > 2 || countWords(explanation) > MAX_EXPLANATION_WORDS) failed.push('brief');
  const lemma = word?.lemma ?? '';
  return { failed, words, lemmaOk: testCase.lemmas.some((accepted) => lemmaKey(accepted) === lemma) };
}

const countWords = (text: string): number => text.split(/\s+/u).filter(Boolean).length;
const sentences = (text: string): number => text.split(/(?<=[.!?…])\s+(?=[\p{Lu}"“])/u).filter((part) => /\p{L}/u.test(part)).length;
function echoes(meaning: string, english: string): boolean {
  const escaped = english.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}])${escaped}($|[^\\p{L}])`, 'iu').test(meaning.toLowerCase());
}
