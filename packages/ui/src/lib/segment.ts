const ITEM = 'cursor-pointer rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap text-ink-soft transition-colors outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring aria-checked:bg-raised aria-checked:text-ink aria-checked:shadow-xs aria-pressed:bg-raised aria-pressed:text-ink aria-pressed:shadow-xs';

/** The classes of a segmented choice drawn by hand as a radiogroup (or a group of pressed buttons), matching `ToggleGroup variant="segment"`.
 *  `fieldItem` is for a choice in one bar with a 36px field: the whole group is then as tall as the field, 44px on a touch screen like the field. */
export const SEGMENT = {
  group: 'flex gap-0.5 rounded-lg bg-sunk p-[3px]',
  item: `h-[26px] pointer-coarse:h-11 ${ITEM}`,
  fieldItem: `h-[30px] pointer-coarse:h-[38px] ${ITEM}`,
} as const;
