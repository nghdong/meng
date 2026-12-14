/** A segmented choice on a sunk track, the shown option white: the same look as the language switch of the options page. */
export function Seg<T extends string>({ label, value, onChange, options }: {
  label: string; value: T; onChange: (value: T) => void; options: readonly { value: T; label: string; count?: number; hook?: string }[];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex w-full rounded-lg bg-sunk p-0.5">
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={value === option.value} onClick={() => onChange(option.value)}
          {...(option.hook === undefined ? {} : { [option.hook]: '' })} data-meng-seg={option.value}
          className="group inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-1.5 text-sm font-bold whitespace-nowrap text-ink-soft transition-colors outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring aria-checked:bg-surface aria-checked:text-ink aria-checked:shadow-[0_1px_2px_rgba(31,11,5,0.08)]">
          {option.label}
          {option.count !== undefined && option.count > 0 && <span className="min-w-4.5 rounded-full bg-sunk-hover px-1.5 text-[11px] leading-4.5 font-bold text-ink tabular-nums group-aria-checked:bg-sunk">{option.count}</span>}
        </button>
      ))}
    </div>
  );
}
