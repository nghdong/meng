import { readFileSync } from 'node:fs';
import type { PerfResult } from './report.ts';
import { table, verdict } from './report.ts';

/** Usage: `bun tests/perf/compare.ts <before.json> <after.json>`. Prints both runs side by side and lists what got worse. Exits 1 when something did. */
const files = process.argv.slice(2);
if (files.length !== 2) {
  console.error('usage: bun tests/perf/compare.ts <before.json> <after.json>');
  process.exit(2);
}
const [before, after] = files.map((file) => JSON.parse(readFileSync(file, 'utf8')) as PerfResult) as [PerfResult, PerfResult];
console.log(table([before, after]));
const worse = Object.keys(after.metrics).filter((name) => verdict(name, before.metrics[name], after.metrics[name]) === 'worse');
console.log(worse.length === 0 ? '\nnothing got worse' : `\nworse: ${worse.map((name) => `${name} ${before.metrics[name]} → ${after.metrics[name]}`).join(', ')}`);
process.exit(worse.length === 0 ? 0 : 1);
