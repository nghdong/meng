import { cn } from "cn"

import { AI_WAIT_NODE, ICON } from "../icons.ts"

/** The AI wait sign (`AI_WAIT_CSS` in `globals.css` animates it). Decorative: the text beside it says what is happening. */
function AiWait({ className, size = ICON.size }: { className?: string; size?: number }) {
  return (
    <span data-slot="ai-wait" data-meng-ai="" className={cn("meng-ai", className)} aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={ICON.stroke} strokeLinecap="round" strokeLinejoin="round">
        {AI_WAIT_NODE.map(({ className: part, d }) => <path key={part} className={part} d={d} />)}
      </svg>
    </span>
  )
}

export { AiWait }
