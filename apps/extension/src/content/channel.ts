import type { LemmaForms, PageMarks } from '@meng/client';
import type { DictionaryEntry, LemmaKey, LookupId, PageKey, PageRef } from '@meng/domain';
import type { BackgroundNotice, ExtensionPrefs, LookupSnapshot, PageState, PanelRequest, Relayed, ShortcutNotice, SurfaceNotice } from '../protocol.ts';
import type { FrameMessage, LocalView } from './frames.ts';
import { topFrames } from './frames.ts';

/** `forms` and `dictionary` are given where `marks` reads with `details: false` (`PageMarksOptions`), as the content script's does: the surface forms of the
 *  quotes not found as saved, and the dictionary of a mark's card, are then asked for on their own. */
export interface Link {
  marks(page: PageRef): Promise<PageMarks>;
  forms?(lemmas: readonly LemmaKey[]): Promise<LemmaForms[]>;
  dictionary?(lookupId: LookupId): Promise<Omit<DictionaryEntry, 'rev'> | null>;
  prefs(): Promise<ExtensionPrefs>;
  listen(listener: (message: unknown, respond: (reply: unknown) => void) => boolean): void;
  notify(notice: SurfaceNotice): void;
}
export interface View {
  page(): PageRef;
  /** Draws the marks, a few at a time on a long page, and calls `done` once every place is found. A later draw may take its place: then only that one's is called. */
  draw(marks: PageMarks, prefs: ExtensionPrefs, done: () => void): void;
  /** Runs `run` once every place is found: at once, or when the draw under way ends. */
  settled(run: () => void): void;
  /** The lemmas of the last draw's marks that came with no surface forms and whose quote was not found as saved. */
  unsure(): readonly LemmaKey[];
  state(): PageState;
  focus(lookupId: PageState['places'][number]['lookupId']): void;
  /** Drops the highlight of the place the side panel went to, when it went to a place in another frame. */
  unfocus(): void;
  lastLookup(): LookupSnapshot | null;
  /** Chrome's Alt+M shortcut fired while the user was in this frame. */
  /** `blind`: the background opened the side panel already, with no word from this frame (`ShortcutNotice`). */
  altM(blind?: boolean): void;
}
/** `relay` reaches the other frames of a web page's tab through the background; the PDF viewer has none. Through it the top frame gathers the places of
 *  every frame for the side panel (`topFrames`), and a frame below the top tells the top frame about its places instead of telling the panel. */
export interface Surroundings { top: boolean; tabId: number | null; pageKey: (page: PageRef) => PageKey; relay?: (to: number | 'top', message: FrameMessage) => Promise<unknown> }

export interface Channel {
  refresh(): Promise<void>;
  redraw(): void;
  hasMarks(): boolean;
  prefs(): ExtensionPrefs;
  /** The last lookup of this surface, for a report opened from it. */
  lastLookup(): LookupSnapshot | null;
  /** This surface highlighted the place of `lookupId` for its card's "Chi tiết": the highlight the side panel left in another frame goes. */
  focused(lookupId: LookupId): void;
}

