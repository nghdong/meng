import type { EvalCase } from './cases.ts';

export interface Graded { meaning: string | null; explanation: string; translation: string }
export interface Verdict { meaning: number; explanation: number; translation: number; reason: string }
export interface JudgeResult { verdicts: Map<string, Verdict>; inputTokens: number; outputTokens: number }

const ANTHROPIC_VERSION = '2026-10-21';
const SCORE = { type: 'integer', enum: [0, 1, 2] } as const;
const SCHEMA = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: { label: { type: 'string' }, meaning: SCORE, explanation: SCORE, translation: SCORE, reason: { type: 'string' } },
        required: ['label', 'meaning', 'explanation', 'translation', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['verdicts'],
  additionalProperties: false,
} as const;

const SYSTEM = [
  'You grade answers that a dictionary popup shows to a Vietnamese student reading English. The student selected some English text; the answer explains it as used in this exact sentence.',
  'Each answer has three parts: a meaning line (a short gloss shown at a glance, its first phrase shown in bold), an explanation, and a translation of the sentence.',
  'You get the sentence, the selection, the intended sense with examples of right and wrong glosses written by a person, then several anonymous answers labelled A, B, C and so on. The examples are a guide: a gloss that is not in them can still be right.',
  'Score each part 0, 1 or 2.',
  'meaning: 2 if the first phrase gives the intended sense in natural Vietnamese a student understands at once, and no phrase gives a sense that does not fit this sentence. 1 if the sense is there but the gloss is vague, awkward, too literal, or also lists a sense that does not fit. 0 if it gives a wrong sense, is empty, or is not Vietnamese.',
  'explanation: 2 if it is correct, says why the text has this sense here in plain Vietnamese a student follows easily, and has no padding. 1 if it is correct but wordy, hard to follow, or misses the point. 0 if it is wrong, missing, or contradicts the meaning line.',
  'translation: 2 if it is a faithful, natural Vietnamese translation of the whole sentence that uses the intended sense. 1 if it is understandable but stiff or slightly off. 0 if it is wrong, missing, or uses a wrong sense.',
  'Do not reward length. A short answer that is right and clear beats a long one. Give a reason of at most 20 words, in Vietnamese, naming the main flaw if there is one.',
].join('\n');

/** Grades every model's answer for one case in one call, with the models hidden behind shuffled labels. */
export async function judge(options: {
  apiKey: string; model: string; testCase: EvalCase; answers: Map<string, Graded>; signal: AbortSignal;
}): Promise<JudgeResult> {
  const { apiKey, model, testCase, answers, signal } = options;
  const entries = [...answers].sort(() => Math.random() - 0.5);
  const labels = entries.map((_, index) => String.fromCharCode(65 + index));
  const user = [
    testCase.kind === 'lone'
      ? 'The student looked the selection up alone: there is no sentence. Grade the meaning as a dictionary would give it, in the sense the text around it on the page points to where there is such text, and the explanation by whether it helps to understand and use the word; one that speaks of a sentence or a context gets at most 1. Give every translation 2, also when there is none.'
      : `Sentence: ${testCase.sentence}`,
    ...(testCase.before === undefined && testCase.after === undefined ? [] : [`Text around it on the page: ${testCase.before ?? ''} [${testCase.text}] ${testCase.after ?? ''}`]),
    ...(testCase.paragraph === undefined ? [] : [`Paragraph: ${testCase.paragraph}`]),
    `Selection: ${testCase.text}`,
    `Intended sense: ${testCase.sense}`,
    `Right glosses, for example: ${testCase.good.join(' | ')}`,
    `Wrong senses here, for example: ${testCase.wrong.join(' | ')}`,
    ...entries.flatMap(([, answer], index) => [
      '', `${labels[index]}:`, `meaning: ${answer.meaning ?? '(none)'}`, `explanation: ${answer.explanation || '(none)'}`, `translation: ${answer.translation || '(none)'}`,
    ]),
  ].join('\n');

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION },
    body: JSON.stringify({
      model, max_tokens: 4000, system: SYSTEM, messages: [{ role: 'user', content: user }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    }),
  });
  if (!response.ok) throw new Error(`judge: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
  const body = await response.json() as { stop_reason?: string; content?: Array<{ type: string; text?: string }>; usage?: { input_tokens?: number; output_tokens?: number } };
  if (body.stop_reason !== 'end_turn') throw new Error(`judge: stop_reason ${String(body.stop_reason)}`);
  const text = body.content?.find((block) => block.type === 'text')?.text ?? '';
  const parsed = JSON.parse(text) as { verdicts: Array<Verdict & { label: string }> };
  const verdicts = new Map<string, Verdict>();
  for (const { label, meaning, explanation, translation, reason } of parsed.verdicts) {
    const entry = entries[labels.indexOf(label)];
    if (entry !== undefined) verdicts.set(entry[0], { meaning, explanation, translation, reason });
  }
  return { verdicts, inputTokens: body.usage?.input_tokens ?? 0, outputTokens: body.usage?.output_tokens ?? 0 };
}
