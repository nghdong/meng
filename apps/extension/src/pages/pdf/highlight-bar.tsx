import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, WheelEvent } from 'react';
import { IconButton } from '@meng/ui/components/icon-button';
import type { Translate } from '@meng/ui/i18n';
import { altShortcut } from '@meng/ui/i18n';
import { MessageSquareText } from 'lucide-react';
import { hoverPress } from '../../content/popup.ts';
import type { BarPlace } from './dot-bar.ts';
import { hoverGate } from './dot-bar.ts';
import { ColorSwatch, DeleteButton } from './note-buttons.tsx';
import type { NoteColor } from './notes.ts';
import { NOTE_COLORS } from './notes.ts';

interface Point { x: number; y: number }
/** "Rê chuột vào chấm đỏ là tra luôn" in the bar. `rest`: how long the pointer stands still on the M. `dot`: where the box of the dot starts. `pointer`: where it was when it opened the bar; null when something else did, as Tab.
 *  `released`: where the mouse let the selection go, while the pointer is still beside it. */
export interface BarHover { rest: number; dot: Point; pointer: Point | null; released: Point | null }

/** The M of the bar takes a click anywhere from the bar's edge to the button's other side, so one that lands where the dot was is a click on the M. */
const REACH = 'before:absolute before:-inset-y-1.25 before:content-[""]';

/** The bar of a selection, opened out of its dot, and of a highlight. A selection gets the M, Ghi chú and the color used last. Once the text is
 *  highlighted the other colors and the bin come after them, so no button moves. `onLookUp` null: Meng looks nothing up there (a number, an address), and
 *  the bar has no M. It takes no focus and leaves the selection alone; `focus`: opened with Tab, it starts on its first button. */
