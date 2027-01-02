import type { ComponentProps } from 'react';
import { IconButton } from '@meng/ui/components/icon-button';
import { Trash2 } from 'lucide-react';
import type { NoteColor } from './notes.ts';
import { SWATCHES } from './notes.ts';

/** The buttons of the note card and the highlight bar, after Meng's button system (canvas "Hệ nút bấm của Meng", board 6). Nothing here changes
 *  size or place on hover or focus: what a button does is said by Meng's tooltip. None takes the focus from the text a click works on (`keep`). */
type Side = ComponentProps<typeof IconButton>['side'];
const keep = (event: { preventDefault(): void }): void => event.preventDefault();

/** The quiet bin: 28 px, grey at rest, soft red under the pointer, its name in the tooltip. It asks nothing: a deleted highlight comes back with Hoàn tác. */
export function DeleteButton({ label, side, onClick }: { label: string; side?: Side; onClick: () => void }) {
  return (
    <IconButton label={label} {...(side === undefined ? {} : { side })} variant="destructive-quiet" size="icon-sm" onClick={onClick} onMouseDown={keep} data-meng-note-delete="">
      <Trash2 aria-hidden="true" />
    </IconButton>
  );
}

/** One color: a 16 px dot in a 28 px button, so it is easy to hit, named by Meng's tooltip. Under the pointer the button's ground darkens; the dot keeps its size. */
export function ColorSwatch({ color, label, pressed, onPick, ...tip }: { color: NoteColor; label: string; keys?: string; side?: Exclude<Side, undefined>; pressed?: boolean; onPick: () => void }) {
  return (
    <IconButton label={label} {...tip} size="icon-sm" aria-pressed={pressed} onMouseDown={keep} onClick={onPick} data-meng-note-color={color}>
      <span className={`size-4 rounded-full border border-ink/35 ${pressed === true ? 'shadow-[0_0_0_2px_var(--surface),0_0_0_3.5px_var(--ink-soft)]' : ''}`}
        style={{ background: SWATCHES[color] }} />
    </IconButton>
  );
}
