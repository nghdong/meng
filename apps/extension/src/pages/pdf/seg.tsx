/** A segmented choice on a sunk track, the shown option white: the same look as the language switch of the options page. */
export function Seg<T extends string>({ label, value, onChange, options }: {
  label: string; value: T; onChange: (value: T) => void; options: readonly { value: T; label: string; count?: number; hook?: string }[];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex w-full gap-0.5 rounded-lg bg-sunk p-[3px]">
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={value === option.value} onClick={() => onChange(option.value)}
          {...(option.hook === undefined ? {} : { [option.hook]: '' })} data-meng-seg={option.value}
          className="group inline-flex h-[26px] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-1.5 text-[13px] font-medium whitespace-nowrap text-ink-soft transition-colors outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring aria-checked:bg-raised aria-checked:text-ink aria-checked:shadow-xs">
          {option.label}
          {option.count !== undefined && option.count > 0 && <span className="min-w-4.5 rounded-[5px] bg-sunk-hover px-1 text-[11px] leading-4.5 font-medium text-ink tabular-nums group-aria-checked:bg-sunk">{option.count}</span>}
        </button>
      ))}
    </div>
  );
}
