import type { Capture } from '@meng/domain';

/** Where `word` stands in `text`: of its places, the one whose text before it ends most like `prefix`, the text before the word looked up. -1 if it is not there. */
const placeIn = (text: string, word: string, prefix: string): number => {
  let best = -1;
  let bestShared = -1;
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    let shared = 0;
    while (shared < prefix.length && shared < at && text[at - 1 - shared] === prefix[prefix.length - 1 - shared]) shared++;
    if (shared > bestShared) {
      best = at;
      bestShared = shared;
    }
  }
  return best;
};
const swap = (text: string, read: string, typed: string, prefix: string): string => {
  const at = read === '' ? -1 : placeIn(text, read, prefix);
  return at === -1 ? text : text.slice(0, at) + typed + text.slice(at + read.length);
};

/** The lookup of `typed` in the place of `read`, a word Meng was not sure it read right in a picture: the same place (the anchor stays the words read, so the
 *  underline still finds them), with `typed` in its sentence and its paragraph, so the AI explains the right word in the right sentence. */
export function retyped(capture: Capture, read: string, typed: string, id: Capture['id'], at: Capture['capturedAt']): Capture {
  const prefix = capture.anchor?.prefix ?? '';
  return {
    ...capture,
    id,
    capturedAt: at,
    text: typed,
    context: {
      ...capture.context,
      sentence: swap(capture.context.sentence, read, typed, prefix),
      paragraph: swap(capture.context.paragraph, read, typed, prefix),
    },
  };
}
