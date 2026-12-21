import type { PdfNote } from './notes.ts';
import { inReadingOrder } from './notes.ts';

/** What a step of the reader's own did, for the quiet line an undo shows ("Đã hoàn tác: đổi màu"). */
export type StepKind = 'highlight' | 'color' | 'note' | 'delete';
/** One highlight before and after a step: null before for one made, null after for one deleted. */
export interface Change { before: PdfNote | null; after: PdfNote | null }
export interface Step { kind: StepKind; changes: Change[] }
/** The steps of one open file: `done` to undo, the last at the end; `undone` to redo, the next at the end. */
export interface History { done: Step[]; undone: Step[] }

/** How many steps a file remembers. It forgets them when its tab closes: the history lives only in the viewer's memory. */
export const HISTORY_STEPS = 50;
export const emptyHistory = (): History => ({ done: [], undone: [] });

const same = (a: PdfNote | undefined, b: PdfNote | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);
/** The highlights a step changed, from the list before it to the list after it. */
export function changesOf(before: readonly PdfNote[], after: readonly PdfNote[]): Change[] {
  const old = new Map(before.map((note) => [note.id, note]));
  const now = new Map(after.map((note) => [note.id, note]));
  const changes: Change[] = [];
  for (const id of new Set([...old.keys(), ...now.keys()])) {
    if (!same(old.get(id), now.get(id))) changes.push({ before: old.get(id) ?? null, after: now.get(id) ?? null });
  }
  return changes;
}

/** A new step: the oldest goes past `HISTORY_STEPS`, and whatever was undone can no longer be redone. A step that changed nothing is left out. */
export function record(history: History, step: Step): History {
  if (step.changes.length === 0) return history;
  return { done: [...history.done, step].slice(-HISTORY_STEPS), undone: [] };
}

/** The highlights with a step's changes taken back (`back`) or made again. Each change touches only its own highlight, so what another tab changed
 *  meanwhile on the others stays. */
export function applyStep(notes: readonly PdfNote[], step: Step, back: boolean): PdfNote[] {
  let next = [...notes];
  for (const change of step.changes) {
    const from = back ? change.after : change.before;
    const to = back ? change.before : change.after;
    const id = (from ?? to)!.id;
    next = next.filter((note) => note.id !== id);
    if (to !== null) next.push(to);
  }
  return next.sort(inReadingOrder);
}

/** The highlight an undo or a redo shows the reader: the first one the step leaves on the page, or else the first one it took away, whose page is shown. */
export function focusOf(step: Step, back: boolean): { note: PdfNote; present: boolean } | null {
  for (const change of step.changes) {
    const now = back ? change.before : change.after;
    if (now !== null) return { note: now, present: true };
  }
  const gone = step.changes[0];
  const was = gone === undefined ? null : back ? gone.after : gone.before;
  return was === null ? null : { note: was, present: false };
}

export function undo(history: History, notes: readonly PdfNote[]): { history: History; notes: PdfNote[]; step: Step } | null {
  const step = history.done[history.done.length - 1];
  if (step === undefined) return null;
  return { history: { done: history.done.slice(0, -1), undone: [...history.undone, step] }, notes: applyStep(notes, step, true), step };
}
export function redo(history: History, notes: readonly PdfNote[]): { history: History; notes: PdfNote[]; step: Step } | null {
  const step = history.undone[history.undone.length - 1];
  if (step === undefined) return null;
  return { history: { done: [...history.done, step].slice(-HISTORY_STEPS), undone: history.undone.slice(0, -1) }, notes: applyStep(notes, step, false), step };
}

/** Which key does what: Cmd+Z / Ctrl+Z undoes; Shift+Cmd+Z, Shift+Ctrl+Z and Ctrl+Y redo. */
export function historyKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): 'undo' | 'redo' | null {
  if (event.altKey || !(event.ctrlKey || event.metaKey)) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && event.ctrlKey && !event.metaKey && !event.shiftKey) return 'redo';
  return null;
}
