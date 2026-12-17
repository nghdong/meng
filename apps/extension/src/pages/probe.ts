import type { PageMarks } from '@meng/client';
import type { ContentRequest, Reply } from '../protocol.ts';

const params = new URLSearchParams(location.search);
const n = Number(params.get('n') ?? '100');
const root = document.querySelector<HTMLElement>('[data-meng-probe]')!;
const request: ContentRequest = { type: 'page_marks', page: { kind: 'web', url: params.get('url') ?? '', title: '' } };
const times: number[] = [];
let marks = 0;
for (let i = 0; i < n; i++) {
  const started = performance.now();
  const reply = await chrome.runtime.sendMessage(request) as Reply<PageMarks>;
  times.push(performance.now() - started);
  if (!reply.ok) throw new Error(reply.error.code);
  marks = reply.value.marks.length;
}
const firstMs = times[0]!;
times.sort((a, b) => a - b);
const at = (q: number): string => times[Math.min(times.length - 1, Math.ceil(q * times.length) - 1)]!.toFixed(1);
// The background keeps a read of a page's marks for a few seconds (`sharedMarks`), so only the first call reads the store; the others show the shared path.
const first = firstMs.toFixed(1);
Object.assign(root.dataset, { mengProbeMarks: String(marks), mengProbeN: String(n), mengProbeFirst: first, mengProbeP50: at(0.5), mengProbeP99: at(0.99), mengProbeMax: at(1), mengProbeDone: 'true' });
root.textContent = `${n} page_marks round trips, ${marks} marks: p50 ${at(0.5)} ms, p99 ${at(0.99)} ms, max ${at(1)} ms`;
