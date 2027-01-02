import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Translate } from '@meng/ui/i18n';
import { Button } from '@meng/ui/components/button';
import { IconButton } from '@meng/ui/components/icon-button';
import { Textarea } from '@meng/ui/components/textarea';
import { Check, HardDrive, Info, MessageSquareText, Save, X } from 'lucide-react';
import { Spinner } from '@meng/ui/components/spinner';
import type { SaveWay } from './chrome.tsx';
import { SignedLine } from './chrome.tsx';
import { caretAt } from '../../content/surface.ts';
import type { Engine } from './engine.ts';
import type { NoteColor, PdfNote } from './notes.ts';
import { FILLS, NOTE_COLORS, SWATCHES, lineBoxes, piecesOf } from './notes.ts';
import { ColorDot, ColorSwatch, DeleteButton, ToolButton } from './note-buttons.tsx';
import type { Place } from './place.ts';

const BUBBLE = 'data-meng-note-bubble';
const FILL = 'data-meng-note-fill';

/** Two lines of text in a speech bubble: the note's mark on the page. */
const BUBBLE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 9h12"/><path d="M6 14h8"/></svg>';
/** The bubble's box in CSS pixels, and how it stands on the end of the highlight: 2 px before its end, 3 px down into its line. */
const BUBBLE_SIZE = { width: 21, height: 15, back: 2, down: 3 };

export interface NoteKeeper {
  /** Puts back on this page what pdf.js takes off it. */
  watch(page: Element): void;
  /** Forgets the bands and bubbles taken off so far: `paintNotes` drew new ones. */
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
        else if (node.hasAttribute(BUBBLE)) page.append(node);
      }
    }
  });
  return {
    watch: (page) => observer.observe(page, { childList: true }),
    forget: () => { observer.takeRecords(); },
    stop: () => observer.disconnect(),
  };
}

/** What the reader does with a note's bubble: points at it or focuses it (`hover`, `by` says which; null once the pointer or the focus leaves) or clicks it (`open`). */
export interface BubbleHooks { open(id: string): void; hover(id: string, bubble: HTMLElement | null, by: 'pointer' | 'focus'): void }
/** Draws the highlights of the rendered pages, in both panes of a split view: one band per line, under the text (`lineBoxes`), in percent of the page
 *  so a zoom keeps them in place until the next paint, and `keeper` keeps them there while pdf.js draws the page again. A highlight over a page break is drawn
 *  on both pages. A highlight with a note gets a small speech bubble in its color just above the end of its last line, as in Preview; bubbles that would
 *  fall on the same spot stand side by side, one per note. Returns the ranges of each drawn highlight, those of the active pane first, in page order. */
