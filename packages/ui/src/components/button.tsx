import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

/** Meng's button system (canvas "Hệ nút bấm của Meng", 20/12/2026). Hover and press change colours only, never a size or a place. A pointer over
 *  anything clickable, a no-entry sign over what is off. Red has two meanings: a solid red fill moves on (`default`, one per screen), a soft red one
 *  loses something (`destructive`, `destructive-quiet`). A delete is never solid red. */
const buttonVariants = cva(
  "group/button relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,scale] duration-150 ease-out outline-none active:scale-[0.97] select-none pointer-coarse:min-h-11 disabled:cursor-not-allowed disabled:bg-sunk disabled:text-ink-muted disabled:active:scale-100 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-busy:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary-active active:bg-primary-active",
        outline:
          "border-line bg-card text-foreground shadow-xs hover:bg-well active:bg-sunk aria-expanded:bg-well",
        secondary:
          "border-line bg-card text-foreground shadow-xs hover:bg-well active:bg-sunk aria-expanded:bg-well",
        ghost:
          "hover:bg-muted hover:text-foreground active:bg-sunk-hover aria-expanded:bg-muted aria-expanded:text-foreground",
        /** The last step of something that loses data, in a question or a danger zone: soft red, one step deeper under the pointer. Its words are
         *  `red-press`, not `red-ink`, which reads at only 4.47:1 on `red-soft`. */
        destructive:
          "border-red-line bg-red-soft text-red-press hover:bg-red-soft-hover active:bg-red-soft-hover aria-expanded:bg-red-soft-hover",
        /** A delete or a removal repeated on every row or card (the bin, Thu hồi, Gỡ): grey at rest, soft red under the pointer and while its question is open. */
        "destructive-quiet":
          "text-ink-muted hover:bg-red-soft hover:text-red-press active:bg-red-soft-hover active:text-red-press aria-expanded:bg-red-soft aria-expanded:text-red-press",
        link: "text-red-ink underline-offset-4 hover:underline active:scale-100",
      },
      size: {
        default:
          "h-8 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-[13px] in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-2 px-4 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        icon: "size-8 pointer-coarse:min-w-11",
        "icon-xs":
          "size-6 rounded-[min(var(--radius-md),10px)] pointer-coarse:min-w-11 in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-7 rounded-[min(var(--radius-md),12px)] pointer-coarse:min-w-11 in-data-[slot=button-group]:rounded-lg",
        "icon-lg": "size-9 pointer-coarse:min-w-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

/** `busy`: the work the button started is running. A 14px spinner takes the label's place, the button keeps its width and its label (transparent,
 *  so screen readers still read it, under `aria-busy`), and a second click does nothing. */
function Button({
  className,
  variant = "default",
  size = "default",
  busy = false,
  children,
  onClick,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants> & { busy?: boolean }) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      aria-busy={busy || undefined}
      onClick={busy ? (event) => event.preventDefault() : onClick}
      {...props}
    >
      {busy ? (
        <>
          <span className="inline-flex items-center justify-center gap-[inherit] opacity-0">{children}</span>
          <span aria-hidden="true" data-slot="button-busy" className="absolute top-1/2 left-1/2 size-3.5 -translate-1/2 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none" />
        </>
      ) : (
        children
      )}
    </ButtonPrimitive>
  )
}

export { Button, buttonVariants }
