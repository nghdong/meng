/** What a run of Meng that leaves a page hands to the run of a newer version that takes its place: the looked-up place whose card was open and whether it stood on
 *  the subtitles of a video; `again`, there only for a video that Meng paused for the card: once the card closes, the video plays the sentence again, or goes on
 *  from where it stands; whether the selection was offered the M dot or was being looked up; and the addresses the video player asked its captions from, by
 *  video. It crosses the page as a string, which the page could write itself, so it holds only what does no harm when made up, and `arrive` of the background
 *  checks its shape. Nothing in it starts a lookup: a lookup cut short is offered again, for the reader to press. */
export interface Handover { card?: string; video?: boolean; again?: boolean; offer?: boolean; captions?: Array<[string, string]> }
/** One run of Meng's content scripts on a page, from their start until a newer version takes over. It lives on the global object of the extension's isolated
 *  world, as the stage does, so `content.js`, `layers.js` and `youtube.js` end together. Chrome gives each version a world of its own.
 *  `given` and `secrets` come from the version before: `secrets` are the fields it knew to hold a secret (`holdsSecret`), which this one cannot tell by looking.
 *  `handing` is what this run leaves in its turn. `page` and `video`: `content.js` and `youtube.js` started here, or must not. The manifest and the takeover may
 *  both load them in a page that was still loading. */
export interface Life { over: AbortController; given: Handover; secrets: Element[]; handing: Handover; page?: boolean; video?: boolean }
const world = globalThis as unknown as { __mengLife?: Life; __mengGiven?: Pick<Life, 'given' | 'secrets'> };
/** The takeover leaves what it was handed in `__mengGiven` before the scripts run. A page that loads by itself has none. */
export const life = (): Life => (world.__mengLife ??= { over: new AbortController(), given: {}, secrets: [], handing: {}, ...world.__mengGiven });
export const ended = (): boolean => life().over.signal.aborted;
/** Runs `run` when this run of Meng leaves the page. */
export const onEnd = (run: () => void): void => life().over.signal.addEventListener('abort', run);
/** Puts a style sheet on the page itself, until this run leaves it. The page may have replaced its list since, so a caller may ask again. */
export function adopt(sheet: CSSStyleSheet): void {
  if (document.adoptedStyleSheets.includes(sheet)) return;
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  onEnd(() => { document.adoptedStyleSheets = document.adoptedStyleSheets.filter((one) => one !== sheet); });
}

/** Ends with this run every listener Meng puts on the window, the document or its root, which outlive whatever Meng draws. One place rather than a signal at
 *  each of some sixty calls, where the one forgotten would answer the reader twice after an update. Only Meng's own view of the three changes: the page and
 *  other extensions run in worlds of their own. */
export function endListeners(): void {
  const { signal } = life().over;
  for (const target of [window, document, document.documentElement]) {
    const add = target.addEventListener;
    target.addEventListener = (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void =>
      add.call(target, type, listener, typeof options === 'object' ? { signal, ...options } : { capture: options === true, signal });
  }
}
