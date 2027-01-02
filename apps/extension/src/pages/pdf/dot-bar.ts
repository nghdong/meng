import { HOVER_STILL, HOVER_TRAVEL, onM, pointerIn } from '../../content/popup.ts';
import type { NoteColor } from './notes.ts';
import { NOTE_COLORS } from './notes.ts';

/** The bar of Meng PDF that opens out of the M dot ("Nở từ chấm", Đông, 02/01/2027): where it stands and when it opens and folds. At rest a selection shows the
 *  same dot as on a web page, and the M of the bar stands in the dot's column, so a click where the dot was is still a click on the M. */

interface Point { x: number; y: number }
interface View { width: number; height: number }
/** The bar stands from one side of the window: from the left it grows to the right, from the right it grows to the left, and its first button stays put. */
export type BarPlace = { top: number } & ({ left: number } | { right: number });

/** The bar's border and padding, on each side. */
const FRAME = 5;
const BUTTON_GAP = 2;
/** The line before the bin, with its margins. */
const RULE = 5;
const M_SIZE = 20;
const EDGE = 8;
/** The bar starts this far over the top of the dot's box: 1px under the line, so it covers nothing of the line just selected. */
const RISE = 1;
/** A button is 28px, or 44 on a touch screen (`Button`). `m`: whether the bar holds the M. `full`: with the other colors and the bin. */
export function barSize(button: number, m: boolean): { height: number; short: number; full: number } {
  const first = m ? 3 : 2;
  return {
    height: button + 2 * FRAME,
    short: 2 * FRAME + first * button + (first - 1) * BUTTON_GAP,
    full: 2 * FRAME + (first + NOTE_COLORS.length) * button + RULE + (first + NOTE_COLORS.length) * BUTTON_GAP,
  };
}
/** How far the bar's edge stands from the M's. */
const insetOf = (button: number): number => FRAME + (button - M_SIZE) / 2;
/** The bar round the dot, whose box starts at `dot`. Near the right edge of the window the bar is turned round: its M stays in the dot's column and the rest
 *  opens to the left, so nothing moves when it grows. Where neither side holds the whole bar, it takes the roomier one, and `grown` then pushes it in. */
export function barAt(dot: { left: number; top: number }, button: number, m: boolean, view: View, grown = false): BarPlace {
  const { height, full } = barSize(button, m);
  const top = Math.max(EDGE, Math.min(dot.top - RISE, view.height - height - EDGE));
  const left = dot.left - insetOf(button);
  const right = view.width - (dot.left + M_SIZE + insetOf(button));
  const held = (from: number): number => (grown ? Math.max(0, Math.min(from, view.width - full - EDGE)) : from);
  return left + full <= view.width - EDGE || left <= right ? { top, left: held(left) } : { top, right: held(right) };
}
/** The whole bar for a highlight clicked on the page, from its first line to its last: where the dot of that text would be, or over the first line when the
 *  window has no room under the last. `aside`: how far right of the text the dot stands. */
export function barBy(first: { top: number }, last: { right: number; bottom: number }, aside: number, button: number, m: boolean, view: View): BarPlace {
  const { height, full } = barSize(button, m);
  const left = Math.max(EDGE, Math.min(last.right + aside - insetOf(button), view.width - full - EDGE));
  const under = last.bottom + RISE;
  if (under + height <= view.height - EDGE) return { left, top: under };
  return { left, top: Math.max(EDGE, Math.min(first.top - RISE - height, view.height - height - EDGE)) };
}

/** `fold`: how long after the pointer left the bar goes back to the dot. `leave`: how long after that the bar of a highlight goes. `first`: a reader new to
 *  the bar sees it open by itself, that long after the selection and for that long. */
export const BAR_MS = { fold: 220, leave: 450, first: { wait: 400, show: 2_000 } } as const;
/** What shows: nothing, the dot, the bar in its place, or the bar of a highlight. */
export type BarState = 'none' | 'dot' | 'bar' | 'highlight';
/** Opens the bar as the pointer comes onto the dot, and folds it once the pointer has left. By the dot's own rules: a dot under the mouse that made the
 *  selection waits until the pointer has left it once, or, with "Rê chuột vào chấm đỏ là tra luôn" on, until it has gone `HOVER_TRAVEL`. `byPointer`: the pointer
 *  came onto the dot; a bar that opened by itself is no sign that the hand is on the M. */
