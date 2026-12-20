import { useEffect, useRef, useState } from 'react';
import type { Translate } from '@meng/ui/i18n';
import { Button } from '@meng/ui/components/button';
import { Textarea } from '@meng/ui/components/textarea';
import { Check, HardDrive, Info, MessageSquareText, Save, Trash2, X } from 'lucide-react';
import { Spinner } from '@meng/ui/components/spinner';
import type { SaveWay } from './chrome.tsx';
import { SignedLine } from './chrome.tsx';
import { caretAt } from '../../content/surface.ts';
import type { Engine } from './engine.ts';
import type { NoteColor, PdfNote } from './notes.ts';
import { FILLS, NOTE_COLORS, lineBoxes } from './notes.ts';

/** The swatches, the note marks and the sidebar dots: the same colors, the yellow full. */
export const SWATCHES: Record<NoteColor, string> = { ...FILLS, yellow: '#ffd23f' };
const BADGE = 'data-meng-note-badge';
const FILL = 'data-meng-note-fill';

const NOTE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/><path d="M7 11h10"/><path d="M7 15h6"/><path d="M7 7h8"/></svg>';

export interface NoteKeeper {
  /** Puts back on this page what pdf.js takes off it. */
  watch(page: Element): void;
  /** Forgets the bands and marks taken off so far: `paintNotes` drew new ones. */
  forget(): void;
  stop(): void;
}
/** pdf.js empties a page of everything but its own layers each time it draws it at a new scale, a zoom included (`PDFPageView.reset`), and the bands came
 *  back only once the page's text layer was drawn again: they blinked for about 50 ms on every zoom (review of PR 73). They are in percent of the page, so
 *  right at any scale: what pdf.js takes off a page, the keeper puts back before the window paints. */
export function noteKeeper(): NoteKeeper {
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const page = record.target;
      if (!(page instanceof HTMLElement) || !page.isConnected) continue;
      for (const node of record.removedNodes) {
        if (!(node instanceof HTMLElement) || node.isConnected) continue;
        if (node.hasAttribute(FILL)) page.insertBefore(node, page.querySelector(':scope > .textLayer'));
        else if (node.hasAttribute(BADGE)) page.append(node);
      }
    }
  });
  return {
    watch: (page) => observer.observe(page, { childList: true }),
    forget: () => { observer.takeRecords(); },
    stop: () => observer.disconnect(),
  };
}

/** Draws the highlights of the rendered pages, in both panes of a split view: one band per line, under the text (`lineBoxes`), in percent of the page
 *  so a zoom keeps them in place until the next paint, and `keeper` keeps them there while pdf.js draws the page again. A highlight with a note gets a small
 *  mark in the page's right margin, level with its last line, so nothing sits on the text. Returns the ranges of each drawn highlight, the active pane's first. */
