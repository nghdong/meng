import type { ClientLookupEvent } from '@meng/client';
import type { MengError } from '@meng/domain';
import type { FrameMessage, GuestCall, GuestEvent, GuestRect } from './frames.ts';
import type { Anchor, Popup, PopupAction, PopupModel, PopupSignIn } from './popup.ts';

/** The calls a lookup makes on its card. A frame too small to hold the card hands them to the top frame (`guestCard`), which shows the card over the page. */
export type Card = Pick<Popup, 'open' | 'apply' | 'fail' | 'signIn' | 'close' | 'isOpen'>;

/** The card is 320px wide and grows to about 300px; a frame smaller than this would cut it. */
const ROOM = { width: 340, height: 260 };
/** Whether a frame's card goes to the top frame: the frame is too small for it, and its parent is the top frame, which can find it in its own page. */
export const tooSmall = (size: { width: number; height: number }): boolean => size.width < ROOM.width || size.height < ROOM.height;

const rectsOf = (anchor: Anchor): GuestRect[] =>
  Array.from(anchor.getClientRects(), (rect) => ({ left: rect.left, top: rect.top, width: rect.width, height: rect.height })).filter((rect) => rect.width > 0 || rect.height > 0);

/** The origin of the page around this frame, the only one the token is posted to, so a parent that went to another site meanwhile never sees it. A parent
 *  with an opaque origin (a sandboxed page) cannot be named: the frame then keeps its card. */
export const parentOrigin = (ancestors: ArrayLike<string> | undefined): string | null => {
  const origin = ancestors?.[0];
  return origin === undefined || origin === 'null' || origin === '' ? null : origin;
};

/**
 * The card of a small frame, shown by the top frame. Every call goes there through the background; the frame also posts a one-time token to its parent
 * window, by which the top frame finds the `<iframe>` element to place the card next to (a content script cannot learn its frame's element otherwise).
 * When the top frame cannot show it, the frame opens its own card and replays the calls made so far.
 */
export function guestCard(relay: (message: FrameMessage) => Promise<unknown>, own: Card): Card & { closed(): void; discards(count: number): void } {
  let open = false;
  let fallen = false;
  let replay: Array<(card: Card) => void> = [];
  let anchor: Anchor | null = null;
  let frame: number | null = null;
  const call = (message: GuestCall, local: (card: Card) => void): void => {
    if (!open) return;
    if (fallen) return local(own);
    replay.push(local);
    void relay({ kind: 'card', call: message }).catch(() => {});
  };
  const follow = (): void => {
    if (frame !== null || anchor === null || fallen) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (open && anchor !== null && !fallen) void relay({ kind: 'card', call: { op: 'move', rects: rectsOf(anchor) } }).catch(() => {});
    });
  };
  window.addEventListener('scroll', follow, { capture: true, passive: true });
  return {
    open(at, model) {
      own.close();
      open = true;
      fallen = false;
      anchor = at;
      replay = [(card) => card.open(at, model)];
      const parent = parentOrigin(location.ancestorOrigins);
      if (parent === null) {
        fallen = true;
        for (const run of replay) run(own);
        replay = [];
        return;
      }
      const token = crypto.randomUUID();
      window.parent.postMessage({ mengCard: token }, parent);
      void relay({ kind: 'card', call: { op: 'open', rects: rectsOf(at), model, token } }).then((shown) => {
        if (shown === true || !open) return;
        fallen = true;
        for (const run of replay) run(own);
        replay = [];
      }, () => {});
    },
    apply: (event: ClientLookupEvent) => call({ op: 'apply', event }, (card) => card.apply(event)),
    fail: (error: MengError) => call({ op: 'fail', error }, (card) => card.fail(error)),
    signIn: (state: PopupSignIn) => call({ op: 'sign_in', state }, (card) => card.signIn(state)),
    /** How many lookups the card's "Bỏ" erases: the top frame cannot count them in this frame's marks. The frame's own card asks the frame itself. */
    discards: (count: number) => call({ op: 'discards', count }, () => {}),
    close() {
      if (!open) return;
      open = false;
      anchor = null;
      replay = [];
      if (fallen) own.close();
      else void relay({ kind: 'card', call: { op: 'close' } }).catch(() => {});
    },
    isOpen: () => open,
    /** The top frame closed the card: a click on the top page, or Escape there. */
    closed() {
      open = false;
      anchor = null;
      replay = [];
    },
  };
}

/** The top frame closed the guest card or pressed one of its buttons. */
export const isGuestEvent = (message: FrameMessage): message is Extract<FrameMessage, { kind: 'card_event' }> => message.kind === 'card_event';