export function paintNotes(engine: Engine, notes: readonly PdfNote[], container: HTMLElement, label: string, hooks: BubbleHooks, keeper?: NoteKeeper): Map<string, Range[]> {
  const ranges = new Map<string, Range[]>();
  const old = [...container.querySelectorAll(`[${BUBBLE}], [${FILL}]`)];
  /** The highlights drawn again, by page. One whose page is between two text layers, as while pdf.js draws it at a new scale, keeps its old bands and bubble. */
  const drawn = new Map<Element, Set<string>>();
  const bubbles = new Map<Element, { x: number; y: number }[]>();
  const active = engine.active();
  for (const note of notes) {
    const pieces = piecesOf(note);
    const mine: Range[] = [];
    const others: Range[] = [];
    pieces.forEach((piece, pieceAt) => {
      for (const { range, page } of engine.locateQuote(piece.pageIndex, piece.anchor)) {
        (engine.placeOf(range.startContainer)?.pane === active ? mine : others).push(range);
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
        if (note.note.trim() === '' || last === undefined || pieceAt !== pieces.length - 1) continue;
        // Bubbles on one spot stand side by side.
        const taken = bubbles.get(page) ?? [];
        let x = last.right - box.left - BUBBLE_SIZE.back;
        const y = last.top - box.top + BUBBLE_SIZE.down - BUBBLE_SIZE.height;
        while (taken.some((one) => Math.abs(one.x - x) < BUBBLE_SIZE.width && Math.abs(one.y - y) < BUBBLE_SIZE.height)) x += BUBBLE_SIZE.width + 2;
        taken.push({ x, y });
        bubbles.set(page, taken);
        const bubble = document.createElement('button');
        bubble.type = 'button';
        bubble.setAttribute(BUBBLE, note.id);
        bubble.setAttribute('aria-label', label);
        bubble.className = 'meng-note-bubble';
        bubble.innerHTML = BUBBLE_ICON;
        bubble.style.left = `${(x / box.width) * 100}%`;
        bubble.style.top = `${(y / box.height) * 100}%`;
        bubble.style.background = SWATCHES[note.color];
        bubble.addEventListener('mousedown', (event) => event.stopPropagation());
        bubble.addEventListener('click', (event) => {
          event.stopPropagation();
          hooks.open(note.id);
        });
        bubble.addEventListener('pointerenter', () => hooks.hover(note.id, bubble, 'pointer'));
        bubble.addEventListener('pointerleave', () => hooks.hover(note.id, null, 'pointer'));
        bubble.addEventListener('focus', () => hooks.hover(note.id, bubble, 'focus'));
        bubble.addEventListener('blur', () => hooks.hover(note.id, null, 'focus'));
        page.append(bubble);
      }
    });
    if (mine.length + others.length > 0) ranges.set(note.id, [...mine, ...others]);
  }
  const kept = new Set(notes.map((note) => note.id));
  for (const element of old) {
    const id = element.getAttribute(FILL) ?? element.getAttribute(BUBBLE) ?? '';
    const page = element.parentElement;
    if (!kept.has(id) || page === null || drawn.get(page)?.has(id) === true) element.remove();
  }
  keeper?.forget();
  return ranges;
}