export function paintNotes(engine: Engine, notes: readonly PdfNote[], container: HTMLElement, label: string, onBadge: (id: string) => void, keeper?: NoteKeeper): Map<string, Range[]> {
  const ranges = new Map<string, Range[]>();
  const old = [...container.querySelectorAll(`[${BADGE}], [${FILL}]`)];
  /** The highlights drawn again, by page. One whose page is between two text layers, as while pdf.js draws it at a new scale, keeps its old bands and mark. */
  const drawn = new Map<Element, Set<string>>();
  for (const note of notes) {
    const places = engine.locateQuote(note.pageIndex, note.anchor);
    if (places.length === 0) continue;
    ranges.set(note.id, places.map(({ range }) => range));
    for (const { range, page } of places) {
      const rects = range.getClientRects();
      const box = page.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const bands = document.createDocumentFragment();
      for (const line of lineBoxes([...rects])) {
        const band = document.createElement('div');
        band.setAttribute(FILL, note.id);
        band.className = 'meng-note-fill';
        band.style.left = `${((line.left - box.left) / box.width) * 100}%`;
        band.style.top = `${((line.top - box.top) / box.height) * 100}%`;
        band.style.width = `${((line.right - line.left) / box.width) * 100}%`;
        band.style.height = `${((line.bottom - line.top) / box.height) * 100}%`;
        band.style.background = FILLS[note.color];
        bands.append(band);
      }
      // pdf.js hides a page's text layer while it draws the page again: a quote found there has no box yet.
      if (bands.childElementCount === 0) continue;
      if (!drawn.has(page)) drawn.set(page, new Set());
      drawn.get(page)!.add(note.id);
      // Under the text layer, so the selection and the find matches stay on top.
      page.insertBefore(bands, page.querySelector(':scope > .textLayer'));
      keeper?.watch(page);
      const last = rects[rects.length - 1];
      if (note.note.trim() === '' || last === undefined) continue;
      const badge = document.createElement('button');
      badge.type = 'button';
      badge.setAttribute(BADGE, note.id);
      badge.setAttribute('aria-label', label);
      badge.title = note.note;
      badge.className = 'meng-note-mark';
      badge.innerHTML = NOTE_ICON;
      badge.style.top = `${(((last.top + last.bottom) / 2 - box.top) / box.height) * 100}%`;
      badge.style.background = SWATCHES[note.color];
      badge.addEventListener('mousedown', (event) => event.stopPropagation());
      badge.addEventListener('click', (event) => {
        event.stopPropagation();
        onBadge(note.id);
      });
      page.append(badge);
    }
  }
  const kept = new Set(notes.map((note) => note.id));
  for (const element of old) {
    const id = element.getAttribute(FILL) ?? element.getAttribute(BADGE) ?? '';
    const page = element.parentElement;
    if (!kept.has(id) || page === null || drawn.get(page)?.has(id) === true) element.remove();
  }
  keeper?.forget();
  return ranges;
}

/** The highlight under a point, if any. */
export function noteAt(ranges: ReadonlyMap<string, readonly Range[]>, x: number, y: number): string | null {
  const caret = caretAt(x, y);
  if (caret === null) return null;
  for (const [id, list] of ranges) {
    for (const range of list) {
      if (!range.isPointInRange(caret.node, caret.offset)) continue;
      for (const rect of range.getClientRects()) if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return id;
    }
  }
  return null;
}

/** Whether two ranges share some text: touching ends do not count. */
export const overlaps = (a: Range, b: Range): boolean =>
  a.compareBoundaryPoints(Range.END_TO_START, b) < 0 && a.compareBoundaryPoints(Range.START_TO_END, b) > 0;
/** The smallest range over `range` and every one of `others`. */
export function spanOf(range: Range, others: readonly Range[]): Range {
  const span = range.cloneRange();
  for (const other of others) {
    if (other.compareBoundaryPoints(Range.START_TO_START, span) < 0) span.setStart(other.startContainer, other.startOffset);
    if (other.compareBoundaryPoints(Range.END_TO_END, span) > 0) span.setEnd(other.endContainer, other.endOffset);
  }
  return span;
}

/** A 20px dot in a 28px button, so it is easy to hit. */
function Swatch({ color, label, pressed, onPick }: { color: NoteColor; label: string; pressed?: boolean; onPick: (color: NoteColor) => void }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={pressed} data-meng-note-color={color}
      onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(color)}
      className="group/swatch grid size-7 shrink-0 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span className={`size-5 rounded-full border border-ink/35 transition-transform group-hover/swatch:scale-110 ${pressed ? 'shadow-[0_0_0_2px_var(--surface),0_0_0_3.5px_var(--ink-soft)]' : ''}`}
        style={{ background: SWATCHES[color] }} />
    </button>
  );
}

export type Spot = { left: number; top: number };
/** The M button is a dot 3px after the end of the selection's last line, near its bottom, and blooms rightwards to 20px there, its tooltip under it (`bubbleSpot` in content/popup.ts).
 *  `rect` is that line (`endRect`). The strip stands above that line, its right edge in line with the bloomed button's, so it stays off the selection
 *  and clear of the tooltip; near the top of the window it goes under the button and its tooltip instead. */
