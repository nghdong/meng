/** Where the note card, the highlight toolbar and the note preview stand. None of them covers the highlight it is about, nor its bubble: the card and the
 *  toolbar go under the highlight's last line (the toolbar from where that line starts), or over its first line when the window has no room below; the preview goes over the highlight and its bubble, or
 *  under the last line when the window has no room above. */

export interface Box { left: number; top: number; right: number; bottom: number }
/** `top` from the top of the window, or `bottom` from its bottom, for a box whose height is not known before it shows. */
export type Place = { left: number; top: number } | { left: number; bottom: number };
export const GAP = 8;

const across = (from: number, width: number, view: number): number => Math.max(GAP, Math.min(from, view - width - GAP));

/** A box of `size` beside a highlight from `first` (its first line) to `last` (its last line), reaching `reach` px past the end of the last line, or,
 *  with `reach` 'start', starting where the last line starts: a toolbar is anchored at its left edge, so what it shows later never moves what it shows first. */
export function besideNote(first: Box, last: Box, size: { width: number; height: number }, view: { width: number; height: number }, reach: number | 'start'): Place {
  const left = across(reach === 'start' ? last.left : last.right + reach - size.width, size.width, view.width);
  if (last.bottom + GAP + size.height <= view.height - GAP) return { left, top: last.bottom + GAP };
  if (first.top - GAP - size.height >= GAP) return { left, bottom: view.height - (first.top - GAP) };
  // No room on either side: the side with more room, kept in the window.
  return view.height - last.bottom >= first.top ? { left, top: Math.min(last.bottom + GAP, view.height - GAP - size.height) } : { left, top: GAP };
}

/** The preview of a note: by its bubble, like a tooltip, over the highlight's first line and the bubble, so it covers no line of a highlight of several lines;
 *  or under the highlight's last line. */
export function peekPlace(bubble: Box, first: Box, last: Box, size: { width: number; height: number }, view: { width: number; height: number }): Place {
  const left = across(bubble.left + 50 - size.width, size.width, view.width);
  const above = Math.min(bubble.top, first.top) - 6;
  if (above - size.height >= GAP) return { left, bottom: view.height - above };
  return { left, top: last.bottom + GAP };
}