/** Rings the bands of one highlight (`ring`, while its card, toolbar or preview is open), or flashes them once (`flash`, after an undo brought it back). */
export function lightNote(container: HTMLElement, id: string | null, how: 'ring' | 'flash'): void {
  const name = how === 'ring' ? 'is-ring' : 'is-flash';
  for (const band of container.querySelectorAll(`.${name}`)) if (band.getAttribute(FILL) !== id || how === 'flash') band.classList.remove(name);
  if (id === null) return;
  for (const band of container.querySelectorAll(`[${FILL}="${CSS.escape(id)}"]`)) {
    if (how === 'flash') void (band as HTMLElement).offsetWidth;
    band.classList.add(name);
  }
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

export type Spot = { left: number; top: number };
/** The M button is a dot 3px under the selection's last line, right of its end, and blooms right and down to 20px there, its tooltip under it (`bubbleSpot` in content/popup.ts).
 *  `rect` is that line (`endRect`). The strip stands above that line, anchored by its left edge at the line's start (Meng's button system: a toolbar is
 *  anchored at one edge), so it stays off the line and clear of the button and its tooltip; near the top of the window it goes under the button and its tooltip instead. */
export const toolbarSpot = (rect: DOMRect): Spot => ({
  left: Math.max(8, Math.min(rect.left, window.innerWidth - SELECTION_WIDTH - 8)),
  top: rect.top > 50 ? rect.top - 47 : rect.bottom + 50,
});
/** About the width of the selection toolbar, to keep it inside the window. */
const SELECTION_WIDTH = 240;
/** After a selection: four colors and Ghi chú, right above the selection's last line. */
export function SelectionToolbar({ t, spot, onColor, onNote }: { t: Translate; spot: Spot; onColor: (color: NoteColor) => void; onNote: () => void }) {
  return (
    <div className="fixed z-30 flex items-center gap-0.5 rounded-xl border border-hair bg-surface p-1 whitespace-nowrap shadow-float" style={spot}
      role="toolbar" aria-label={t('viewer.highlight')} data-meng-note-toolbar onMouseDown={(event) => event.preventDefault()}>
      {NOTE_COLORS.map((color) => <ColorSwatch key={color} color={color} label={t('viewer.highlightAs', { color: t(`viewer.color.${color}`) })} onPick={() => onColor(color)} />)}
      <span className="mx-0.5 h-4.5 w-px bg-hair" />
      <ToolButton onClick={onNote} data-meng-note-add=""><MessageSquareText aria-hidden="true" />{t('viewer.addNote')}</ToolButton>
    </div>
  );
}

/** A selection that runs over more than two pages: neither a highlight nor a lookup takes it, so a line where the strip would stand says so. */
export function SelectionHint({ t, spot }: { t: Translate; spot: Spot }) {
  return (
    <div className="fixed z-30 flex h-9 items-center gap-2 rounded-xl border border-hair bg-surface px-3 text-xs font-medium text-ink-soft shadow-float" style={spot}
      role="status" data-meng-cross-page onMouseDown={(event) => event.preventDefault()}>
      <Info className="size-3.5 shrink-0" />{t('viewer.crossPage')}
    </div>
  );
}

/** The first lines of a note, over its bubble, while the pointer rests there. It takes no pointer, so it never stands in the way. */
export function NotePeek({ text, place }: { text: string; place: Place }) {
  return (
    <div className="pointer-events-none fixed z-30 w-60 rounded-[10px] border border-hair bg-surface px-3 py-2 shadow-float" style={place as CSSProperties} role="tooltip" data-meng-note-peek="">
      <p className="line-clamp-3 text-[13px] leading-[19px] whitespace-pre-wrap text-ink">{text}</p>
    </div>
  );
}

/** The note of a highlight, opened from its bubble or the toolbar. It reads first: the note, then the bin at the bottom left, one color dot and where
 *  it is kept. A click on the text writes in place, in a field as tall as the text, saved as it is typed; Xong stands alone at the bottom right, and
 *  nothing else moves. Xong or Cmd/Ctrl+Enter goes back to reading, Esc closes. The card never covers the highlight (`besideNote`).
 *  `onEditing` says when writing starts and ends, so one round of writing is one step of the history. */
export function NoteCard({ t, note, place, where, editing: startEditing, onChange, onEditing, onDelete, onClose }: {
  t: Translate; note: PdfNote; place: Place; where: string; editing: boolean;
  onChange: (patch: Partial<Pick<PdfNote, 'color' | 'note'>>) => void; onEditing: (editing: boolean) => void; onDelete: () => void; onClose: () => void;
}) {
  const [editing, setEditing] = useState(startEditing || note.note.trim() === '');
  const [text, setText] = useState(note.note);
  const [saved, setSaved] = useState(false);
  const [colors, setColors] = useState(false);
  /** Writing a note that has no text yet gets room for two lines. Writing one that has text is done in a field as tall as the text read, so the card keeps
   *  its height: worked out each time writing starts, since a note written and read in the same card has text the second time. */
  const [fresh, setFresh] = useState(note.note.trim() === '');
  const latest = useRef({ text, saved: note.note, onChange, onEditing, editing });
  latest.current.onChange = onChange;
  latest.current.onEditing = onEditing;
  latest.current.editing = editing;
  const area = useRef<HTMLTextAreaElement>(null);
  const flush = () => {
    if (latest.current.text === latest.current.saved) return;
    latest.current.saved = latest.current.text;
    latest.current.onChange({ note: latest.current.text });
  };
  useEffect(() => {
    if (!editing) return;
    latest.current.onEditing(true);
    const field = area.current;
    if (field !== null) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    }
  }, [editing]);
  useEffect(() => {
    latest.current.text = text;
    if (text === latest.current.saved) return;
    const timer = setTimeout(() => {
      flush();
      setSaved(true);
    }, 400);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => () => {
    flush();
    if (latest.current.editing) latest.current.onEditing(false);
  }, []);
  const read = () => {
    flush();
    setEditing(false);
    onEditing(false);
    if (latest.current.text.trim() === '') onClose();
  };
  const startWriting = () => {
    setFresh(note.note.trim() === '');
    setText(note.note);
    latest.current.saved = note.note;
    setSaved(false);
    setEditing(true);
  };
  return (
    <div className="fixed z-30 w-75 rounded-xl border border-hair bg-surface shadow-float" style={place as CSSProperties} data-meng-note-editor={note.id} data-meng-note-mode={editing ? 'edit' : 'read'}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          // An Esc inside a composition is the input method's: it ends the word, and the card stays.
          if (!event.nativeEvent.isComposing) onClose();
        }
      }}>
      <IconButton label={t('viewer.closeNote')} size="icon-sm" className="absolute top-1.5 right-1.5" onClick={onClose} data-meng-note-close=""><X /></IconButton>
      {editing ? (
        <Textarea ref={area} value={text} placeholder={t('viewer.notePlaceholder')} onChange={(event) => { setText(event.target.value); setSaved(false); }}
          className={`mt-1 ml-1 block max-h-60 w-[calc(100%-44px)] resize-none border-hair px-[11px] py-[7px] text-sm leading-[21px] [overflow-wrap:anywhere] md:text-sm ${fresh ? 'min-h-[58px]' : 'min-h-0'}`} data-meng-note-text=""
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              read();
            }
          }} />
      ) : (
        <div role="button" tabIndex={0} aria-label={t('viewer.editNote')} onClick={startWriting} data-meng-note-body=""
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); startWriting(); } }}
          className="mx-1 mt-1 max-h-60 cursor-text overflow-auto rounded-lg py-2 pr-12 pl-3 text-sm leading-[21px] whitespace-pre-wrap text-ink outline-none [overflow-wrap:anywhere] hover:bg-well focus-visible:ring-2 focus-visible:ring-ring">
          {note.note}
        </div>
      )}
      <div className="flex h-9.5 items-center gap-1 px-1.5 pt-1 pb-1.5">
        <DeleteButton label={t('viewer.deleteNote')} onClick={onDelete} />
        <span className="mx-1 h-4.5 w-px shrink-0 bg-hair" aria-hidden="true" />
        <ColorSwatch color={note.color} label={t('viewer.pickColor')} pressed={colors} onPick={() => setColors(!colors)} />
        {colors ? (
          <span className="flex min-w-0 flex-1 items-center" role="group" aria-label={t('viewer.pickColor')} data-meng-note-colors="">
            {NOTE_COLORS.map((one) => (
              <ColorSwatch key={one} color={one} label={t('viewer.highlightAs', { color: t(`viewer.color.${one}`) })} pressed={one === note.color}
                onPick={() => {
                  setColors(false);
                  if (one !== note.color) onChange({ color: one });
                }} />
            ))}
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate text-xs leading-4 text-ink-muted" data-meng-note-meta="">{editing ? (saved ? t('viewer.noteSaved') : '') : where}</span>
        )}
        {editing && <Button variant="secondary" size="sm" onClick={read} data-meng-note-done="">{t('viewer.noteDone')}</Button>}
      </div>
    </div>
  );
}