export const toolbarSpot = (rect: DOMRect): Spot => ({
  left: Math.max(8, Math.min(rect.right + 3, window.innerWidth - 32) + 20),
  top: rect.top > 50 ? rect.top - 47 : rect.bottom + 33,
});
export const editorSpot = (rect: DOMRect): Spot => ({
  left: Math.min(Math.max(8, rect.left - 10), window.innerWidth - 302),
  top: rect.bottom + 200 < window.innerHeight ? rect.bottom + 8 : Math.max(8, rect.top - 200),
});

/** After a selection: four colors and Ghi chú, right above the M button. On a highlight without a note: the same strip, its color pressed, and delete. */
export function SelectionToolbar({ t, spot, current, onColor, onNote, onDelete }: {
  t: Translate; spot: Spot; current?: NoteColor; onColor: (color: NoteColor) => void; onNote: () => void; onDelete?: () => void;
}) {
  return (
    <div className="fixed z-30 flex h-9 -translate-x-full items-center gap-0.5 rounded-full border border-hair bg-surface pr-1 pl-1 text-xs font-medium text-ink shadow-float" style={spot}
      role="toolbar" aria-label={t('viewer.highlight')} data-meng-note-toolbar onMouseDown={(event) => event.preventDefault()}>
      {NOTE_COLORS.map((color) => <Swatch key={color} color={color} label={t('viewer.highlightAs', { color: t(`viewer.color.${color}`) })} pressed={current === undefined ? undefined : current === color} onPick={onColor} />)}
      <span className="mx-1 h-4 w-px bg-hair" />
      <button type="button" onClick={onNote} data-meng-note-add
        className="inline-flex h-7 items-center gap-1 rounded-full px-2 outline-none hover:bg-sunk focus-visible:ring-2 focus-visible:ring-ring">
        <MessageSquareText className="size-3.5" />{t('viewer.addNote')}
      </button>
      {onDelete !== undefined && (
        <button type="button" onClick={onDelete} aria-label={t('viewer.deleteNote')} title={t('viewer.deleteNote')} data-meng-note-delete
          className="grid size-7 place-items-center rounded-full outline-none hover:bg-sunk focus-visible:ring-2 focus-visible:ring-ring"><Trash2 className="size-3.5" /></button>
      )}
    </div>
  );
}

/** A selection that runs over two pages: neither a highlight nor a lookup can hold it, so a line where the strip would stand says so. */
export function SelectionHint({ t, spot }: { t: Translate; spot: Spot }) {
  return (
    <div className="fixed z-30 flex h-9 -translate-x-full items-center gap-2 rounded-full border border-hair bg-surface px-3 text-xs font-medium text-ink-soft shadow-float" style={spot}
      role="status" data-meng-cross-page onMouseDown={(event) => event.preventDefault()}>
      <Info className="size-3.5 shrink-0" />{t('viewer.crossPage')}
    </div>
  );
}

export function NoteEditor({ t, note, spot, focus, onChange, onDelete, onClose }: {
  t: Translate; note: PdfNote; spot: Spot; focus: boolean;
  onChange: (patch: Partial<Pick<PdfNote, 'color' | 'note'>>) => void; onDelete: () => void; onClose: () => void;
}) {
  const [text, setText] = useState(note.note);
  const latest = useRef({ text, saved: note.note, onChange });
  latest.current.onChange = onChange;
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (focus) area.current?.focus(); }, [focus]);
  useEffect(() => {
    latest.current.text = text;
    if (text === latest.current.saved) return;
    const timer = setTimeout(() => {
      latest.current.saved = text;
      latest.current.onChange({ note: text });
    }, 400);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => () => {
    if (latest.current.text !== latest.current.saved) latest.current.onChange({ note: latest.current.text });
  }, []);
  return (
    <div className="fixed z-30 flex w-73 flex-col gap-2 rounded-xl border border-hair bg-surface p-2.5 shadow-float" style={spot} data-meng-note-editor={note.id}>
      <div className="flex items-center gap-0.5">
        {NOTE_COLORS.map((color) => <Swatch key={color} color={color} label={t('viewer.highlightAs', { color: t(`viewer.color.${color}`) })} pressed={note.color === color} onPick={(picked) => onChange({ color: picked })} />)}
        <span className="flex-1" />
        <Button variant="ghost" size="icon-sm" aria-label={t('viewer.closeNote')} title={t('viewer.closeNote')} onClick={onClose} data-meng-note-close><X /></Button>
      </div>
      <Textarea ref={area} value={text} placeholder={t('viewer.notePlaceholder')} onChange={(event) => setText(event.target.value)} className="min-h-19 border-hair text-sm"
        onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }} />
      {/* Delete sits at the foot, away from the close button, and the strip above the dock offers to undo it. */}
      <div className="flex">
        <Button variant="ghost" size="sm" className="-ml-1 text-ink-muted hover:text-ink" onClick={onDelete} data-meng-note-delete><Trash2 data-icon="inline-start" />{t('viewer.deleteNote')}</Button>
      </div>
    </div>
  );
}

