import type { PageMarks } from '@meng/client';
import type { LookupId, PageKey, PageRef } from '@meng/domain';
import type { BackgroundNotice, ExtensionPrefs, LookupSnapshot, PageState, PanelRequest, Relayed, ShortcutNotice, SurfaceNotice } from '../protocol.ts';
import type { FrameMessage, LocalView } from './frames.ts';
import { topFrames } from './frames.ts';

export interface Link {
  marks(page: PageRef): Promise<PageMarks>;
  prefs(): Promise<ExtensionPrefs>;
  listen(listener: (message: unknown, respond: (reply: unknown) => void) => boolean): void;
  notify(notice: SurfaceNotice): void;
}
export interface View {
  page(): PageRef;
  draw(marks: PageMarks, prefs: ExtensionPrefs): void;
  state(): PageState;
  focus(lookupId: PageState['places'][number]['lookupId'], occurrence: number): void;
  /** Drops the highlight of the place the side panel went to, when it went to a place in another frame. */
  unfocus(): void;
  lookUpHere(lookupId: PageState['places'][number]['lookupId'], occurrence: number): void;
  lastLookup(): LookupSnapshot | null;
  /** Chrome's Alt+M shortcut fired while the user was in this frame. */
  altM(): void;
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
  const done = new Set<string>();
  const local: LocalView = { state: () => view.state(), focus: (lookupId, occurrence) => view.focus(lookupId, occurrence), unfocus: () => view.unfocus(), lookUpHere: (lookupId, occurrence) => view.lookUpHere(lookupId, occurrence) };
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
  const refresh = async (): Promise<void> => {
    const mine = ++turn;
    const read = await link.marks(view.page());
    if (mine !== turn) return;
    marks = read;
    if (prefs !== null) view.draw(read, prefs);
    notify();
  };
  const hasMarks = (): boolean => marks !== null && marks.marks.length > 0 && marks.ignoredBy.length === 0;
  const redraw = (): void => {
    if (marks === null || prefs === null || !hasMarks() || around.pageKey(view.page()) !== marks.pageKey) return;
    const before = JSON.stringify(view.state().places);
    view.draw(marks, prefs);
    if ((around.top || relay !== undefined) && JSON.stringify(view.state().places) !== before) notify();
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
        if (marks !== null) view.draw(marks, prefs);
        return false;
      case 'page_state':
      case 'focus':
      case 'look_up_here': {
        const request = typed as PanelRequest;
        if (!around.top || (around.tabId !== null && around.tabId !== request.tabId)) return false;
        if (frames?.has() === true) {
          const fresh = request.type === 'look_up_here' && !done.has(request.requestId);
          if (fresh) done.add(request.requestId);
          const answer = request.type === 'focus' ? frames.focus(local, request.lookupId, request.occurrence)
            : fresh ? frames.lookUpHere(local, request.lookupId, request.occurrence, request.requestId) : frames.state(local);
          answer.then(respond, () => respond(view.state()));
          return true;
        }
        if (request.type === 'focus') view.focus(request.lookupId, request.occurrence);
        if (request.type === 'look_up_here' && !done.has(request.requestId)) {
          done.add(request.requestId);
          view.lookUpHere(request.lookupId, request.occurrence);
        }
        respond(view.state());
        return false;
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
          if (asked.occurrence === null) view.unfocus();
          else view.focus(asked.lookupId, asked.occurrence);
          respond(view.state());
        } else if (asked.kind === 'look_up_here' && !done.has(asked.requestId)) {
          done.add(asked.requestId);
          view.lookUpHere(asked.lookupId, asked.occurrence);
        }
        return false;
      }
      case 'alt_m': {
        const { tabId } = typed as Extract<ShortcutNotice, { type: 'alt_m' }>;
        if (tabId === undefined || around.tabId === null || around.tabId === tabId) view.altM();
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
