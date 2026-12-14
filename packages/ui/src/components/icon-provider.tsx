import type { ReactNode } from "react"
import { LucideProvider } from "lucide-react"

import { ICON } from "../icons.ts"

/** Wraps a page's root so every Lucide icon defaults to Meng's 16px and 2.5px stroke. */
function IconProvider({ children }: { children: ReactNode }) {
  return <LucideProvider size={ICON.size} strokeWidth={ICON.stroke}>{children}</LucideProvider>
}

export { IconProvider }