/** A highlight clicked on the page: its color as one dot, Ghi chú, Tra and the bin, under its last line. */
export function HighlightTools({ t, note, place, onColor, onNote, onLookUp, onDelete }: {
  t: Translate; note: PdfNote; place: Place; onColor: (color: NoteColor) => void; onNote: () => void; onLookUp: () => void; onDelete: () => void;
}) {
  return (
    <div className="fixed z-30 flex items-center gap-0.5 rounded-xl border border-hair bg-surface p-1 whitespace-nowrap shadow-float" style={place as CSSProperties}
      role="toolbar" aria-label={t('viewer.highlight')} data-meng-note-toolbar="" onMouseDown={(event) => event.preventDefault()}>
      <ColorDot t={t} color={note.color} side={'top' in place ? 'below' : 'above'} onPick={onColor} />
      <span className="mx-0.5 h-4.5 w-px bg-hair" />
      <ToolButton onClick={onNote} data-meng-note-add=""><MessageSquareText aria-hidden="true" />{t('viewer.addNote')}</ToolButton>
      <ToolButton onClick={onLookUp} data-meng-note-lookup=""><span className="meng-mdot" aria-hidden="true">M</span>{t('viewer.lookUp')}</ToolButton>
      <span className="mx-0.5 h-4.5 w-px bg-hair" />
      <DeleteButton label={t('viewer.deleteNote')} onClick={onDelete} />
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
