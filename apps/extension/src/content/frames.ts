import type { LookupId, PageRef } from '@meng/domain';
import type { PageState } from '../protocol.ts';

/** One frame's own `PageState`, from the marker of that frame. Frame 0 is the top frame. */
export interface FramePart { frame: number; state: PageState }
export interface Merged { state: PageState; route(lookupId: LookupId): number | null }

/** The state of a tab whose frames hold places of the same page: the top frame's places, then each frame's in the order given. `route` names the frame
 *  that holds a lookup's place. */
export function mergeStates(parts: readonly FramePart[], focused: PageState['focused']): Merged {
  const first = parts[0];
  if (first === undefined) throw new Error('mergeStates needs the top frame');
  const homes = new Map<LookupId, number>();
  for (const { frame, state } of parts) for (const place of state.places) if (!homes.has(place.lookupId)) homes.set(place.lookupId, frame);
  return {
    state: { page: first.state.page, places: [...homes.keys()].map((lookupId) => ({ lookupId })), focused },
    route: (lookupId) => homes.get(lookupId) ?? null,
  };
}

/** What the frames of a tab tell each other through the background (`relay`). The top frame hears `places` and `focused`; a frame below it answers
 *  `state` and `focus`, the side panel's requests the top frame passes on (a `focus` with no lookup drops the highlight). Every frame hears `card_opened` and `close_card`, and `page` when the top frame's URL changes; `card` and
 *  `card_event` carry a lookup card that a small frame shows in the top frame (`GuestCard`). */
export type FrameMessage =
  | { kind: 'places' }
  | { kind: 'focused'; lookupId: LookupId }
  | { kind: 'state' }
  | { kind: 'focus'; lookupId: LookupId | null }
  | { kind: 'page'; page: PageRef }
  | { kind: 'card_opened' }
  | { kind: 'close_card' }
  | { kind: 'card'; call: GuestCall }
  | { kind: 'card_event'; event: GuestEvent };
/** A call a small frame makes on the card it shows in the top frame: the same calls as on its own card, with its selection's rect in place of the range. */
export type GuestCall =
  | { op: 'open'; rects: GuestRect[]; model: unknown; token: string }
  | { op: 'move'; rects: GuestRect[] }
  | { op: 'apply'; event: unknown }
  | { op: 'fail'; error: unknown }
  | { op: 'sign_in'; state: unknown }
  | { op: 'discards'; count: number }
  | { op: 'close' };
/** What the top frame tells the small frame about its card: an action pressed on it, a pin, or that it closed. */
export type GuestEvent = { op: 'action'; action: string } | { op: 'closed' };
export interface GuestRect { left: number; top: number; width: number; height: number }

const isState = (value: unknown): value is PageState =>
  typeof value === 'object' && value !== null && Array.isArray((value as PageState).places) && typeof (value as PageState).page === 'object';
/** How long the top frame waits for a frame's state before it leaves that frame out. */
const STATE_WAIT_MS = 400;
const within = <T>(promise: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);

export interface LocalView {
  state(): PageState;
  focus(lookupId: LookupId): void;
  unfocus(): void;
}
/**
 * The top frame's side of the frames of its tab. A frame that holds places of the page says so once (`places`); from then on the side panel's requests
 * gather every such frame's state (`mergeStates`) and go to the frame that holds the place. A tab where no frame has said so answers as before, from the top
 * frame alone, with no message.
 */
export function topFrames(relay: (to: number, message: FrameMessage) => Promise<unknown>, notify: () => void) {
  const frames = new Set<number>();
  /** The place the side panel or a card's "Chi tiết" last went to, and the frame that holds it. */
  let focused: { frame: number; at: NonNullable<PageState['focused']> } | null = null;
  let lastMerge: Merged | null = null;
  const collect = async (view: LocalView): Promise<Merged> => {
    const local = view.state();
    const parts: FramePart[] = [{ frame: 0, state: local }];
    const asked = [...frames].sort((a, b) => a - b);
    const answers = await Promise.all(asked.map((frame) => within(relay(frame, { kind: 'state' }), STATE_WAIT_MS).catch(() => undefined)));
    asked.forEach((frame, at) => {
      const state = answers[at];
      if (isState(state)) parts.push({ frame, state });
      else frames.delete(frame);
    });
    lastMerge = mergeStates(parts, focused === null || focused.frame === 0 ? local.focused : focused.at);
    return lastMerge;
  };
  const clearOthers = (keep: number, view: LocalView): void => {
    if (keep !== 0) view.unfocus();
    for (const frame of frames) if (frame !== keep) void relay(frame, { kind: 'focus', lookupId: null }).catch(() => {});
  };
  return {
    has: (): boolean => frames.size > 0,
    /** A message from a frame below the top. */
    heard(from: number, message: FrameMessage, view: LocalView): void {
      if (message.kind === 'places') {
        frames.add(from);
        notify();
      } else if (message.kind === 'focused') {
        frames.add(from);
        focused = { frame: from, at: { lookupId: message.lookupId } };
        clearOthers(from, view);
      }
    },
    /** The top frame focused a place of its own. */
    focusedHere(view: LocalView): void {
      focused = null;
      clearOthers(0, view);
    },
    state: async (view: LocalView): Promise<PageState> => (await collect(view)).state,
    async focus(view: LocalView, lookupId: LookupId): Promise<PageState> {
      const frame = (lastMerge ?? await collect(view)).route(lookupId) ?? (await collect(view)).route(lookupId);
      if (frame === null || frame === 0) {
        view.focus(lookupId);
        focused = null;
      } else {
        focused = { frame, at: { lookupId } };
        await within(relay(frame, { kind: 'focus', lookupId }), STATE_WAIT_MS).catch(() => {});
      }
      if (frame !== null) clearOthers(frame, view);
      return (await collect(view)).state;
    },
  };
}
export type TopFrames = ReturnType<typeof topFrames>;
