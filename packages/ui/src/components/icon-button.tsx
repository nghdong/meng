import type { ComponentProps } from "react"
import { Button } from "./button"
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip"

/** A button that is only an icon, and so always carries Meng's tooltip: `label` is both its tooltip and its accessible name, never a native `title`.
 *  Only a familiar icon stands alone (close, delete, look up again, undo, add, menu, arrows, search); Meng's own actions get a word.
 *  `keys` adds a shortcut after the label in the tooltip only. The tooltip stays shut while a popup the button opened is open. */
function IconButton({
  label,
  keys,
  side = "top",
  variant = "ghost",
  size = "icon",
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "aria-label" | "title"> & {
  label: string
  keys?: string
  side?: ComponentProps<typeof TooltipContent>["side"]
}) {
  const expanded = props["aria-expanded"] === true || props["aria-expanded"] === "true"
  return (
    <Tooltip disabled={expanded}>
      <TooltipTrigger
        render={<Button variant={variant} size={size} aria-label={label} data-slot="icon-button" {...props} />}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side={side}>
        {label}
        {keys === undefined ? null : <span className="ml-1.5 opacity-70">{keys}</span>}
      </TooltipContent>
    </Tooltip>
  )
}

export { IconButton }
