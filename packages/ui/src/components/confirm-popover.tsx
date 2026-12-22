import { useRef, useState } from "react"
import type { ReactElement, ReactNode } from "react"
import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { Trash2 } from "lucide-react"
import { cn } from "cn"
import { Button } from "./button"

/** Tier 2 of Meng's deletes: gone for good, but small (one lookup, an AI key). The question opens in place, in a small popover beside its trigger and
 *  never under the pointer; the trigger stays where it is and a second click on it closes the question, as do Esc and a click outside. It says what is
 *  lost (`children`), and its confirm button repeats the verb and the object (`confirm`) on soft red, never solid red. Keyboard focus starts on Huỷ,
 *  so an Enter from habit loses nothing. Nothing closes it by a timer.
 *
 *  Tier 1 (undo within seconds) asks nothing and offers Hoàn tác; tier 3 (a lot is lost) is an `AlertDialog` with the same soft red confirm. */
function ConfirmPopover({
  trigger,
  children,
  confirm,
  cancel,
  onConfirm,
  onOpenChange,
  ready = true,
  side = "bottom",
  align = "end",
  className,
  ...rest
}: {
  /** The button that asks: usually an `IconButton` with `variant="destructive-quiet"`. It gets `aria-expanded` while the question is open. */
  trigger: ReactElement
  /** The question, in a sentence that says what is lost. */
  children: ReactNode
  confirm: string
  cancel: string
  /** A promise keeps the question open, its confirm `busy` and Huỷ off, until the work is done. Meanwhile the question is modal: the rest of the
   *  page takes no click, so nothing can fold the row that holds it or start a second question. */
  onConfirm: () => void | Promise<unknown>
  /** Told when the question opens and closes: an asker may count what would go when it opens. */
  onOpenChange?: (open: boolean) => void
  /** False while the question cannot be answered yet (still counting): the confirm is off. */
  ready?: boolean
  side?: PopoverPrimitive.Positioner.Props["side"]
  align?: PopoverPrimitive.Positioner.Props["align"]
  className?: string
  [hook: `data-${string}`]: string | undefined
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const keep = useRef<HTMLButtonElement>(null)
  const turn = (next: boolean) => {
    if (busy) return
    setOpen(next)
    onOpenChange?.(next)
  }
  const yes = () => {
    const work = onConfirm()
    if (!(work instanceof Promise)) return turn(false)
    setBusy(true)
    void work.finally(() => {
      setBusy(false)
      setOpen(false)
      onOpenChange?.(false)
    })
  }
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={turn} modal={busy}>
      <PopoverPrimitive.Trigger render={trigger} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner side={side} align={align} sideOffset={6} collisionPadding={8} className="isolate z-50">
          <PopoverPrimitive.Popup
            initialFocus={keep}
            data-slot="confirm-popover"
            className={cn(
              "flex w-64 origin-(--transform-origin) flex-col gap-3 rounded-xl bg-popover p-3 text-[13px] leading-[19px] text-popover-foreground shadow-float ring-1 ring-border outline-hidden transition-[opacity,scale] duration-150 ease-out data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none",
              className
            )}
            {...rest}
          >
            <PopoverPrimitive.Description render={<div className="grid gap-2" />}>{children}</PopoverPrimitive.Description>
            <div className="flex justify-end gap-2">
              <PopoverPrimitive.Close render={<Button ref={keep} variant="ghost" size="sm" disabled={busy} focusableWhenDisabled data-slot="confirm-cancel" />}>{cancel}</PopoverPrimitive.Close>
              <Button variant="destructive" size="sm" disabled={!ready} busy={busy} data-slot="confirm-yes" onClick={yes}>
                <Trash2 data-icon="inline-start" />
                {confirm}
              </Button>
            </div>
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

export { ConfirmPopover }
