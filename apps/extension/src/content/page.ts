import type { MarkView, PageMarks } from '@meng/client';
import type { Capture, LookupId } from '@meng/domain';
import { deriveKeys, isLone, newLookupId, pageKeyOf } from '@meng/domain';
import { PAGE_STYLE } from '@meng/ui/themes';
import type { ContentRequest, ErrorLogEntry, ExtensionPrefs, LookupPortRequest, LookupSnapshot, NewsLine, Relayed } from '../protocol.ts';
import { EXTENSION_RELOADED, INTENT_MS, dotOf } from '../protocol.ts';
import type { Channel, Link } from './channel.ts';
import { openChannel } from './channel.ts';
import { fieldAnchor, fieldCapture, fieldOf, fieldSpan } from './fields.ts';
import type { FrameMessage } from './frames.ts';
import type { Card, GuestHost } from './guest.ts';
import type { Handover } from './life.ts';
import { frameTokens, guestCard, guestHost, tooSmall } from './guest.ts';
import type { Elsewhere, Regions } from './marks.ts';
import { createMarker, litLookup } from './marks.ts';
import type { Anchor, CardEvent, MarkEntry, PopupAction } from './popup.ts';
import { createPopup, markDictionary, markModel, wordLookupCount } from './popup.ts';
import { coveredAt, sameBounds, swapped, watchPress } from './press.ts';
import { retyped } from './retype.ts';
import { snapshotOf } from './snapshot.ts';
import { stageOf } from './stage.ts';
import type { Surface, TextIndex } from './surface.ts';
import { editableAt, editingQuiet, movesSelection, onSelection, quietAt, selectedRange, takenAt } from './surface.ts';
import { markOf } from './mark.ts';
import type { PicturesAt } from './tone.ts';

/** Text as the card compares it with the words read from a picture: lowered, with no spaces (a range's text drops the line breaks of a scan, which a
 *  capture keeps), no hyphens (a word cut at the end of a line is read whole) and no marks around it. */
const wordOf = (text: string): string => text.toLowerCase().replace(/[\s\u00ad\u2010\u2011-]+/gu, '').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/** `onClose`: the background closed the port, as it does after the last event (`PayerNote`), or Chrome did because the extension reloaded. */
export interface PortLike { post(message: LookupPortRequest): void; onEvent(listener: (event: CardEvent) => void): void; onClose(listener: () => void): void }
export interface SurfaceDeps {
  surface: Surface & { index(): TextIndex };
  regions: Regions;
  owns(range: Range): boolean;
  link: Link;
  top: boolean;
  tabId: number | null;
  /** Which surface this is, for the error log and the report page: a web page's popup, or Meng's PDF reader. */
  where: 'popup' | 'pdf';
  connect(): PortLike;
  /** False once the extension has been updated or reloaded under this page. */
  alive(): boolean;
  request(request: ContentRequest): Promise<unknown>;
  /** True while the host shows a card of its own, such as the PDF reader's highlight strip or note editor: the hover card does not open over it. */
  busy?(): boolean;
  /** A lookup's card opens at `anchor`: the host closes its own cards, so one card shows at a time. */
  onLookup?(anchor: Anchor): void;
  /** A lookup's card closed. Not called for the hover card of a place looked up before. */
  onCardClosed?(): void;
  /** The side panel points at a place that has a range. A host that keeps some of its text hidden (the subtitles of a video) brings the place into view. */
  onFocus?(range: Range): void;
  /** A web page: this frame's id in its tab (0 for the top frame), and the way to the tab's other frames through the background. The PDF viewer has none. */
  frames?: { self: number; relay(to: number | 'top' | 'all', message: FrameMessage): Promise<unknown> };
  /** When the user last typed in a field or an editor of this frame. */
  lastEdit?(): number | null;
  /** The PDF viewer, which reads no text in pictures. `on`: whether a point is on one, from what the viewer already knows, so that Alt can tell the
   *  background at once. `altM`: Alt+M there with nothing selected, which only opens the side panel, so the viewer says why nothing else happens. */
  pictures?: { on(at: { x: number; y: number }): boolean; altM(at: { x: number; y: number }): void };
  /** The PDF viewer, which reads words in the pictures of a page itself: for a range in those words, the words as read, whether Meng was not sure of a single
   *  word, and the word of the file that word most likely is, worked out only when asked. Null for a range in the page's own text. */
  scanAt?(range: Range): { read: string; unsure: boolean; guess(): string | null } | null;
  /** Text in images (`layers.ts`), on web pages only. */
  images?: {
    /** The image a double click at a point asks Meng to read, or null, which is nearly always (`Layers.asked`). */
    asked(x: number, y: number): Element | null;
    /** The image under a point, read or not, or null. */
    under(x: number, y: number): Element | null;
    /** Alt+M with nothing selected, on the image under the pointer or away from any (`Layers.press`). */
    press(image: Element | null, at: { x: number; y: number } | null): void;
    /** With `at`, the point of a double click: the answer is whether the word there was picked. */
    scan(image: Element, at?: { x: number; y: number }): Promise<boolean>;
    /** The words chosen in the text read in images. Meng keeps that choice itself: a real selection there would let the page read the layer. */
    selected(): Range | null;
    /** Draws the marks that fall in the text read in images (`Elsewhere`). */
    paint(sets: Elsewhere): void;
    kept(lookupId: Capture['id'], range: Range): void;
    /** Esc with no card open: whether it closed something of Meng's on images. */
    off(): boolean;
    lookups(): Array<Capture['id']>;
    /** The images read, at a point, and whether each is light or dark there. */
    pictures: PicturesAt;
  };
}
/** Where the mouse was released, and on which element (`onSelection`). */
interface Released { x: number; y: number; under?: EventTarget | undefined }
/** What a frame below the top that started on the user's first selection replays: the M dot for that selection, or the lookup Alt+M asked for.
 *  `lookUpAt` and `cardOpen` are what a second content script that draws text of its own asks of the surface (`host.ts`). */