export function HighlightBar({ t, place, color, made, hover = null, focus = false, onLookUp, onNote, onColor, onDelete, onLeave, onWheel }: {
  t: Translate; place: BarPlace; color: NoteColor; made: boolean; hover?: BarHover | null; focus?: boolean;
  onLookUp: ((rested: Point | null) => void) | null; onNote: () => void; onColor: (color: NoteColor) => void; onDelete: () => void; onLeave: () => void; onWheel: (event: WheelEvent<HTMLDivElement>) => void;
}) {
  /** The color the bar opened with stays where it is, whatever color is picked after it. */
  const [lead] = useState(color);
  const bar = useRef<HTMLDivElement>(null);
  const m = useRef<HTMLButtonElement>(null);
  const run = useRef(onLookUp);
  run.current = onLookUp;
  const start = useRef(hover);
  const rest = onLookUp === null ? null : hover?.rest ?? null;
  useEffect(() => {
    if (focus) bar.current?.querySelector('button')?.focus();
  }, []);
  useEffect(() => {
    const button = m.current;
    if (rest === null || button === null || start.current === null) return;
    const { dot, pointer, released } = start.current;
    const counts = hoverGate({ left: dot.x, top: dot.y }, rest);
    let filling: Animation | undefined;
    let at: Point | null = pointer;
    const press = hoverPress(() => run.current?.(at), {
      released, inside: false, rest,
      counting: (on) => {
        filling?.cancel();
        if (on) filling = button.querySelector('rect')!.animate({ strokeDasharray: ['0 1', '1 1'] }, { duration: rest, fill: 'forwards' });
      },
    });
    /** The M, and the place above it where the dot was: the pointer that came to the dot and stood still there has come to the M. */
    const onFace = ({ x, y }: Point): boolean => {
      const face = button.querySelector('span')!.getBoundingClientRect();
      return x >= face.left && x <= face.right && y >= bar.current!.getBoundingClientRect().top && y <= face.bottom;
    };
    const moved = (event: Pick<MouseEvent, 'clientX' | 'clientY' | 'movementX' | 'movementY' | 'buttons' | 'timeStamp'>): void => {
      at = { x: event.clientX, y: event.clientY };
      press.travelled(at);
      if (counts(at, event.timeStamp, onFace(at))) press.moved(event);
      else press.left();
    };
    // The move that opened the bar was made on the dot, so it is the first on the M.
    if (pointer !== null) moved({ clientX: pointer.x, clientY: pointer.y, movementX: 1, movementY: 0, buttons: 0, timeStamp: performance.now() });
    const over = new AbortController();
    const { signal } = over;
    window.addEventListener('mousemove', (event) => { if (event.isTrusted) moved(event); }, { capture: true, passive: true, signal });
    window.addEventListener('keydown', press.busy, { capture: true, signal });
    window.addEventListener('pointerdown', press.busy, { capture: true, signal });
    document.documentElement.addEventListener('mouseleave', press.left, { signal });
    return () => {
      over.abort();
      press.left();
    };
  }, [rest]);
  const named = (one: NoteColor): string => t('viewer.highlightAs', { color: t(`viewer.color.${one}`) });
  const turned = 'right' in place;
  return (
    <div ref={bar} className={`fixed z-30 flex items-center gap-0.5 rounded-xl border border-hair bg-surface p-1 whitespace-nowrap shadow-float transition-opacity duration-150 ease-out starting:opacity-0 ${turned ? 'flex-row-reverse' : ''}`}
      style={place as CSSProperties} role="toolbar" aria-label={t('viewer.highlight')} data-meng-note-toolbar={made ? 'highlight' : 'selection'}
      onMouseDown={(event) => event.preventDefault()} onWheel={onWheel}
      onBlur={(event) => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) onLeave(); }}>
      {onLookUp !== null && (
        <IconButton ref={m} label={t('viewer.lookUp')} {...(made ? {} : { keys: altShortcut('M') })} side="bottom" size="icon-sm" className={`${REACH} ${turned ? 'before:-right-1.25 before:left-0' : 'before:right-0 before:-left-1.25'}`}
          onClick={() => onLookUp(null)} data-meng-note-lookup="">
          <span className="grid size-5 place-items-center rounded-md bg-red-deep text-[11px] leading-none font-extrabold text-white" aria-hidden="true">M</span>
          {rest !== null && (
            <svg className="pointer-events-none absolute -inset-px size-7!" viewBox="0 0 28 28" aria-hidden="true">
              <rect x="1.5" y="1.5" width="25" height="25" rx="8.5" pathLength="1" fill="none" className="stroke-red-deep" strokeWidth="2.5" strokeDasharray="0 1" />
            </svg>
          )}
        </IconButton>
      )}
      <IconButton label={t('viewer.addNote')} keys={altShortcut('N')} side="bottom" size="icon-sm" onClick={onNote} data-meng-note-add=""><MessageSquareText aria-hidden="true" /></IconButton>
      <ColorSwatch color={lead} label={named(lead)} {...(made ? {} : { keys: altShortcut('H') })} side="bottom" pressed={made && color === lead} onPick={() => onColor(lead)} />
      {made && (
        <>
          {NOTE_COLORS.filter((one) => one !== lead).map((one) => <ColorSwatch key={one} color={one} label={named(one)} side="bottom" pressed={color === one} onPick={() => onColor(one)} />)}
          <span className="mx-0.5 h-4.5 w-px shrink-0 bg-hair" aria-hidden="true" />
          <DeleteButton label={t('viewer.deleteNote')} side="bottom" onClick={onDelete} />
        </>
      )}
    </div>
  );
}

/** The dot of a selection Meng looks nothing up in (a number, an address, text past the cap): the same dot, at the same place, whose bar has no M. */
export function RestDot({ spot, size, fade }: { spot: { left: number; top: number }; size: number; fade: number }) {
  return (
    <span className="fixed z-30 size-7" style={spot} aria-hidden="true" data-meng-rest-dot="">
      <span className="meng-rest-dot" style={{ width: size, height: size, animationDuration: `${fade}ms` }} />
    </span>
  );
}
