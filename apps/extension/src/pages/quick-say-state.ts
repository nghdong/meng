import type { Capture, Said, SaidWay } from '@meng/domain';
import { LIMITS, deriveKeys, newLookupId, saidOf } from '@meng/domain';
import { emphasisOf } from '@meng/ui/lib/emphasis';
import type { PopupModel } from '../content/popup.ts';
import { contextOf } from '../content/sentence.ts';
import { QUICK_URL } from './quick-state.ts';

/** The ways in the answer, whole or still arriving. */
export function saidIn({ sections }: Pick<PopupModel, 'sections'>): Said {
  const texts = sections.map(({ key, text }) => ({ key, text: text.trim() })).filter(({ text }) => text !== '');
  return saidOf(texts.find(({ key }) => key === 'translation')?.text ?? '', texts);
}

/** The lookup that a way of saying something is kept as: its English in the way's own example, which the model wrote with the English in bold. Null when that
 *  English is too long to be a word of the word list. */
export function wayCapture({ text, example }: Pick<SaidWay, 'text' | 'example'>, title: string, at: number): Capture | null {
  const runs = emphasisOf(example ?? text);
  const sentence = runs.map((run) => run.text).join('');
  const bold = runs.findIndex((run) => run.bold);
  const from = bold === -1 ? sentence.toLowerCase().indexOf(text.toLowerCase()) : runs.slice(0, bold).reduce((length, run) => length + run.text.length, 0);
  const length = bold === -1 ? text.length : runs[bold]!.text.length;
  const capture: Capture = {
    id: newLookupId(at as never), text,
    context: from === -1 ? { sentence: sentence.slice(0, LIMITS.sentence), paragraph: sentence.slice(0, LIMITS.paragraph), before: '', after: '' } : contextOf(sentence, from, from + length),
    page: { kind: 'web', url: QUICK_URL, title: title.slice(0, LIMITS.title) }, anchor: null, capturedAt: at as never,
  };
  return deriveKeys(capture).mode === 'word' ? capture : null;
}