export interface Surfaced extends Channel {
  offer(pointer?: Released, clicks?: number): void; lookUpNow(): boolean; lookUpAt(range: Range): void; cardOpen(): boolean;
  /** The looked-up places drawn on the page that have a range, in no set order. */
  places(): Array<{ lookupId: string; text: string; meaning: string | null; range: Range }>;
  /** Opens the card of a looked-up place, as a hover would, and keeps it open until a click elsewhere. False when the place is not drawn. */
  openPlace(lookupId: string): boolean;
  /** The host's text moved under a still pointer: the card follows its word. The pointer did not move, so the card stays open. */
  moved(): void;
  /** What a newer version that takes over this page goes on with (`resume` of the background). */
  handing(): Handover;
  /** Closes the open card, as a click elsewhere would: a host whose text left the page from under the card's word. */
  closeCard(): void;
}

/** A mousemove where the pointer did not move: Chrome sends one when the layout changes under a still pointer, as a subtitle that grows when the video pauses.
 *  The person did nothing, so the card stays as it is. A scroll is different: the page moved because the person scrolled, so that move is read. */
export const stillPointer = (last: { x: number; y: number } | null, event: Pick<MouseEvent, 'clientX' | 'clientY'>): boolean =>
  last !== null && last.x === event.clientX && last.y === event.clientY;

/** Whether two places sit on one line of text: their boxes overlap by more than half the height of the shorter. */
export const sameLine = (a: Pick<Range, 'getBoundingClientRect'>, b: Pick<Range, 'getBoundingClientRect'>): boolean => {
  const one = a.getBoundingClientRect();
  const two = b.getBoundingClientRect();
  const overlap = Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top);
  return overlap > Math.min(one.height, two.height) / 2;
};

/** Whether a place lies in text a host draws for Meng, marked `data-meng-home` (the player under Meng's subtitles). */
const inHome = (range: Pick<Range, 'commonAncestorContainer'>): boolean => {
  const start = range.commonAncestorContainer;
  return (start instanceof Element ? start : start.parentElement)?.closest('[data-meng-home]') != null;
};

/** Alt+M in a field types a letter on some keyboards (µ on a Mac), so with no selection it opens the side panel only outside fields. */
const typing = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement);

/** An editor or a field that had the focus when its word was looked up, and how to give it back, with the selection it held. */
interface Writing { element: HTMLElement; restore(): void }
/** The editor (`contenteditable`) or field the anchor's word was looked up in, while it has the focus. */
/** The element that has the focus, inside the open shadow roots of the page's web components too. */
const deepActive = (): Element | null => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement != null) active = active.shadowRoot.activeElement;
  return active;
};
const writingOf = (anchor: Anchor): Writing | null => {
  const active = deepActive();
  const field = fieldOf(active);
  if (field !== null) {
    const { selectionStart: start, selectionEnd: end, selectionDirection: direction } = field;
    return {
      element: field,
      restore: () => {
        field.focus({ preventScroll: true });
        if (start !== null && end !== null) field.setSelectionRange(start, end, direction ?? undefined);
      },
    };
  }
  if (!(anchor instanceof Range) || !(active instanceof HTMLElement) || !active.isContentEditable || !active.contains(anchor.commonAncestorContainer)) return null;
  const range = anchor.cloneRange();
  return {
    element: active,
    restore: () => {
      active.focus({ preventScroll: true });
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    },
  };
};

const RELOADED = { code: EXTENSION_RELOADED, message: 'the extension was reloaded; reload the page' };
const INTERRUPTED = { code: 'interrupted', message: 'the background closed the lookup' };

/** The lookup a card holds once the lookup it opened for has settled: the saved one. A lookup of a place looked up before replays that lookup and saves
 *  nothing new, so the capture's id names no saved lookup and erasing it would erase nothing. A card that went on to something else keeps what it holds. */
export const heldAfterSettled = (held: string | null, capture: string, saved: string): string | null => (held === capture ? saved : held);