export async function openChannel(link: Link, view: View, around: Surroundings): Promise<Channel> {
  let prefs: ExtensionPrefs | null = null;
  let marks: PageMarks | null = null;
  let turn = 0;
  const local: LocalView = { state: () => view.state(), focus: (lookupId) => view.focus(lookupId), unfocus: () => view.unfocus() };
  const relay = around.relay;
  const frames = around.top && relay !== undefined ? topFrames((to, message) => relay(to, message), () => link.notify({ type: 'page_state_changed' })) : null;
  /** A frame below the top speaks to the top frame once it holds a place, and not before, so a frame with nothing on it sends nothing. */
  let spoke = false;
  const notify = (): void => {
    if (around.top || relay === undefined) return link.notify({ type: 'page_state_changed' });
    if (!spoke && view.state().places.length === 0) return;
    spoke = true;
    void relay('top', { kind: 'places' }).catch(() => {});
  };
  /** The lemmas whose forms were asked for since the marks were last read. */
  let asked = new Set<LemmaKey>();
  /** The places last told of. */
  let told = '';
  /** Draws the marks held, and tells the side panel or the top frame when that moved a place, or always when the marks were just read (`fresh`). */
  const draw = (fresh = false): void => {
    if (marks === null || prefs === null) return;
    view.draw(marks, prefs, () => {
      const places = around.top || relay !== undefined ? JSON.stringify(view.state().places) : told;
      if (fresh || places !== told) notify();
      told = places;
      withForms();
    });
  };
  /** After a draw: the surface forms of the quotes not found as saved, asked for once, then the marks drawn again with them. On a page that kept its text,
   *  every quote is found as saved and nothing is asked. */
  const withForms = (): void => {
    const read = link.forms;
    if (read === undefined || marks === null || prefs === null) return;
    const wanted = view.unsure().filter((lemma) => !asked.has(lemma));
    if (wanted.length === 0) return;
    for (const lemma of wanted) asked.add(lemma);
    const held = marks;
    void read(wanted).then((found) => {
      if (marks !== held) return;
      const byLemma = new Map(found.map((one) => [one.lemma, one.forms]));
      marks = { ...held, marks: held.marks.map((mark) => {
        const forms = mark.lemma === null || mark.forms.length > 0 ? undefined : byLemma.get(mark.lemma);
        return forms === undefined ? mark : { ...mark, forms };
      }) };
      draw();
    }, () => {});
  };
  const refresh = async (): Promise<void> => {
    const mine = ++turn;
    const read = await link.marks(view.page());
    if (mine !== turn) return;
    marks = read;
    asked = new Set();
    draw(true);
  };
  const hasMarks = (): boolean => marks !== null && marks.marks.length > 0 && marks.ignoredBy.length === 0;
  const redraw = (): void => {
    if (marks === null || prefs === null || !hasMarks() || around.pageKey(view.page()) !== marks.pageKey) return;
    draw();
  };
  link.listen((message, respond) => {
    const typed = message as BackgroundNotice | PanelRequest | ShortcutNotice | { type?: unknown };
    switch (typed.type) {
      case 'marks_changed': {
        const { pages } = typed as Extract<BackgroundNotice, { type: 'marks_changed' }>;
        if (pages === 'all' || pages.includes(around.pageKey(view.page()))) void refresh().catch(() => {});
        return false;
      }
      case 'prefs_changed':
        prefs = (typed as Extract<BackgroundNotice, { type: 'prefs_changed' }>).prefs;
        draw();
        return false;
      case 'page_state':
      case 'focus': {
        const request = typed as PanelRequest;
        if (!around.top || (around.tabId !== null && around.tabId !== request.tabId)) return false;
        view.settled(() => {
          if (frames?.has() === true) {
            const answer = request.type === 'focus' ? frames.focus(local, request.lookupId) : frames.state(local);
            answer.then(respond, () => respond(view.state()));
            return;
          }
          if (request.type === 'focus') view.focus(request.lookupId);
          respond(view.state());
        });
        return true;
      }
      case 'last_lookup': {
        const request = typed as Extract<PanelRequest, { type: 'last_lookup' }>;
        const last = view.lastLookup();
        if (last === null || (around.tabId !== null && around.tabId !== request.tabId)) return false;
        respond(last);
        return false;
      }
      case 'relay': {
        const { from, message } = typed as Relayed;
        const asked = message as FrameMessage;
        if (frames !== null) {
          if (asked.kind === 'places' || asked.kind === 'focused') frames.heard(from, asked, local);
          return false;
        }
        if (around.top || relay === undefined) return false;
        if (asked.kind === 'state') respond(view.state());
        else if (asked.kind === 'focus') {
          if (asked.lookupId === null) view.unfocus();
          else view.focus(asked.lookupId);
          respond(view.state());
        }
        return false;
      }
      case 'alt_m': {
        const { tabId, blind } = typed as Extract<ShortcutNotice, { type: 'alt_m' }>;
        if (tabId === undefined || around.tabId === null || around.tabId === tabId) view.altM(blind === true);
        return false;
      }
      default:
        return false;
    }
  });
  const loaded = await link.prefs();
  prefs ??= loaded;
  await refresh();
  const focused = (lookupId: LookupId): void => {
    if (frames !== null) frames.focusedHere(local);
    else if (!around.top && relay !== undefined) {
      spoke = true;
      void relay('top', { kind: 'focused', lookupId }).catch(() => {});
    }
  };
  return { refresh, redraw, hasMarks, prefs: () => prefs ?? loaded, lastLookup: () => view.lastLookup(), focused };
}
