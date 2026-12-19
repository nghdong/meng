import { useEffect, useRef, useState } from 'react';
import type { Translate } from '@meng/ui/i18n';
import { Button } from '@meng/ui/components/button';
import { Textarea } from '@meng/ui/components/textarea';
import { Check, HardDrive, MessageSquareText, Save, Trash2, X } from 'lucide-react';
import { Spinner } from '@meng/ui/components/spinner';
import type { SaveWay } from './chrome.tsx';
import { SignedLine } from './chrome.tsx';
import { caretAt } from '../../content/surface.ts';
import type { Engine } from './engine.ts';
import type { NoteColor, PdfNote } from './notes.ts';
import { FILLS, NOTE_COLORS } from './notes.ts';

/** The swatches, the note marks and the sidebar dots: the same colors, the yellow full. */
export const SWATCHES: Record<NoteColor, string> = { ...FILLS, yellow: '#ffd23f' };
const highlightName = (color: NoteColor): string => `meng-note-${color}`;
const BADGE = 'data-meng-note-badge';

let adopted = false;
const adopt = (): void => {
  if (adopted) return;
  adopted = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(NOTE_COLORS.map((color) => `::highlight(${highlightName(color)}) { background-color: ${FILLS[color]}; }`).join('\n'));
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
};

const NOTE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/><path d="M7 11h10"/><path d="M7 15h6"/><path d="M7 7h8"/></svg>';

/** Draws the highlights of the rendered pages, in both panes of a split view. A highlight with a note gets a small mark in the page's right margin,
 *  level with its last line, so nothing sits on the text. Returns the ranges of each drawn highlight, the active pane's first. */
export function paintNotes(engine: Engine, notes: readonly PdfNote[], container: HTMLElement, label: string, onBadge: (id: string) => void): Map<string, Range[]> {
  adopt();
  const fills = new Map(NOTE_COLORS.map((color) => [color, new Highlight()]));
  const ranges = new Map<string, Range[]>();
  for (const badge of container.querySelectorAll(`[${BADGE}]`)) badge.remove();
  for (const note of notes) {
    const places = engine.locateQuote(note.pageIndex, note.anchor);
    if (places.length === 0) continue;
    ranges.set(note.id, places.map(({ range }) => range));
    for (const { range, page } of places) {
      fills.get(note.color)!.add(range);
      const rects = range.getClientRects();
      const last = rects[rects.length - 1];
      if (note.note.trim() === '' || last === undefined) continue;
      const box = page.getBoundingClientRect();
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
  for (const color of NOTE_COLORS) CSS.highlights.set(highlightName(color), fills.get(color)!);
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

function Swatch({ color, label, pressed, onPick }: { color: NoteColor; label: string; pressed?: boolean; onPick: (color: NoteColor) => void }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={pressed} data-meng-note-color={color}
      onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(color)}
      className={`size-5 shrink-0 rounded-full border border-ink/35 outline-none focus-visible:ring-2 focus-visible:ring-ring ${pressed ? 'shadow-[0_0_0_2px_var(--surface),0_0_0_3.5px_var(--ink-soft)]' : ''}`}
      style={{ background: SWATCHES[color] }} />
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
    <div className="fixed z-30 flex h-8 -translate-x-full items-center gap-1.5 rounded-full border border-hair bg-surface pr-1 pl-1.5 text-xs font-medium text-ink shadow-float" style={spot}
      role="toolbar" aria-label={t('viewer.highlight')} data-meng-note-toolbar onMouseDown={(event) => event.preventDefault()}>
      {NOTE_COLORS.map((color) => <Swatch key={color} color={color} label={t('viewer.highlightAs', { color: t(`viewer.color.${color}`) })} pressed={current === undefined ? undefined : current === color} onPick={onColor} />)}
      <span className="h-4 w-px bg-hair" />
      <button type="button" onClick={onNote} data-meng-note-add
        className="inline-flex h-6 items-center gap-1 rounded-full px-1.5 outline-none hover:bg-sunk focus-visible:ring-2 focus-visible:ring-ring">
        <MessageSquareText className="size-3.5" />{t('viewer.addNote')}
      </button>
      {onDelete !== undefined && (
        <button type="button" onClick={onDelete} aria-label={t('viewer.deleteNote')} title={t('viewer.deleteNote')} data-meng-note-delete
          className="grid size-6 place-items-center rounded-full outline-none hover:bg-sunk focus-visible:ring-2 focus-visible:ring-ring"><Trash2 className="size-3.5" /></button>
      )}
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
      <div className="flex items-center gap-1.5 pl-1">
        {NOTE_COLORS.map((color) => <Swatch key={color} color={color} label={t('viewer.highlightAs', { color: t(`viewer.color.${color}`) })} pressed={note.color === color} onPick={(picked) => onChange({ color: picked })} />)}
        <span className="flex-1" />
        <Button variant="ghost" size="icon-sm" aria-label={t('viewer.deleteNote')} title={t('viewer.deleteNote')} onClick={onDelete} data-meng-note-delete><Trash2 /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={t('viewer.closeNote')} title={t('viewer.closeNote')} onClick={onClose}><X /></Button>
      </div>
      <Textarea ref={area} value={text} placeholder={t('viewer.notePlaceholder')} onChange={(event) => setText(event.target.value)} className="min-h-19 border-hair text-sm"
        onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }} />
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
      <Button size="sm" variant="secondary" className="shrink-0 bg-surface hover:bg-paper" onClick={save.onSave} data-meng-notes-save>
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
