import { createElement } from "react"

import { cn } from "cn"

import { AI_WAIT_NODE, ICON } from "../icons.ts"

const star = AI_WAIT_NODE.map(([tag, { class: className, ...attrs }], at) => createElement(tag, { key: at, className, ...attrs }))
const SVG = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: ICON.stroke, strokeLinecap: "round", strokeLinejoin: "round" } as const

/** The AI wait sign (`AI_WAIT_CSS` in `globals.css` animates it). Decorative: the text beside it says what is happening. */
function AiWait({ className, size = ICON.size }: { className?: string; size?: number }) {
  return (
    <span data-slot="ai-wait" data-meng-ai="" className={cn("meng-ai", className)} aria-hidden="true">
      <svg {...SVG} width={size} height={size}>{star}</svg>
    </span>
  )
}

/** The mark of what the AI wrote: the same star, solid and still. */
function AiMark({ label, size = 14 }: { label: string; size?: number }) {
  return <svg {...SVG} data-slot="ai-mark" className="meng-ai-solid" width={size} height={size} role="img" aria-label={label}>{star}</svg>
}

export { AiMark, AiWait }
