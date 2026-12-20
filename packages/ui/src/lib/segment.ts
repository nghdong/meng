/** The classes of a segmented choice drawn by hand as a radiogroup (or a group of pressed buttons), matching `ToggleGroup variant="segment"`. */
export const SEGMENT = {
  group: 'flex gap-0.5 rounded-lg bg-sunk p-[3px]',
  item: 'h-[26px] cursor-pointer rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap text-ink-soft transition-colors outline-none pointer-coarse:h-10 hover:text-ink focus-visible:ring-2 focus-visible:ring-ring aria-checked:bg-raised aria-checked:text-ink aria-checked:shadow-xs aria-pressed:bg-raised aria-pressed:text-ink aria-pressed:shadow-xs',
} as const;
