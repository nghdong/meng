import { emphasisOf } from "../lib/emphasis.ts"

/** The text of an AI answer, bold where the model wrapped a stretch in `**`. */
function Emphasis({ text }: { text: string }) {
  return emphasisOf(text).map((run, index) => (run.bold ? <b key={index} className="font-semibold">{run.text}</b> : run.text))
}

export { Emphasis }
