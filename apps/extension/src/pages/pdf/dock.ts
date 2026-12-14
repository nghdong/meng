/** When the dock at the bottom of the viewer hides and shows. Proposal, approved by Đông on the mockup board "Dock ẩn hiện thế nào".
 *  It collapses in place to a small page-number pill; it never hides completely, and a plain mouse move never brings it back. */
export const DOCK = {
  /** Scrolled down this far in one go, the dock collapses. */
  hideAfter: 100,
  /** Scrolled up this far in one go, it comes back. */
  showAfter: 40,
  /** The pointer rests this long at the bottom of the reading area. */
  dwell: 200,
  /** How tall that bottom area is. */
  hotZone: 64,
  /** Shown this long when a file opens and when the reader reaches the last page. */
  peekOpen: 3000,
  /** Shown this long after a shortcut, so the reader sees its effect (the zoom level). */
  peekKey: 1500,
  /** A jump (outline, find, page number, a note) scrolls the page: scrolls this soon after it do not count. */
  jumpQuiet: 500,
} as const;

export interface ScrollRun { last: number; down: number; up: number }
export const scrollRun = (top: number): ScrollRun => ({ last: top, down: 0, up: 0 });

/** Feeds one scroll position of a pane. A change of direction starts a new run. */
export function scrollStep(run: ScrollRun, top: number): 'hide' | 'show' | null {
  const delta = top - run.last;
  run.last = top;
  if (delta > 0) {
    run.up = 0;
    run.down += delta;
    if (run.down > DOCK.hideAfter) {
      run.down = 0;
      return 'hide';
    }
  } else if (delta < 0) {
    run.down = 0;
    run.up -= delta;
    if (run.up > DOCK.showAfter) {
      run.up = 0;
      return 'show';
    }
  }
  return null;
}

/** The grey area around the pages, where a click shows or hides the dock. A click on a page, its text or a mark is not. */
export const onGreyArea = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('.page, button, a, input, textarea') === null && target.closest('[data-meng-pdf-container]') !== null;
