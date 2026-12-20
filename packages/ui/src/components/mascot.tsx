import { cn } from "cn"

/** One file per pose. Its outline thickens by itself below 160px and 56px, through media queries inside the SVG. */
const POSES = {
  normal: new URL("../assets/mascot/chim-lac-normal.svg", import.meta.url).href,
  happy: new URL("../assets/mascot/chim-lac-happy.svg", import.meta.url).href,
  think: new URL("../assets/mascot/chim-lac-think.svg", import.meta.url).href,
  cheer: new URL("../assets/mascot/chim-lac-cheer.svg", import.meta.url).href,
  sleep: new URL("../assets/mascot/chim-lac-sleep.svg", import.meta.url).href,
} as const

export type MascotPose = keyof typeof POSES

/** The chim Lạc, only where something needs saying: empty, a long wait, offline, a milestone. One per screen, never on someone else's page,
 *  save the bird that stands on an image while Meng reads it (`createBird` in the extension).
 *  A pose with a face needs 56px; below that use `Logo` with `mark`. */
function Mascot({ pose = "normal", size = 96, className }: { pose?: MascotPose; size?: number; className?: string }) {
  return <img data-slot="mascot" data-pose={pose} src={POSES[pose]} width={size} height={size} alt="" className={cn("shrink-0 select-none", className)} draggable={false} />
}

const LOGO = new URL("../assets/logos/meng-logo.svg", import.meta.url).href
const LOGO_NIGHT = new URL("../assets/logos/meng-logo-night.svg", import.meta.url).href
const MARK = new URL("../assets/logos/meng-mark.svg", import.meta.url).href
/** Width over height of the drawings' viewBox, so the image holds its width before the file arrives and the row beside it does not jump. */
const LOGO_RATIO = 405 / 120

/** The bird and "Meng" (`mark` false, at least 24px high), or the bird alone where space is short (at least 16px). The wordmark is ink, so the logo has a second
 *  drawing with a cream wordmark: the stylesheet shows it in place of the first on a page that follows a dark Chrome, and nowhere else. */
function Logo({ mark = false, height = 24, className, label }: { mark?: boolean; height?: number; className?: string; label?: string }) {
  const width = Math.round(mark ? height : height * LOGO_RATIO)
  const draw = (src: string, when?: "meng-by-day" | "meng-by-night") => (
    <img data-slot="logo" src={src} width={width} height={height} style={{ width, height }} alt={label ?? ""} loading={when === "meng-by-night" ? "lazy" : undefined}
      className={cn("shrink-0 select-none", when, className)} draggable={false} />
  )
  return mark ? draw(MARK) : <>{draw(LOGO, "meng-by-day")}{draw(LOGO_NIGHT, "meng-by-night")}</>
}

export { Logo, Mascot }