export async function runSurface(deps: SurfaceDeps): Promise<Surfaced> {
  const { surface } = deps;
  const stage = stageOf();
  let prefs: ExtensionPrefs | null = null;
  let offered: { capture: Capture; anchor: Anchor } | null = null;
  /** The page's marks last drawn: the card counts the lookups its "Bỏ" erases in them. */
  let drawn: PageMarks | null = null;
  /** `capture` is null for the hover card of a place looked up before; `range` is that place, to look it up again. `held`: a card a host opened on a place
   *  (`openPlace`), which stays when the pointer is elsewhere, until a click or another place under the pointer. */
  let shown: { capture: Capture | null; lookupId: string | null; anchor: Anchor; range?: Range; held?: boolean } | null = null;
  const marker = createMarker(deps.regions, deps.images === undefined ? undefined : (sets) => deps.images?.paint(sets));
  /** The looked-up place under the pointer. It draws hot, and so does the place whose card is open. */
  let pointed: Capture['id'] | null = null;
  const lightUp = (): void => { marker.light(litLookup(card.isOpen() ? (shown?.lookupId ?? null) as Capture['id'] | null : null, pointed)); };
  /** The pointer left the window, or the page scrolled under a still pointer: no place is pointed at until the pointer moves again. */
  const unpoint = (): void => {
    if (pointed === null) return;
    pointed = null;
    lightUp();
  };
  const lookUpAt = (range: Range): void => {
    const capture = surface.captureSelection(range);
    if (capture !== null) lookUp(capture, range, false);
  };

  /** Lookups still streaming, and those discarded meanwhile: a discard waits for `settled`, since the lookup is saved only then. */
  const streaming = new Set<string>();
  const discardOnSettle = new Set<string>();
  /** The last lookup and the last error of this surface, kept only in this frame's memory until the user opens the report page from here. */
  let last: LookupSnapshot | null = null;
  let lastError: ErrorLogEntry | null = null;
  const logError = (code: string): void => {
    lastError = { code, at: Date.now(), surface: deps.where };
    if (code !== EXTENSION_RELOADED) deps.request({ type: 'log_error', code, surface: deps.where }).catch(() => {});
  };
  const fail = (error: { code: string; message: string }): void => {
    logError(error.code);
    card.fail(error);
  };
  /** Whether the open card's lookup lost its connection before it ended. Chrome closes the port of an update a moment before it cuts the script off. */
  let cut = false;
  const breakOff = (error: { code: string; message: string }): void => {
    cut = true;
    fail(error);
  };
  const frames = deps.frames;
  /** One card at a time in the tab: the frame that opens one tells the others, which close theirs, and remember where it is to close it on their own clicks. */
  let cardIn: number | null = null;
  const announce = (): void => {
    if (frames === undefined || (deps.top && document.querySelector('iframe, frame') === null)) return;
    cardIn = null;
    void frames.relay('all', { kind: 'card_opened' }).catch(() => {});
  };
  /** Which card a lookup opens: its own, or, in a frame too small for it whose parent is the top frame, one the top frame shows (`guestCard`). */
  const guest = frames !== undefined && !deps.top && window.parent === window.top ? guestCard((message) => frames.relay('top', message), { open: (...args) => popup.open(...args), apply: (event) => popup.apply(event), fail: (error) => popup.fail(error), signIn: (state) => popup.signIn(state), close: () => popup.close(), isOpen: () => popup.isOpen() }) : null;
  let card: Card = { open: () => {}, apply: () => {}, fail: () => {}, signIn: () => {}, close: () => {}, isOpen: () => false };
  /** `read`: the words the lookup stands on, as read (its anchor), when the range may hold less or more: a selection that ends inside a word. */
  const openCard = (anchor: Anchor, opened: Parameters<Card['open']>[1], read?: string): void => {
    const scan = opened.scan === undefined && anchor instanceof Range ? deps.scanAt?.(anchor) ?? null : null;
    const model = scan === null ? opened : { ...opened, scan: { read: scan.read, guess: null, ask: false, fixed: wordOf(opened.text) !== wordOf(read ?? scan.read) } };
    stage.opening('card');
    const next: Card = guest !== null && tooSmall({ width: window.innerWidth, height: window.innerHeight }) ? guest : popup;
    if (next !== card) card.close();
    card = next;
    card.open(anchor, model);
    tellDiscards();
    announce();
  };
  /** The dictionary of a mark's card, which the marks of the page come without (`Link.dictionary`): read as the pointer starts resting on the mark, so it is
   *  there by the time the card opens, and kept until the page's marks are read again. */
  const dictionaries = new Map<LookupId, { entry: MarkEntry } | Promise<void>>();
  const readDictionary = (mark: MarkView): void => {
    const read = deps.link.dictionary;
    if (read === undefined || mark.mode !== 'word' || dictionaries.has(mark.lookupId)) return;
    const id = mark.lookupId;
    dictionaries.set(id, read(id).then((entry) => { if (dictionaries.has(id)) dictionaries.set(id, { entry }); }, () => { dictionaries.delete(id); }));
  };
  /** Opens the card of a looked-up place. A dictionary still on its way fills the card when it comes, if the card still shows that place. */
  const openMark = (anchor: Range, mark: MarkView): void => {
    readDictionary(mark);
    const held = dictionaries.get(mark.lookupId);
    const model = markModel(mark, held === undefined || held instanceof Promise ? undefined : held.entry);
    openCard(anchor, model);
    if (!(held instanceof Promise)) return;
    void held.then(() => {
      const read = dictionaries.get(mark.lookupId);
      if (read === undefined || read instanceof Promise || read.entry === null || shown?.capture !== null || shown.lookupId !== mark.lookupId) return;
      card.apply({ type: 'dictionary', entry: markDictionary(mark, read.entry) });
    });
  };
  /** How many lookups the open card's "Bỏ" erases (`wordLookupCount`). */
  const discardCount = (): number => {
    if (shown === null || shown.lookupId === null) return 1;
    const word = shown.capture === null ? null : { mode: deriveKeys(shown.capture).mode, text: shown.capture.text };
    return wordLookupCount(drawn?.marks ?? [], shown.lookupId as Capture['id'], word);
  };
  /** A card the top frame shows for this frame asks for the count when it opens, and the top frame has no marks of this frame to count in. */
  const tellDiscards = (): void => {
    if (guest !== null && card === guest && card.isOpen()) guest.discards(discardCount());
  };
  /** `checked`: the word was read from a picture, and the reader has said what it is (`PopupHandlers.scan`). */
  const lookUp = (capture: Capture, anchor: Anchor, force: boolean, quota = false, checked = false): void => {
    // A lookup asked again from the card, whose focus it is, keeps the editor of the first one.
    const from = writingOf(anchor);
    if (from !== null || !popup.contains(deepActive())) writing = from;
    popup.hideBubble();
    deps.onLookup?.(anchor);
    // A word Meng was not sure it read right is asked about first, so no lookup is spent on a misread word.
    const scan = checked || force || !(anchor instanceof Range) ? null : deps.scanAt?.(anchor) ?? null;
    if (scan?.unsure === true && deriveKeys(capture).mode === 'word') {
      shown = { capture, lookupId: null, anchor };
      openCard(anchor, { text: scan.read, mode: 'word', dictionary: null, sections: [], state: 'mark', error: null, scan: { read: scan.read, guess: scan.guess(), ask: true, fixed: false } });
      lightUp();
      return;
    }
    const page = capture.page;
    last = snapshotOf(capture, anchor instanceof Range ? anchor : null, page.kind === 'web' ? page.url : page.url ?? `pdf:${page.fingerprint}`);
    if (anchor instanceof Range) deps.images?.kept(capture.id, anchor);
    const place = takenAt(capture.anchor);
    marker.made(capture.id, place);
    shown = { capture, lookupId: capture.id, anchor };
    openCard(anchor, { text: capture.text, mode: deriveKeys(capture).mode, lone: isLone(capture), dictionary: 'loading', sections: [], state: 'loading', error: null }, capture.anchor?.exact);
    lightUp();
    cut = false;
    let port: PortLike;
    try {
      port = deps.connect();
    } catch {
      breakOff(RELOADED);
      return;
    }
    streaming.add(capture.id);
    port.onEvent((event) => {
      if (shown?.lookupId === capture.id) card.apply(event);
      // A lookup that ended well may end with one line on what is new, unless the card says that the payer changed; the background decides, so tabs share one count.
      if (event.type === 'payer' && event.notice === null && event.next === null && shown?.lookupId === capture.id && card === popup) {
        void send({ type: 'news_line' }).then((line) => { if (shown?.lookupId === capture.id && card === popup) popup.news(line as NewsLine | null); }, () => {});
      }
      if (event.type === 'settled') {
        if (event.error !== null) logError(String(event.error.code));
        streaming.delete(capture.id);
        // A lookup answered from the vault keeps the id of the saved one, whose place may be another copy of the sentence.
        marker.made(event.item.id, place);
        if (shown !== null) shown.lookupId = heldAfterSettled(shown.lookupId, capture.id, event.item.id);
        tellDiscards();
        lightUp();
        if (discardOnSettle.delete(capture.id)) void send({ type: 'erase_word', id: event.item.id, page: capture.page }).then(() => channel.refresh(), () => {});
        else void channel.refresh().catch(() => {});
      }
    });
    // A port cut before `settled` leaves the card waiting forever, unless it says why: the extension reloaded, or the background stopped.
    port.onClose(() => {
      if (!streaming.delete(capture.id)) return;
      discardOnSettle.delete(capture.id);
      if (shown?.lookupId === capture.id) breakOff(deps.alive() ? INTERRUPTED : RELOADED);
    });
    try {
      port.post(quota ? { capture, force, quota } : { capture, force });
    } catch {
      streaming.delete(capture.id);
      breakOff(RELOADED);
    }
  };
  /** A call to the background. Once the extension has reloaded under this page, the open card says to reload the page. */
  const send = (request: ContentRequest): Promise<unknown> => deps.request(request).catch((error: unknown) => {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === EXTENSION_RELOADED) fail(RELOADED);
    throw error;
  });
  /** The editor or field the open card's word came from (`writingOf`). */
  let writing: Writing | null = null;
  /** An Esc that closed the card gives the focus back to the editor its word came from, with the word still selected, unless the reader has gone on to
   *  something else meanwhile: a click on the card's text takes the focus from the editor, and typing would then go nowhere. */
  const giveBack = (to: Writing | null): void => {
    if (to === null || !to.element.isConnected) return;
    const active = deepActive();
    if (active === to.element || (active !== null && active !== document.body && !popup.contains(active))) return;
    to.restore();
  };
  const closeCard = (): void => {
    writing = null;
    const looked = card.isOpen() && shown !== null && shown.capture !== null;
    card.close();
    if (looked) deps.onCardClosed?.();
  };
  const act = (action: PopupAction): void => {
    const id = shown?.lookupId ?? null;
    switch (action) {
      case 'details': {
        const place = marker.placed().find((one) => one.mark.lookupId === id);
        if (place !== undefined) {
          marker.focus(place.mark.lookupId);
          channel.focused(place.mark.lookupId);
        }
        send({ type: 'open_panel' }).catch(() => {});
        return;
      }
      case 'discard':
        // Every lookup of the word on this page goes, as with the side panel's "Bỏ": a lookup still streaming is saved only at `settled`.
        if (id !== null && streaming.has(id)) discardOnSettle.add(id);
        else if (id !== null) send({ type: 'erase_word', id: id as Capture['id'], page: shown?.capture?.page ?? surface.pageRef() }).then(() => channel.refresh()).catch(() => {});
        closeCard();
        lightUp();
        return;
      case 'again':
      case 'use_quota':
        if (shown?.capture) lookUp({ ...shown.capture, id: newLookupId(Date.now() as never), capturedAt: Date.now() as never }, shown.anchor, true, action === 'use_quota');
        else if (shown?.range) lookUpAt(shown.range);
        return;
      case 'open_keys':
        send({ type: 'open_options', section: 'keys' }).catch(() => {});
        return;
      case 'sign_in':
        card.signIn('waiting');
        send({ type: 'sign_in' }).then((result) => {
          const status = (result as { status?: unknown } | null)?.status;
          if (status === 'refused' || status === 'in_options') return card.signIn({ failed: status });
          card.signIn('done');
          act('again');
        }, (error: unknown) => card.signIn({ failed: typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : 'sign_in_failed' }));
        return;
      case 'update':
        send({ type: action }).catch(() => {});
        return;
      case 'report':
        send({ type: 'open_report', opening: { from: deps.where, kind: 'bug', error: lastError, spot: last, url: last?.url ?? null, lookup: null } }).catch(() => {});
        return;
      case 'reload':
        location.reload();
    }
  };
  const popup = createPopup({
    action: act,
    bubble: () => { if (offered !== null) lookUp(offered.capture, offered.anchor, false); },
    pin: (tab) => { send({ type: 'pin', tab }).catch(() => {}); },
    mTipShown: () => { send({ type: 'm_tip_shown' }).catch(() => {}); },
    news: (choice) => { send({ type: choice === 'open' ? 'open_news' : 'news_quiet' }).catch(() => {}); },
    mark: markOf,
    scan: (text) => {
      if (shown?.capture == null) return;
      lookUp(retyped(shown.capture, shown.capture.text, text, newLookupId(Date.now() as never), Date.now() as never), shown.anchor, false, false, true);
    },
    discards: discardCount,
    ...(deps.images === undefined ? {} : { pictures: deps.images.pictures }),
    keep: (around) => stage.kept('card', around),
  });
  card = popup;
  stage.join('card', {
    open: () => card.isOpen() || (host?.frame() ?? null) !== null,
    close: () => {
      closeCard();
      host?.close();
      // Forgetting the card lets the pointer that rests on the same underline open it again, as after a click elsewhere.
      shown = null;
      lightUp();
    },
  });
  stage.join('mDot', { open: () => popup.bubbleShown(), close: () => popup.hideBubble() });
  /** The top frame's second card, for the lookups of small frames (`guestHost`), made when the first one asks. */
  let host: GuestHost | null = null;
  const tokens = deps.top && frames !== undefined ? frameTokens() : null;
  const hostFor = (): GuestHost => {
    if (host !== null) return host;
    const shell = createPopup({
      action: (action) => {
        // The side panel opens only within the click, so the top frame opens it here and the frame then goes to its place.
        if (action === 'details') send({ type: 'open_panel' }).catch(() => {});
        made.action(action);
      },
      bubble: () => {},
      pin: (tab) => { send({ type: 'pin', tab }).catch(() => {}); },
      mTipShown: () => {},
      discards: () => made.discards(),
    });
    if (prefs !== null) shell.setPrefs(prefs.locale, prefs.pinned, 0);
    const made = guestHost(shell, tokens ?? (async () => null), (frame, event) => { void frames?.relay(frame, { kind: 'card_event', event }).catch(() => {}); });
    host = made;
    return made;
  };
  const shutCard = (): void => {
    if (!card.isOpen()) return;
    closeCard();
    shown = null;
    lightUp();
  };
  deps.link.listen((message, respond) => {
    const typed = message as Partial<Relayed>;
    if (typed.type !== 'relay' || frames === undefined || typeof typed.from !== 'number') return false;
    const from = typed.from;
    const heard = typed.message as FrameMessage;
    switch (heard.kind) {
      case 'card_opened':
        if (from === frames.self) return false;
        cardIn = from;
        // One card in the tab: a card in another frame is a card that opens here too, so this frame's acts give way as to its own.
        if (host?.frame() !== from) stage.opening('card');
        shutCard();
        popup.hideBubble();
        if (host !== null && host.frame() !== from) host.close();
        return false;
      case 'close_card':
        shutCard();
        return false;
      case 'card':
        if (!deps.top) return false;
        // The card of a small frame's lookup shows in this frame (`guestHost`): an act of this frame's stage like its own card.
        // A second lookup of the frame whose card already shows here keeps that card: closing it would tell the frame its card closed.
        if (heard.call.op === 'open' && host?.frame() !== from) stage.opening('card');
        void hostFor().heard(from, heard.call).then(respond, () => respond(false));
        return true;
      case 'card_event':
        if (heard.event.op === 'closed') {
          guest?.closed();
          if (card === guest) {
            shown = null;
            lightUp();
          }
        } else act(heard.event.action as PopupAction);
        return false;
      default:
        return false;
    }
  });

  const view = {
    page: () => surface.pageRef(),
    draw: (marks: PageMarks, next: ExtensionPrefs, done: () => void) => {
      if (prefs === null) marker.setStyle(PAGE_STYLE);
      popup.setPrefs(next.locale, next.pinned, next.mTipsLeft, next.hoverLookup, dotOf(next));
      host?.setPrefs(next.locale, next.pinned);
      prefs = next;
      if (marks !== drawn) dictionaries.clear();
      drawn = marks;
      tellDiscards();
      marker.draw(marks, () => {
        popup.mark(marker.placed().length, marks.ignoredBy.length > 0);
        done();
      });
    },
    settled: (run: () => void) => marker.settled(run),
    unsure: () => marker.unsure(),
    state: () => (deps.images === undefined ? marker.state(surface.pageRef()) : { ...marker.state(surface.pageRef()), images: deps.images.lookups() }),
    altM: (blind?: boolean) => altM(blind === true && !document.hasFocus() ? null : document.activeElement, blind === true),
    lastLookup: () => last,
    focus: (lookupId: Parameters<typeof marker.focus>[0]) => {
      const place = marker.focus(lookupId);
      if (place?.range) deps.onFocus?.(place.range);
    },
    unfocus: () => { marker.unfocus(); },
  };
  const channel = await openChannel(deps.link, view, { top: deps.top, tabId: deps.tabId, pageKey: pageKeyOf, ...(frames === undefined ? {} : { relay: (to, message) => frames.relay(to, message) }) });

  /** `editing`: the selection is in a field or an editor, where the M dot waits for a mouse selection made a while after the last keystroke (`editingQuiet`). */
  const read = (): { capture: Capture; anchor: Anchor; quiet: boolean; editing: boolean } | null => {
    // The text of an input or a textarea is not in the page's selection: Chrome keeps it in the field.
    const field = deps.where === 'popup' ? fieldOf(document.activeElement) : null;
    if (field !== null) {
      const span = fieldSpan(field);
      const capture = span === null ? null : fieldCapture(field, span, surface.pageRef(), prefs?.snapToWord ?? true);
      return capture === null || span === null ? null : { capture, anchor: fieldAnchor(field, span), quiet: false, editing: true };
    }
    // The words chosen in the text read in images are not a selection of the page (`selected`).
    let range = deps.images?.selected() ?? null;
    if (range === null) {
      range = selectedRange(document.getSelection());
      if (range === null) return null;
    }
    const capture = deps.owns(range) ? surface.captureSelection(range) : null;
    // A copy, because the selection's own range changes with the next selection.
    if (capture === null) return null;
    return { capture, anchor: surface.anchorOf?.(range) ?? range.cloneRange(), quiet: quietAt(range), editing: deps.where === 'popup' && editableAt(range) };
  };
  /** `clicks` is the click count of the mouseup: after a double or triple click away from the text it selected, the selection stays without the M dot. */
  const offer = (pointer?: Released, clicks = 0): void => {
    const now = read();
    offered = now === null ? null : { capture: now.capture, anchor: now.anchor };
    const beside = pointer !== undefined && clicks >= 2 && now !== null
      && (!onSelection(now.anchor, clicks, pointer.x, pointer.y, pointer.under) || swapped(press.on, pointer.under, now.capture.text));
    // The click opened a dialog over the text it fell on.
    const opened = pointer?.under instanceof Element && pointer.under.isConnected && coveredAt(pointer.under, pointer.x, pointer.y);
    if (now === null || now.quiet || beside || opened || (now.editing && editingQuiet(pointer !== undefined, Date.now(), deps.lastEdit?.() ?? null)) || !stage.may('mDot')) popup.hideBubble();
    else {
      stage.opening('mDot');
      popup.showBubble(now.anchor, pointer);
    }
  };
  const press = watchPress();
  let due: ReturnType<typeof setTimeout> | undefined;
  /** Offers once the browser has moved the selection. On a busy page both clicks of a double click come before the first timer runs, and the word it selected
   *  would be read twice: only the last one counts. */
  const offerSoon = (...at: Parameters<typeof offer>): void => {
    clearTimeout(due);
    const { held } = press;
    const [pointer, clicks = 0] = at;
    // A click, a drag or a key that left the page's selection as it was selected nothing, such as a press on a toolbar that keeps the selection: the M dot does
    // not come back for it. A drag that took the same text again began at that text.
    const idle = (): boolean => {
      const range = clicks >= 2 || deps.images?.selected() != null ? null : selectedRange(document.getSelection());
      if (range === null || !sameBounds(range, held)) return false;
      return pointer === undefined || Math.hypot(pointer.x - press.x, pointer.y - press.y) < 4 || !onSelection(range, 3, press.x, press.y, range.commonAncestorContainer);
    };
    due = setTimeout(() => { if (!idle()) offer(...at); }, 0);
  };
  // On the window and in the capture phase, so a page that stops these events on their way up (an editor, a drag library) does not keep the M dot away.
  window.addEventListener('mouseup', (event) => {
    // A right click, or a Ctrl click that opens the menu on a Mac, selects a word in some browsers: that word is for the menu, not for Meng.
    if (!event.isTrusted || event.button !== 0 || event.ctrlKey || popup.contains(event)) return;
    // Shift and a click on a row picks the rows between, and the browser selects their text with them.
    if (event.shiftKey && event.detail < 2 && event.target instanceof Element && getComputedStyle(event.target).cursor === 'pointer') return;
    offerSoon({ x: event.clientX, y: event.clientY, under: event.composedPath()[0] }, event.detail);
  }, true);
  window.addEventListener('keyup', (event) => { if (event.isTrusted && movesSelection(event.key)) offerSoon(); }, true);
  /** The image under the pointer that Alt+M would read. */
  const aimed = (): Element | null => (hoverAt === null ? null : deps.images?.under(hoverAt.x, hoverAt.y) ?? null);
  /** What Alt+M does here: open the side panel on the open card's word, look up the selection, read the image under the pointer, or open the side panel.
   *  In a field with no selection it does nothing, since Alt+M types a letter on some keyboards (µ on a Mac). */
  const altAction = (target: EventTarget | null): 'details' | 'lookup' | 'scan' | 'panel' | null => {
    if (card.isOpen() && shown !== null) return 'details';
    if ((read() ?? offered) !== null) return 'lookup';
    if (typing(target)) return null;
    return aimed() !== null ? 'scan' : 'panel';
  };
  /** `blind`: the background opened the side panel already (`ShortcutNotice`). Every Alt+M on a page with text in images answers on the page, even the one
   *  that only opens the side panel: the image under the pointer is read, or the images Meng can read show their red dots (`Layers.press`). */
  const altM = (target: EventTarget | null, blind = false): boolean => {
    const action = altAction(target);
    if (action === 'details') act('details');
    if (action === 'panel' && !blind) send({ type: 'open_panel' }).catch(() => {});
    if (action === 'panel' && hoverAt !== null && deps.pictures?.on(hoverAt) === true) deps.pictures.altM(hoverAt);
    if ((action === 'scan' || action === 'panel') && deps.images !== undefined) {
      if (action === 'scan') {
        popup.hideBubble();
        popup.close();
      }
      deps.images.press(action === 'scan' ? aimed() : null, hoverAt);
    }
    // Read again: a selection made with no mouse or arrow key (a touch, a page script) never reached `offer`.
    const now = action === 'lookup' ? read() ?? offered : null;
    if (now !== null) {
      popup.setStill(true);
      lookUp(now.capture, now.anchor, false);
      popup.setStill(false);
    }
    return action !== null;
  };
  /** Whether the last Esc pressed closed something of Meng's, so the page hears neither its press nor its release. */
  let escaped = false;
  /** When this frame last told the background that Alt+M would not just open the side panel. */
  let intended = -Infinity;
  let said = -Infinity;
  window.addEventListener('keydown', (event) => {
    if (!event.isTrusted) return;
    // Chrome's Alt+M shortcut takes the M before the page sees it, so the page says at Alt what Alt+M would do: the background opens the side panel while the
    // shortcut still counts as a user gesture, then asks this frame to do the rest (`alt_m`). With no word from the page it opens the side panel, so the page
    // says nothing when that is all Alt+M would do, unless it said otherwise a moment ago: Alt alone, as in Alt+Tab, then does not wake the background.
    // A held Alt says it again, at most once a second, so the intent is still fresh when the M comes.
    if (event.key === 'Alt' && !event.ctrlKey && !event.metaKey && !event.shiftKey && !(event.repeat && performance.now() - said < 1_000)) {
      const action = altAction(event.target);
      const panel = action === 'details' || action === 'panel';
      const now = performance.now();
      // On a picture of the PDF viewer, Alt+M also says why it reads nothing there, so the background is told even though it only opens the side panel.
      const picture = action === 'panel' && hoverAt !== null && deps.pictures?.on(hoverAt) === true;
      if (action !== 'panel' || picture || now - intended < INTENT_MS) {
        said = now;
        intended = panel ? -Infinity : now;
        deps.request({ type: 'alt_intent', panel }).catch(() => {});
      }
    }
    // Without the shortcut (the user removed it in chrome://extensions/shortcuts), the page sees Alt+M itself.
    if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyM' && !event.repeat && altM(event.target)) event.preventDefault();
    // Esc closes one layer of Meng's at a time, from the inside out (`Stage.escape`): a panel, a card, then the frames on images; then the note. Only an Esc
    // that closes none of them goes on to the page, which may close its lightbox with it. So the reader who closes a card can pick the
    // next word of the same image. An Esc inside a composition is the input method's and closes nothing.
    if (event.key !== 'Escape' || event.isComposing) return;
    if (popup.dropQuestion()) {
      escaped = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    } else {
      const from = card.isOpen() ? writing : null;
      escaped = stage.escape() || (deps.images?.off() ?? false);
      if (!card.isOpen()) giveBack(from);
      lightUp();
      if (escaped) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      // The words that Esc unpicked in an image are no longer what the next Alt+M looks up, nor what the M dot offers.
      if (read() === null) {
        offered = null;
        popup.hideBubble();
      }
    }
  }, true);
  // Some pages close their lightbox when Esc comes up, not when it goes down (Wikipedia): the Esc Meng used stays Meng's until it is released.
  window.addEventListener('keyup', (event) => {
    if (!event.isTrusted || event.key !== 'Escape' || !escaped) return;
    escaped = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  // On a page where the reader had Meng read an image, a double click on a word of an image reads that image too, as Alt+M would, then picks the word and offers
  // the M dot, as a double click on the page's text does. Anywhere else a double click on an image is the page's own (it opens a mail, a file, zooms a map).
  window.addEventListener('dblclick', (event) => {
    if (!event.isTrusted || event.button !== 0 || deps.images === undefined || popup.contains(event) || host?.contains(event) === true) return;
    const selection = document.getSelection();
    if (selection !== null && /\p{L}/u.test(selection.toString())) return;
    const image = deps.images.asked(event.clientX, event.clientY);
    if (image === null) return;
    const pointer = { x: event.clientX, y: event.clientY };
    popup.hideBubble();
    void deps.images.scan(image, pointer).then((picked) => { if (picked) offer(pointer, 2); });
  }, true);
  window.addEventListener('mousedown', (event) => {
    if (!event.isTrusted || popup.contains(event) || host?.contains(event) === true) return;
    popup.hideBubble();
    // A press on a looked-up place is for the page: the card waits for the pointer to move and rest there again.
    stopOpening();
    if (card.isOpen()) closeCard();
    host?.close();
    if (cardIn !== null) void frames?.relay(cardIn, { kind: 'close_card' }).catch(() => {});
    cardIn = null;
    shown = null;
    lightUp();
  }, true);
  // A click in another frame of the tab takes the focus from this one: its M dot goes, as it would on a click elsewhere in this frame.
  window.addEventListener('blur', () => popup.hideBubble());
  // The hover card opens once the pointer has rested on an underlined place for HOVER_OPEN_MS, and closes HOVER_CLOSE_MS after the pointer has left both
  // the place and the card, long enough to cross the gap between them. It does not open while the M button waits on a selection,
  // nor over a card of the host's own (`busy`): the reader acting on the text gets the screen to itself.
  const HOVER_OPEN_MS = 200;
  const HOVER_CLOSE_MS = 300;
  let opening: { lookupId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  let closing: ReturnType<typeof setTimeout> | null = null;
  let hoverAt: { x: number; y: number } | null = null;
  const stopOpening = (): void => {
    if (opening !== null) clearTimeout(opening.timer);
    opening = null;
  };
  const stopClosing = (): void => {
    if (closing !== null) clearTimeout(closing);
    closing = null;
  };
  let checking = false;
  /** A button is down: the reader drags a selection or something of the page across the words, and reads none of them. */
  let dragging = false;
  const quiet = (): boolean => dragging || offered !== null || (deps.busy?.() ?? false) || !stage.may('card');
  const check = (onCard: boolean): void => {
    const hit = hoverAt === null || prefs === null || onCard ? null : marker.at(hoverAt.x, hoverAt.y);
    pointed = (hit?.mark.lookupId ?? null) as Capture['id'] | null;
    lightUp();
    if (hoverAt === null || prefs === null || (shown !== null && shown.capture !== null)) {
      stopOpening();
      stopClosing();
      return;
    }
    if (onCard) {
      stopOpening();
      stopClosing();
      return;
    }
    if (hit !== null && shown?.lookupId === hit.mark.lookupId) {
      stopOpening();
      stopClosing();
      return;
    }
    // In a host's own text, a video's subtitle, the card follows at once from one looked-up place to the next on the same line: only the first card waits
    // for the pointer to rest. A place on another line keeps the wait, because the pointer crosses those lines on its way to the card. On any other page a
    // line holds many places, and a pointer on its way to the card's buttons crosses them: there every card waits (break test of 19/12/2026).
    if (hit !== null && shown !== null && shown.capture === null && !quiet() && inHome(hit.range) && sameLine(shown.anchor, hit.range)) {
      stopOpening();
      stopClosing();
      shown = { capture: null, lookupId: hit.mark.lookupId, anchor: hit.range, range: hit.range };
      openMark(hit.range, hit.mark);
      lightUp();
      return;
    }
    if (hit === null || quiet()) stopOpening();
    else if (opening?.lookupId !== hit.mark.lookupId) {
      stopOpening();
      readDictionary(hit.mark);
      opening = {
        lookupId: hit.mark.lookupId,
        timer: setTimeout(() => {
          opening = null;
          const still = hoverAt === null ? null : marker.at(hoverAt.x, hoverAt.y);
          if (still === null || still.mark.lookupId !== hit.mark.lookupId || (shown !== null && shown.capture !== null) || quiet()) return;
          stopClosing();
          shown = { capture: null, lookupId: still.mark.lookupId, anchor: still.range, range: still.range };
          openMark(still.range, still.mark);
          lightUp();
        }, HOVER_OPEN_MS),
      };
    }
    if (shown !== null && shown.held !== true && closing === null) {
      closing = setTimeout(() => {
        closing = null;
        if (shown !== null && shown.capture === null && shown.held !== true) {
          card.close();
          shown = null;
          lightUp();
        }
      }, HOVER_CLOSE_MS);
    }
  };
  document.documentElement.addEventListener('mouseleave', () => {
    hoverAt = null;
    unpoint();
  });
  /** Where the last mousemove left the pointer. A scroll forgets it: the move Chrome sends after a scroll, at the same spot, reads the page under the pointer again. */
  let lastMove: { x: number; y: number } | null = null;
  document.addEventListener('scroll', () => {
    lastMove = null;
    unpoint();
  }, { capture: true, passive: true });
  // On the window and in the capture phase, so a page that stops the event on its way up, as a video player may, does not keep the hover card away.
  window.addEventListener('mousemove', (event) => {
    if (!event.isTrusted || stillPointer(lastMove, event)) return;
    hoverAt = lastMove = { x: event.clientX, y: event.clientY };
    dragging = event.buttons !== 0;
    if (checking) return;
    checking = true;
    const onCard = popup.contains(event);
    requestAnimationFrame(() => {
      checking = false;
      check(onCard);
    });
  }, { capture: true, passive: true });
  return Object.assign(channel, {
    offer,
    lookUpAt,
    cardOpen: () => card.isOpen(),
    places: () => marker.placed().flatMap(({ range, mark }) => (range === null ? [] : [{ lookupId: mark.lookupId as string, text: mark.text, meaning: mark.meaning, range }])),
    openPlace: (lookupId: string): boolean => {
      const place = marker.placed().find((one) => one.mark.lookupId === lookupId && one.range !== null);
      if (place?.range == null || (shown !== null && shown.capture !== null)) return false;
      stopOpening();
      stopClosing();
      shown = { capture: null, lookupId: place.mark.lookupId, anchor: place.range, range: place.range, held: true };
      openMark(place.range, place.mark);
      lightUp();
      return true;
    },
    moved: () => popup.follow(),
    handing: (): Handover => {
      if (!card.isOpen()) return popup.bubbleShown() ? { offer: true } : {};
      if (shown?.capture != null && cut) return { offer: true };
      if (shown?.lookupId == null || streaming.has(shown.lookupId)) return {};
      return { card: shown.lookupId, video: shown.anchor.commonAncestorContainer.parentElement?.closest('[data-meng-home]') != null };
    },
    closeCard: shutCard,
    lookUpNow: (): boolean => {
      const now = read();
      if (now === null) return false;
      lookUp(now.capture, now.anchor, false);
      return true;
    },
  });
}
