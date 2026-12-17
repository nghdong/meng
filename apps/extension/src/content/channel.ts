import type { PageMarks } from '@meng/client';
import type { PageKey, PageRef } from '@meng/domain';
import type { BackgroundNotice, ExtensionPrefs, LookupSnapshot, PageState, PanelRequest, ShortcutNotice, SurfaceNotice } from '../protocol.ts';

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
  lookUpHere(lookupId: PageState['places'][number]['lookupId'], occurrence: number): void;
  lastLookup(): LookupSnapshot | null;
  /** Chrome's Alt+M shortcut fired while the user was in this frame. */
  altM(): void;
}
export interface Surroundings { top: boolean; tabId: number | null; pageKey: (page: PageRef) => PageKey }

export interface Channel {
  refresh(): Promise<void>;
  redraw(): void;
  hasMarks(): boolean;
  prefs(): ExtensionPrefs;
  /** The last lookup of this surface, for a report opened from it. */
  lastLookup(): LookupSnapshot | null;
}

export async function openChannel(link: Link, view: View, around: Surroundings): Promise<Channel> {
  let prefs: ExtensionPrefs | null = null;
  let marks: PageMarks | null = null;
  let turn = 0;
  const done = new Set<string>();
  const refresh = async (): Promise<void> => {
    const mine = ++turn;
    const read = await link.marks(view.page());
    if (mine !== turn) return;
    marks = read;
    if (prefs !== null) view.draw(read, prefs);
    link.notify({ type: 'page_state_changed' });
  };
  const hasMarks = (): boolean => marks !== null && marks.marks.length > 0 && marks.ignoredBy.length === 0;
  const redraw = (): void => {
    if (marks === null || prefs === null || !hasMarks() || around.pageKey(view.page()) !== marks.pageKey) return;
    const before = JSON.stringify(view.state().places);
    view.draw(marks, prefs);
    if (around.top && JSON.stringify(view.state().places) !== before) link.notify({ type: 'page_state_changed' });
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
  return { refresh, redraw, hasMarks, prefs: () => prefs ?? loaded, lastLookup: () => view.lastLookup() };
}
