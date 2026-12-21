import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Translate } from '@meng/ui/i18n';
import { Button } from '@meng/ui/components/button';
import { IconButton } from '@meng/ui/components/icon-button';
import { Trash2 } from 'lucide-react';
import type { NoteColor } from './notes.ts';
import { NOTE_COLORS, SWATCHES } from './notes.ts';

/** The buttons of the note card and the highlight toolbar, after Meng's button system (canvas "Hệ nút bấm của Meng", board 6). Nothing here changes
 *  size or place on hover or focus: what a button does is said by Meng's tooltip, and the color row opens on a layer of its own. None takes the
 *  focus from the text a click works on (`keep`). */
const keep = (event: { preventDefault(): void }): void => event.preventDefault();

/** The quiet bin: 28 px, grey at rest, soft red under the pointer, its name in the tooltip. It asks nothing: a deleted highlight comes back with Hoàn tác. */
export function DeleteButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <IconButton label={label} variant="destructive-quiet" size="icon-sm" onClick={onClick} onMouseDown={keep} data-meng-note-delete="">
      <Trash2 aria-hidden="true" />
    </IconButton>
  );
}

/** A text button of the toolbar: an icon and a word. */
export function ToolButton({ onClick, children, ...rest }: { onClick: () => void; children: ReactNode; [hook: `data-${string}`]: string }) {
  return <Button variant="ghost" size="sm" onClick={onClick} onMouseDown={keep} {...rest}>{children}</Button>;
}

/** One color: a 16 px dot in a 28 px button, so it is easy to hit, named by Meng's tooltip. Under the pointer the button's ground darkens; the dot keeps its size. */
export function ColorSwatch({ color, label, pressed, onPick }: { color: NoteColor; label: string; pressed?: boolean; onPick: () => void }) {
  return (
    <IconButton label={label} size="icon-sm" aria-pressed={pressed} onMouseDown={keep} onClick={onPick} data-meng-note-color={color}>
      <span className={`size-4 rounded-full border border-ink/35 ${pressed === true ? 'shadow-[0_0_0_2px_var(--surface),0_0_0_3.5px_var(--ink-soft)]' : ''}`}
        style={{ background: SWATCHES[color] }} />
    </IconButton>
  );
}

/** The highlight's color as one dot. A click opens the four colors on a layer of their own, `side` of the dot, and a pick closes them again. */
export function ColorDot({ t, color, side, onPick }: { t: Translate; color: NoteColor; side: 'above' | 'below'; onPick: (color: NoteColor) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="meng-swatches-anchor">
      <ColorSwatch color={color} label={t('viewer.pickColor')} pressed={open} onPick={() => setOpen(!open)} />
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
