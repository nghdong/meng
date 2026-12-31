import type { SurfaceHost } from '../content/host.ts';
import type { Handover, Life } from '../content/life.ts';

/** Chrome runs the content scripts of a new version only in pages that load after it: a page open before the update keeps the script of the version before,
 *  cut off from the extension, and a page open before the install has none. So on both, the background puts the new scripts into the open tabs itself. */

export interface TabScript { matches?: string[]; js?: string[]; all_frames?: boolean; world?: string }
export interface OpenTab { id?: number; active: boolean; lastAccessed?: number }
export interface TakeoverChrome {
  /** The content scripts of the manifest, the one list of what runs where. */
  scripts: readonly TabScript[];
  /** The tabs loaded in memory whose address matches. A tab Chrome discarded loads the new scripts when it comes back. */
  tabs(matches: string[]): Promise<OpenTab[]>;
  /** Runs `arrive` in the top frame, or in all of them. The answer is the top frame's, and false where Chrome keeps extensions out. */
  arrive(tabId: number, everyFrame: boolean): Promise<boolean>;
  run(tabId: number, script: TabScript): Promise<void>;
  /** Runs `resume` in every frame. */
  resume(tabId: number): Promise<void>;
}
/** The longest a tab holds the ones after it, once or twice: Chrome answers for a frozen tab only when it wakes. */
export const TAB_WAIT_MS = 1000;

/** Puts this version into every open tab, one after the other, so a window of many tabs is not all busy at once: the tabs on show first, then the rest
 *  from the one used last. A page Chrome keeps extensions out of is passed over. */
export async function takeOver(chrome: TakeoverChrome, wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => { setTimeout(done, ms); })): Promise<void> {
  const plan = new Map<number, { tab: OpenTab; scripts: TabScript[] }>();
  for (const script of chrome.scripts) {
    for (const tab of await chrome.tabs(script.matches ?? [])) {
      if (tab.id === undefined) continue;
      const one = plan.get(tab.id) ?? { tab, scripts: [] };
      one.scripts.push(script);
      plan.set(tab.id, one);
    }
  }
  const order = [...plan].sort(([, a], [, b]) => Number(b.tab.active) - Number(a.tab.active) || (b.tab.lastAccessed ?? 0) - (a.tab.lastAccessed ?? 0));
  for (const [id, { scripts }] of order) {
    const first = await Promise.race([chrome.arrive(id, false).catch(() => false), wait(TAB_WAIT_MS)]);
    if (first === false) continue;
    // Sent together: a frozen tab does them in its own time, when this worker may be long gone.
    const sent = [
      ...(scripts.some((script) => script.all_frames === true) ? [chrome.arrive(id, true)] : []),
      ...scripts.map((script) => chrome.run(id, script)),
      chrome.resume(id),
    ];
    const entered = Promise.allSettled(sent);
    if (first === true) await Promise.race([entered, wait(TAB_WAIT_MS)]);
  }
}

/** Runs in a page, before the scripts of this version: asks the version before to leave, keeps what it hands over for them (`life.ts` of the content scripts)
 *  and clears what it drew into the page itself. The answer is whether they may come in: not where they run already, nor beside a version too old to know how
 *  to leave, which would answer the reader twice. Its underlines on the page give that one away, and the scripts then find their place taken. Chrome sends the
 *  function to the page as text, so it uses nothing outside itself. */
export function arrive(): boolean {
  const world = globalThis as unknown as { __mengLife?: Pick<Life, 'page' | 'video'>; __mengGiven?: Pick<Life, 'given' | 'secrets'> };
  if (world.__mengLife !== undefined) return false;
  if (world.__mengGiven !== undefined) return true;
  const given: Handover = {};
  const secrets: Element[] = [];
  const secret = ({ target }: Event): void => { if (target instanceof Element) secrets.push(target); };
  const left = (event: Event): void => {
    try {
      const { card, video, act, captions } = JSON.parse(String((event as CustomEvent<unknown>).detail)) as Record<string, unknown>;
      if (typeof card === 'string') given.card = card;
      given.video = video === true;
      if (act === 'offer' || act === 'lookup') given.act = act;
      if (Array.isArray(captions)) given.captions = captions.flatMap((one: unknown) => (Array.isArray(one) && typeof one[0] === 'string' && typeof one[1] === 'string' ? [[one[0], one[1]]] : []));
    } catch {}
  };
  document.addEventListener('meng-secret', secret);
  document.addEventListener('meng-left', left);
  const nobody = document.dispatchEvent(new Event('meng-arrive', { cancelable: true }));
  document.removeEventListener('meng-secret', secret);
  document.removeEventListener('meng-left', left);
  if (nobody) {
    if (CSS.highlights.has('meng-mark')) {
      world.__mengLife = { page: true, video: true };
      return false;
    }
  } else {
    for (const name of [...CSS.highlights.keys()]) if (name.startsWith('meng-')) CSS.highlights.delete(name);
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => ![...sheet.cssRules].some((rule) => rule.cssText.includes('meng-')));
    for (const element of document.querySelectorAll('meng-root, meng-ocr')) element.remove();
  }
  world.__mengGiven = { given, secrets };
  return true;
}

/** Runs in a page, after the scripts of this version: goes on with what the reader had open. A card on the subtitles of a video waits for them, and `youtube.js`
 *  opens it. Like `arrive`, it uses nothing outside itself. */
export function resume(): void {
  const world = globalThis as unknown as { __mengGiven?: { given: Handover }; __mengSurfaceHost?: SurfaceHost };
  const given = world.__mengGiven?.given;
  if (given === undefined || (given.card === undefined && given.act === undefined)) return;
  void (async () => {
    // A frame first asks the background which page it is on.
    for (let waited = 0; world.__mengSurfaceHost?.begin === undefined; waited += 50) {
      if (waited > 5000) return;
      await new Promise((done) => { setTimeout(done, 50); });
    }
    const surface = await world.__mengSurfaceHost.begin();
    if (given.card !== undefined && given.video !== true && surface.openPlace(given.card)) delete given.card;
    // As after a selection made with the mouse, which a field asks for (`editingQuiet`), with the pointer away from the dot.
    if (given.act === 'offer') surface.offer({ x: -1, y: -1 });
    if (given.act === 'lookup') surface.lookUpNow();
  })().catch(() => {});
}