/** Where the notes are kept: only on this device, with a button to save them into the file, or in the file itself. */
function NotesWhere({ t, save }: { t: Translate; save: SaveWay }) {
  const line = 'flex items-center gap-1.5 px-0.5 pt-0.5 text-xs font-medium text-ink-muted';
  if (save.state === 'saved') return <p className={line} data-meng-notes-where="saved"><Check className="size-3.5" />{t('viewer.notesInFile')}</p>;
  if (save.state === 'saving') return <p className={line} data-meng-notes-where="saving"><Spinner className="size-3.5" />{t('viewer.saving')}</p>;
  if (save.state !== 'unsaved') return <p className={line} data-meng-notes-where="local"><HardDrive className="size-3.5" />{t('viewer.notesLocal')}</p>;
  return (
    <>
    <div className="flex items-center gap-2 rounded-lg border border-hair bg-well py-1.5 pr-1.5 pl-2.5 text-xs font-medium text-ink-soft" data-meng-notes-where="unsaved">
      <span className="size-2 shrink-0 rounded-full bg-[#9a5b12]" aria-hidden="true" />
      <span className="min-w-0 flex-1">{t('viewer.notesUnsaved')}</span>
      <Button size="sm" variant="secondary" className="shrink-0" onClick={save.onSave} data-meng-notes-save>
        <Save data-icon="inline-start" />{t(save.inPlace ? 'viewer.saveShort' : 'viewer.saveAsShort')}
      </Button>
    </div>
    {save.signed && <SignedLine t={t} className="px-0.5" />}
    </>
  );
}

/** Grouped by page; a dot of the highlight's color, the quote, and the note when there is one. */
export function NotesList({ t, notes, save, onPick }: { t: Translate; notes: readonly PdfNote[]; save: SaveWay; onPick: (note: PdfNote) => void }) {
  if (notes.length === 0) return <p className="px-2 py-4 text-sm text-ink-soft">{t('viewer.noNotes')}</p>;
  const pages: { page: number; list: PdfNote[] }[] = [];
  for (const note of notes) {
    const last = pages[pages.length - 1];
    if (last?.page === note.pageIndex + 1) last.list.push(note);
    else pages.push({ page: note.pageIndex + 1, list: [note] });
  }
  return (
    <div className="grid gap-2" data-meng-notes>
      <NotesWhere t={t} save={save} />
      {pages.map(({ page, list }) => (
        <section key={page} className="grid gap-2">
          <h3 className="mt-2 px-0.5 text-xs font-medium tracking-wide text-ink-soft uppercase">{t('viewer.pageOf', { page })}</h3>
          {list.map((note) => (
            <button key={note.id} type="button" onClick={() => onPick(note)} data-meng-note={note.id}
              className="flex w-full items-start gap-2.5 rounded-xl border border-hair bg-surface px-3 py-2.5 text-left outline-none hover:border-ink-muted focus-visible:ring-2 focus-visible:ring-ring">
              <span className="mt-0.5 size-4 shrink-0 rounded-full border border-ink/35" style={{ background: SWATCHES[note.color] }} />
              <span className="min-w-0">
                <span className="line-clamp-2 text-[13px] leading-[18px] text-ink-soft">{note.anchor.exact}</span>
                {note.note.trim() !== '' && <span className="mt-1 line-clamp-3 block text-sm font-medium">{note.note}</span>}
              </span>
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}