type FrameElement = HTMLIFrameElement | HTMLFrameElement;
/** The top frame listens from the start for the tokens small frames post (`guestCard`), since the first one may come before its first card. A token waits for
 *  a short while; the map holds only the tokens posted in that time. */
export function frameTokens() {
  const posted = new Map<string, FrameElement>();
  const waiting = new Map<string, (element: FrameElement | null) => void>();
  window.addEventListener('message', (event) => {
    const token = (event.data as { mengCard?: unknown } | null)?.mengCard;
    if (typeof token !== 'string' || event.source === null) return;
    const element = Array.from(document.querySelectorAll<FrameElement>('iframe, frame')).find((one) => one.contentWindow === event.source) ?? null;
    if (element === null) return;
    const resolve = waiting.get(token);
    if (resolve !== undefined) return resolve(element);
    posted.set(token, element);
    setTimeout(() => posted.delete(token), TOKEN_MS);
  });
  return (token: string): Promise<FrameElement | null> => {
    const known = posted.get(token);
    if (known !== undefined) {
      posted.delete(token);
      return Promise.resolve(known);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(token);
        resolve(null);
      }, TOKEN_MS);
      waiting.set(token, (element) => {
        clearTimeout(timer);
        waiting.delete(token);
        resolve(element);
      });
    });
  };
}
const TOKEN_MS = 500;

/**
 * The top frame's side: one card for the small frame that asked last, placed next to that frame's `<iframe>` element, its buttons sent back to the frame.
 * `popup` is a second card of the top frame's own, so the top frame's lookups keep theirs.
 */
export function guestHost(popup: Popup, elementFor: (token: string) => Promise<FrameElement | null>, send: (frame: number, event: GuestEvent) => void) {
  let guest: { frame: number; element: Element; rects: GuestRect[]; discards: number } | null = null;
  const anchorOf = (element: Element): Anchor => {
    const rects = (): DOMRect[] => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const left = box.left + element.clientLeft + parseFloat(style.paddingLeft);
      const top = box.top + element.clientTop + parseFloat(style.paddingTop);
      return (guest?.rects ?? []).map((one) => new DOMRect(left + one.left, top + one.top, one.width, one.height));
    };
    return {
      getClientRects: () => rects() as unknown as DOMRectList,
      getBoundingClientRect: () => {
        const all = rects();
        if (all.length === 0) return new DOMRect();
        const left = Math.min(...all.map((one) => one.left));
        const top = Math.min(...all.map((one) => one.top));
        return new DOMRect(left, top, Math.max(...all.map((one) => one.right)) - left, Math.max(...all.map((one) => one.bottom)) - top);
      },
      commonAncestorContainer: element,
    };
  };
  const close = (tell: boolean): void => {
    if (guest === null) return;
    const { frame } = guest;
    guest = null;
    popup.close();
    if (tell) send(frame, { op: 'closed' });
  };
  return {
    /** Runs a call of frame `from`; answers `open` with whether the card shows. */
    async heard(from: number, call: GuestCall): Promise<boolean> {
      if (call.op === 'open') {
        const element = await elementFor(call.token);
        if (element === null) return false;
        if (guest !== null && guest.frame !== from) close(true);
        guest = { frame: from, element, rects: call.rects, discards: 1 };
        popup.open(anchorOf(element), call.model as PopupModel);
        return true;
      }
      if (guest === null || guest.frame !== from) return false;
      if (call.op === 'move') {
        guest.rects = call.rects;
        popup.follow();
      } else if (call.op === 'apply') popup.apply(call.event as ClientLookupEvent);
      else if (call.op === 'fail') popup.fail(call.error as MengError);
      else if (call.op === 'sign_in') popup.signIn(call.state as PopupSignIn);
      else if (call.op === 'discards') guest.discards = call.count;
      else close(false);
      return true;
    },
    /** A button of the guest card was pressed. */
    action(action: PopupAction): void {
      if (guest !== null) send(guest.frame, { op: 'action', action });
    },
    frame: (): number | null => guest?.frame ?? null,
    /** How many lookups the guest card's "Bỏ" erases, as its frame last counted them. */
    discards: (): number => guest?.discards ?? 1,
    setPrefs: (locale: Parameters<Popup['setPrefs']>[0], pinned: Parameters<Popup['setPrefs']>[1]): void => popup.setPrefs(locale, pinned, 0),
    contains: (target: EventTarget | Event | null): boolean => popup.contains(target),
    /** A click elsewhere on the top page, Escape, or a card opening in another frame. */
    close: (): void => close(true),
  };
}
export type GuestHost = ReturnType<typeof guestHost>;
