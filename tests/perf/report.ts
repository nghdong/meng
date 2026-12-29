/** What a perf run writes, and how two runs are put side by side. */
export interface PerfResult { label: string; commit: string; date: string; chrome?: string; cpus: number; runs: number; metrics: Record<string, number>; notes: string[]; errors: string[] }

/** The most each metric may be before the run says "over budget". The aim is no Meng task over 100 ms, a dot and a card that feel instant, and the existing
 *  `page_marks` and `content.js` budgets of the design. */
export const BUDGETS: Record<string, number> = {
  'bundle.content.gzip_bytes': 56 * 1024,
  'sync.page_marks_500.first_ms': 50,
  'load.article-500.meng_block_ms': 100,
  'load.long-500.meng_block_ms': 100,
  'load.long-0.meng_block_ms': 50,
  'load.article-500.underline_after_load_ms': 500,
  'load.long-500.underline_after_load_ms': 1000,
  'select.dot_ms': 50,
  'select.meng_block_ms': 50,
  'select.tangled.dot_ms': 50,
  'select.tangled.capture_ms': 16,
  'sweep.meng_block_ms': 16,
  'popup.open_ms': 100,
  'hover.card_open_ms': 300,
  'grow.meng_block_ms': 100,
  'panel.open_to_cards_ms': 1000,
  'pdf.first_page_ms': 1500,
  'pdf.scroll.long_task_max_ms': 200,
  'frames.frames-500.underline_after_load_ms': 500,
  'frames.frames-500.meng_block_ms': 100,
  'frames.frames-500.first_select_in_frame.dot_ms': 50,
  'youtube.load.subtitles_shown_ms': 2000,
  'youtube.play.meng_block_ms': 16,
  'youtube.play.long_task_max_ms': 50,
};

/** A metric whose name ends this way is better when higher. Every other metric is better when lower. */
const higherIsBetter = (name: string): boolean => name.endsWith('fps');
/** Run-to-run noise on a shared machine: a change counts only past both a share and an absolute step. */
const step = (name: string): number => (name.endsWith('bytes') ? 1024 : name.endsWith('_mb') ? 0.5 : name.endsWith('count') ? 1 : name.endsWith('fps') ? 3 : 5);
export function verdict(name: string, before: number | undefined, after: number | undefined): '' | 'worse' | 'better' {
  if (before === undefined || after === undefined || Number.isNaN(before) || Number.isNaN(after)) return '';
  const delta = higherIsBetter(name) ? before - after : after - before;
  if (Math.abs(delta) < step(name) || Math.abs(delta) < Math.abs(before) * 0.15) return '';
  return delta > 0 ? 'worse' : 'better';
}

const shown = (value: number | undefined): string => (value === undefined || Number.isNaN(value) ? '–' : String(value));
/** A Markdown table: one column per run, then, for two runs, the change and the budget. */
export function table(results: readonly PerfResult[]): string {
  const names = [...new Set(results.flatMap((result) => Object.keys(result.metrics)))];
  const two = results.length === 2;
  const head = ['metric', ...results.map((result) => `${result.label} (${result.commit})`), ...(two ? ['change'] : []), 'budget'];
  const rows = names.map((name) => {
    const values = results.map((result) => result.metrics[name]);
    const budget = BUDGETS[name];
    const last = values.at(-1);
    const flag = budget !== undefined && last !== undefined && last > budget ? ' ❌' : '';
    const change = two ? [verdict(name, values[0], values[1]) === 'worse' ? '⚠️ worse' : verdict(name, values[0], values[1]) === 'better' ? 'better' : ''] : [];
    return [name, ...values.map(shown), ...change, budget === undefined ? '' : `${budget}${flag}`];
  });
  return [head, head.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n');
}
