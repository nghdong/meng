import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Translate } from '@meng/ui/i18n';
import { Trash2 } from 'lucide-react';
import type { NoteColor } from './notes.ts';
import { NOTE_COLORS, SWATCHES } from './notes.ts';

/** The buttons of the note card and the highlight toolbar, kept apart so a change of Meng's button system restyles them here and in `viewer.css`
 *  (`.meng-trash`, `.meng-tb`, `.meng-dot`). No hover or focus changes the size of a box the others stand on: the delete button grows over its
 *  neighbours from a slot of its own fixed size, and the color row opens on a layer of its own. */

/** A gray bin at rest. Pointed at or focused, it widens to the left over what stands beside it, to "Xoá highlight" on soft red. It asks nothing:
 *  every delete can be undone. */
export function DeleteButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <span className="meng-trash-slot">
      <button type="button" className="meng-trash" aria-label={label} title={label} onClick={onClick} onMouseDown={(event) => event.preventDefault()} data-meng-note-delete="">
        <Trash2 aria-hidden="true" /><b>{label}</b>
      </button>
    </span>
  );
}

/** A text button of the toolbar: an icon and a word. */
export function ToolButton({ onClick, children, ...rest }: { onClick: () => void; children: ReactNode; [hook: `data-${string}`]: string }) {
  return <button type="button" className="meng-tb" onClick={onClick} onMouseDown={(event) => event.preventDefault()} {...rest}>{children}</button>;
}

/** One color: a 16 px dot in a 28 px button, so it is easy to hit. */
export function ColorSwatch({ color, label, pressed, onPick }: { color: NoteColor; label: string; pressed?: boolean; onPick: () => void }) {
  return (
    <button type="button" className={`meng-dot ${pressed === true ? 'is-on' : ''}`} aria-label={label} title={label} aria-pressed={pressed}
      onMouseDown={(event) => event.preventDefault()} onClick={onPick} data-meng-note-color={color}>
      <span style={{ background: SWATCHES[color] }} />
    </button>
  );
}

/** The highlight's color as one dot. A click opens the four colors on a layer of their own, `side` of the dot, and a pick closes them again. */
export function ColorDot({ t, color, side, onPick }: { t: Translate; color: NoteColor; side: 'above' | 'below'; onPick: (color: NoteColor) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="meng-swatches-anchor">
      <ColorSwatch color={color} label={t('viewer.pickColor')} onPick={() => setOpen(!open)} />
      {open && (
        <span className={`meng-swatches ${side === 'above' ? 'is-above' : 'is-below'}`} role="group" aria-label={t('viewer.pickColor')} data-meng-note-colors="">
          {NOTE_COLORS.map((one) => (
            <ColorSwatch key={one} color={one} label={t('viewer.highlightAs', { color: t(`viewer.color.${one}`) })} pressed={one === color}
              onPick={() => {
                setOpen(false);
                if (one !== color) onPick(one);
              }} />
          ))}
        </span>
      )}
    </span>
  );
}