export function barWatch({ state, open, fold, taught }: { state(): BarState; open(byPointer: boolean): void; fold(): void; taught(): void }) {
  let waiting = false;
  let released: Point | null = null;
  let on = false;
  /** The bar opened by itself: a pointer that waits on the dot may use it all the same. */
  let alone = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const after = (ms: number, run: () => void): void => {
    clearTimeout(timer);
    timer = setTimeout(run, ms);
  };
  return {
    /** A new selection, let go at `at` (null from the keyboard), `inside` the dot or not. */
    offered(at: Point | null, inside: boolean): void {
      clearTimeout(timer);
      on = alone = false;
      waiting = inside;
      released = at;
    },
    /** The pointer moved to `at`, `over` the dot or the bar or not. */
    moved(at: Point, over: boolean, hoverLookup: boolean): void {
      if (released !== null && Math.hypot(at.x - released.x, at.y - released.y) >= HOVER_TRAVEL) {
        released = null;
        if (hoverLookup) waiting = false;
      }
      if (!over) waiting = false;
      const now = state();
      if (now === 'none' || over === on || (over && waiting && !alone)) return;
      on = over;
      if (over) alone = false;
      if (!over) return after(now === 'highlight' ? BAR_MS.leave : BAR_MS.fold, fold);
      clearTimeout(timer);
      if (now === 'dot') open(true);
    },
    /** Where the mouse let the selection go, while the pointer has not gone `HOVER_TRAVEL` from there. */
    released: (): Point | null => released,
    /** The bar was put away under the pointer: it opens again only once the pointer has left and come back. */
    away(): void {
      clearTimeout(timer);
      waiting = on;
      on = alone = false;
    },
    /** Shows the bar to a new reader, then folds it, unless the pointer comes onto it. `taught` counts it. */
    teach(): void {
      after(BAR_MS.first.wait, () => {
        if (state() !== 'dot') return;
        alone = true;
        open(false);
        taught();
        after(BAR_MS.first.show, () => {
          alone = false;
          fold();
        });
      });
    },
    stop: (): void => clearTimeout(timer),
  };
}

/** Which moves count for the hover lookup on the bar's M, which is drawn lower than the dot's. A pointer that comes to the dot and stops under its M looks
 *  nothing up on a web page, and so neither here, though the bar's M has come under it. From then on the bar's M counts as it is drawn: once the pointer has
 *  been on the dot's M, has left the dot, or has stood still and moved on. `onBar`: the pointer is on the bar's M. */
export function hoverGate(dot: { left: number; top: number }, rest: number) {
  let open = false;
  let last: Point & { at: number } | null = null;
  /** The pointer stood still at `last`, so a move away from there is a new one. */
  let stood = false;
  return (at: Point, now: number, onBar: boolean): boolean => {
    if (!open) {
      stood ||= last !== null && now - last.at >= rest;
      open = onM(dot, at) || !pointerIn(dot, at) || (stood && last !== null && Math.hypot(at.x - last.x, at.y - last.y) > HOVER_STILL);
      if (!stood) last = { ...at, at: now };
    }
    return open && onBar;
  };
}

/** How many selections open the bar by themselves, for a reader who has not seen it. */
export const FIRST_BARS = 3;
/** What the device keeps of the bar: the color used last, and how many more times the bar opens by itself. */
export interface BarPrefs { color: NoteColor; firstLeft: number }
export const BAR_KEY = 'pdfBar';
export const barPrefsOf = (stored: unknown): BarPrefs => {
  const { color, firstLeft } = (typeof stored === 'object' && stored !== null ? stored : {}) as Partial<Record<keyof BarPrefs, unknown>>;
  return {
    color: NOTE_COLORS.find((one) => one === color) ?? 'yellow',
    firstLeft: typeof firstLeft === 'number' && Number.isInteger(firstLeft) ? Math.max(0, Math.min(firstLeft, FIRST_BARS)) : FIRST_BARS,
  };
};

/** Alt+H highlights and Alt+N writes a note, beside Alt+M. By the key's place: with Option held, a Mac types another letter. */
export const noteKey = (event: Pick<KeyboardEvent, 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'repeat'>): 'highlight' | 'note' | null => {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return null;
  return event.code === 'KeyH' ? 'highlight' : event.code === 'KeyN' ? 'note' : null;
};
