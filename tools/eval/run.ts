import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Answer, Capture, LookupId, Timestamp, TokenUsage } from '@meng/domain';
import { deriveKeys } from '@meng/domain';
import { parseAnswer } from '@meng/prompt';
import type { ProviderAdapter } from '@meng/providers';
import { anthropicAdapter, explain, googleAdapter } from '@meng/providers';
import type { EvalCase } from './cases.ts';
import { CASES } from './cases.ts';
import type { Graded, Verdict } from './judge.ts';
import { judge } from './judge.ts';
import type { AnswerRule } from './rules.ts';
import { ANSWER_RULES, checkAnswer } from './rules.ts';

/**
 * Usage: bun tools/eval/run.ts [--models a,b] [--against git-ref] [--only case,case] [--repeat n] [--attempts n] [--judge model | --no-judge] [--label text]
 * Runs every case through the same `explain` and `parseAnswer` the server uses, checks each answer by rule,
 * has a Claude model grade the answers blind, and writes tools/eval/out/<time>.json. Needs MENG_ANTHROPIC_API_KEY and MENG_GEMINI_API_KEY.
 * `--against main` also runs every model on the prompt of that git ref, in a temporary worktree, and names those answers `<model>@main`,
 * so the judge grades both prompts in the same call.
 */
/** `price` is in micro USD per token, for a model the adapter has no price for. */
interface ModelSpec { adapter: ProviderAdapter; key: string; thinkingLevel?: string; price?: TokenUsage }
const MODELS: Record<string, ModelSpec> = {
  'claude-haiku-5-5': { adapter: anthropicAdapter, key: 'MENG_ANTHROPIC_API_KEY' },
  // Gemini 3.8 and 4 models refuse thinkingLevel 'minimal', the level the adapter sends for Gemini 3.5. 'low' is the lowest they take.
  // Third-party listings of 2026-12-15, not Google's own page: $0.75 / $3.75 per million tokens, said to double on 2027-01-01.
  'gemini-3.8-flash': { adapter: googleAdapter, key: 'MENG_GEMINI_API_KEY', thinkingLevel: 'low', price: { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0 } },
  'gemini-4-hydrogen': { adapter: googleAdapter, key: 'MENG_GEMINI_API_KEY', thinkingLevel: 'low' },
  'gemini-3.5-flash-lite': { adapter: googleAdapter, key: 'MENG_GEMINI_API_KEY' },
};
const DEFAULT_MODELS = ['gemini-3.8-flash', 'claude-haiku-5-5'];
const JUDGE_PRICE = { input: 4, output: 20 };
const OUT = join(import.meta.dirname, 'out');

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};
const models = (option('models')?.split(',') ?? DEFAULT_MODELS);
const only = option('only')?.split(',');
const judgeModel = args.includes('--no-judge') ? null : option('judge') ?? 'claude-opus-5-5';
const label = option('label') ?? '';
const ATTEMPTS = Math.max(1, Number(option('attempts') ?? 12));
const ATTEMPT_MS = 90_000;
const MAX_WAIT_S = 300;
const repeat = Math.max(1, Number(option('repeat') ?? 1));
const cases = CASES.filter((testCase) => only === undefined || only.includes(testCase.id));
const against = option('against');
const rowsOut = option('rows-out');
const ROOT = resolve(import.meta.dirname, '../..');

for (const model of models) if (MODELS[model] === undefined) fail(`unknown model ${model}; known: ${Object.keys(MODELS).join(', ')}`);
for (const name of new Set([...models.map((model) => MODELS[model]!.key), ...(judgeModel === null ? [] : ['MENG_ANTHROPIC_API_KEY'])])) {
  if ((process.env[name] ?? '') === '') fail(`${name} is missing`);
}
for (const testCase of cases) if (deriveKeys(captureOf(testCase)).mode !== 'word') fail(`${testCase.id}: "${testCase.text}" is not a word lookup`);

interface Row {
  model: string; id: string; trial: number; meaning: string | null; lemma: string | null; explanation: string; translation: string;
  raw: string; stop: string; error: string | null; failed: AnswerRule[]; words: number; lemmaOk: boolean; meaningMs: number | null; totalMs: number | null; costMicroUsd: number | null;
  usage: TokenUsage | null; attempts: number; verdict: Verdict | null;
}

const attempts = installRetryingFetch();
const otherRows = against === undefined ? Promise.resolve([]) : rowsAt(against);
const ownRows = Promise.all(models.map(async (model) => {
  const out: Row[] = [];
  for (let trial = 1; trial <= repeat; trial++) {
    for (const testCase of cases) {
      const row = await lookup(model, testCase, trial);
      process.stderr.write(`${model} ${testCase.id}: ${row.error ?? row.meaning ?? '(unparsed)'}\n`);
      out.push(row);
    }
  }
  return out;
}));
const rows: Row[] = [...(await ownRows).flat(), ...await otherRows];
const names = [...models, ...(against === undefined ? [] : models.map((model) => `${model}@${against}`))];
if (rowsOut !== undefined) {
  writeFileSync(rowsOut, JSON.stringify(rows));
  process.exit(0);
}

let judgeTokens = { input: 0, output: 0 };
if (judgeModel !== null) {
  const apiKey = process.env.MENG_ANTHROPIC_API_KEY ?? '';
  const jobs = cases.flatMap((testCase) => Array.from({ length: repeat }, (_, index) => ({ testCase, trial: index + 1 })));
  await inPool(jobs, 4, async ({ testCase, trial }) => {
    const forCase = rows.filter((row) => row.id === testCase.id && row.trial === trial);
    const answers = new Map<string, Graded>(forCase.map((row) => [row.model, { meaning: row.meaning, explanation: row.explanation, translation: row.translation }]));
    try {
      const result = await judge({ apiKey, model: judgeModel, testCase, answers, signal: AbortSignal.timeout(180_000) });
      for (const row of forCase) row.verdict = result.verdicts.get(row.model) ?? null;
      for (const row of forCase) if (row.verdict === null) process.stderr.write(`judge ${testCase.id}: no verdict for ${row.model}\n`);
      judgeTokens = { input: judgeTokens.input + result.inputTokens, output: judgeTokens.output + result.outputTokens };
    } catch (error) {
      process.stderr.write(`judge ${testCase.id}: ${String(error)}\n`);
    }
  });
}

const previous = latestRun();
mkdirSync(OUT, { recursive: true });
const file = join(OUT, `${new Date().toISOString().replace(/[:.]/g, '-')}${label === '' ? '' : `-${label}`}.json`);
const summaries = names.map((name) => summarize(name, rows.filter((row) => row.model === name)));
writeFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), label, judge: judgeModel, repeat, against: against ?? null, cases: cases.map((c) => c.id), summaries, rows }, null, 2)}\n`);

console.log(report(summaries, previous));
console.log(details(rows));
const judgeCost = (judgeTokens.input * JUDGE_PRICE.input + judgeTokens.output * JUDGE_PRICE.output) / 1e6;
console.log(`\nJudge ${judgeModel ?? 'off'}: ${judgeTokens.input} input + ${judgeTokens.output} output tokens, about $${judgeCost.toFixed(2)}. Results: ${file}`);

async function lookup(model: string, testCase: EvalCase, trial: number): Promise<Row> {
  const spec = MODELS[model]!;
  const capture = captureOf(testCase);
  let answer: Answer | null = null;
  const row: Row = {
    model, id: testCase.id, trial, meaning: null, lemma: null, explanation: '', translation: '', raw: '', stop: 'none', error: null, failed: [], words: 0, lemmaOk: false,
    meaningMs: null, totalMs: null, costMicroUsd: null, usage: null, attempts: 0, verdict: null,
  };
  attempts.set(model, { started: performance.now(), count: 0 });
  for await (const event of explain({
    adapter: spec.adapter, apiKey: process.env[spec.key] ?? '', model, capture, keys: deriveKeys(capture), signal: AbortSignal.timeout(600_000),
  })) {
    const since = performance.now() - (attempts.get(model)?.started ?? 0);
    if (event.type === 'section' && event.key === 'meaning' && row.meaningMs === null) row.meaningMs = Math.round(since);
    if (event.type === 'failed') row.error = event.code;
    if (event.type === 'end') {
      row.totalMs = Math.round(since);
      row.raw = event.raw;
      row.stop = event.stop;
      row.usage = event.usage;
      const usage = event.usage;
      row.costMicroUsd = spec.adapter.costMicroUsd(model, usage)
        ?? (spec.price === undefined ? null : usage.input * spec.price.input + usage.output * spec.price.output + usage.cacheRead * spec.price.cacheRead + usage.cacheWrite * spec.price.cacheWrite);
      answer = parseAnswer(event.raw, event.contract);
      if (answer.kind === 'word') {
        const { sections } = answer;
        const section = (key: string): string => sections.find((part) => part.key === key)?.text.trim() ?? '';
        row.meaning = answer.meaning;
        row.lemma = answer.lemma;
        row.explanation = section('explanation');
        row.translation = section('translation');
      }
    }
  }
  row.attempts = attempts.get(model)?.count ?? 0;
  Object.assign(row, checkAnswer({ raw: row.raw, answer, stop: row.stop }, testCase));
  return row;
}

/**
 * Runs the same lookups on the prompt of a git ref: a temporary worktree of HEAD gets this eval as it is on disk and the ref's
 * packages/prompt/src, then a child run of this script writes its rows, renamed here to `<model>@<ref>`.
 */
async function rowsAt(ref: string): Promise<Row[]> {
  const dir = mkdtempSync(join(tmpdir(), 'meng-eval-'));
  const git = (...gitArgs: string[]): string => execFileSync('git', ['-C', ROOT, ...gitArgs], { encoding: 'utf8' });
  try {
    git('worktree', 'add', '--detach', dir, 'HEAD');
    cpSync(join(ROOT, 'tools/eval'), join(dir, 'tools/eval'), { recursive: true, filter: (path) => !path.includes('/out') });
    execFileSync('git', ['-C', dir, 'checkout', ref, '--', 'packages/prompt/src']);
    execFileSync('bun', ['install', '--frozen-lockfile'], { cwd: dir, stdio: 'ignore' });
    const out = join(dir, 'rows.json');
    const childArgs = ['tools/eval/run.ts', '--models', models.join(','), '--repeat', String(repeat), '--attempts', String(ATTEMPTS), '--rows-out', out];
    if (only !== undefined) childArgs.push('--only', only.join(','));
    const child = spawn('bun', childArgs, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', (chunk: Buffer) => process.stderr.write(chunk.toString().replace(/^(\S+)/gmu, `$1@${ref}`)));
    const code = await new Promise<number | null>((done) => child.on('close', done));
    if (code !== 0) throw new Error(`the run on ${ref} ended with code ${String(code)}`);
    return (JSON.parse(readFileSync(out, 'utf8')) as Row[]).map((row) => ({ ...row, model: `${row.model}@${ref}` }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    git('worktree', 'prune');
  }
}

function captureOf(testCase: EvalCase): Capture {
  const sentence = testCase.sentence;
  return {
    id: crypto.randomUUID() as LookupId, text: testCase.text,
    context: { sentence, paragraph: testCase.paragraph ?? sentence, before: '', after: '' },
    page: { kind: 'web', url: `https://example.test/${testCase.id}`, title: testCase.title }, anchor: null, capturedAt: Date.now() as Timestamp,
  };
}

/**
 * The free tier of the Gemini API often answers 429 or 503. This retries such answers before the stream starts, waits as the vendor asks,
 * and restarts the clock of the lookup at each attempt, so latency counts only the attempt that answered.
 * It also swaps in the thinking level a model takes, since the adapter sends one level for every Gemini model.
 */
function installRetryingFetch(): Map<string, { started: number; count: number }> {
  const state = new Map<string, { started: number; count: number }>();
  const plain = globalThis.fetch.bind(globalThis);
  const retrying = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    let body = typeof init?.body === 'string' ? init.body : undefined;
    const model = modelOf(url, body);
    const spec = model === null ? undefined : MODELS[model];
    if (spec?.thinkingLevel !== undefined && body !== undefined) {
      const parsed = JSON.parse(body) as { generationConfig?: { thinkingConfig?: { thinkingLevel?: string } } };
      if (parsed.generationConfig?.thinkingConfig !== undefined) parsed.generationConfig.thinkingConfig.thinkingLevel = spec.thinkingLevel;
      body = JSON.stringify(parsed);
    }
    if (model === null || spec === undefined) return plain(input, init);
    for (let attempt = 1; ; attempt++) {
      state.set(model, { started: performance.now(), count: attempt });
      // A stalled request counts as a failed attempt. The cap also covers the stream, which ends well within it.
      const stalled = AbortSignal.timeout(ATTEMPT_MS);
      const signal = init?.signal === undefined || init.signal === null ? stalled : AbortSignal.any([init.signal, stalled]);
      let status: number;
      let asked: string | null | undefined = null;
      try {
        const response = await plain(input, { ...init, body, signal });
        if (![429, 500, 502, 503, 504, 529].includes(response.status) || attempt === ATTEMPTS) return response;
        const text = await response.text().catch(() => '');
        status = response.status;
        asked = /"retryDelay":\s*"(\d+(?:\.\d+)?)s"/u.exec(text)?.[1] ?? response.headers.get('retry-after');
      } catch (error) {
        if (!stalled.aborted || init?.signal?.aborted === true || attempt === ATTEMPTS) throw error;
        status = 0;
      }
      const wait = asked === null || asked === undefined ? Math.min(60, 5 * 2 ** (attempt - 1)) : Number(asked) + 1;
      if (wait > MAX_WAIT_S) {
        process.stderr.write(`${model}: HTTP ${status}, the vendor asks to wait ${Math.round(wait / 60)} minutes (a daily quota?); giving up on this lookup\n`);
        return new Response(null, { status });
      }
      process.stderr.write(`${model}: ${status === 0 ? 'no answer' : `HTTP ${status}`}, retry ${attempt} in ${wait}s\n`);
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    }
  };
  globalThis.fetch = Object.assign(retrying, { preconnect: (globalThis.fetch as { preconnect?: unknown }).preconnect }) as typeof fetch;
  return state;
}
function modelOf(url: string, body: string | undefined): string | null {
  const google = /\/models\/([^/:]+):streamGenerateContent/u.exec(url);
  if (google !== null) return decodeURIComponent(google[1] ?? '');
  if (url.endsWith('/v1/messages') && body !== undefined) {
    const model = (JSON.parse(body) as { model?: unknown }).model;
    return typeof model === 'string' && MODELS[model] !== undefined ? model : null;
  }
  return null;
}

interface Summary {
  model: string; n: number; rulesPass: number; byRule: Record<string, number>; lemmaOk: number;
  judged: number; meaning: number; explanation: number; translation: number; meaningRight: number; meaningWrong: number; score: number;
  meaningMedianMs: number | null; meaningP90Ms: number | null; totalMedianMs: number | null; usdPer1000: number | null; retries: number;
}
/**
 * The score out of 100 weighs one answer as: meaning 50, explanation 20, translation 10 (each by the judge's 0 to 2), and 20 when every rule passes.
 * Without a judge it is the share of answers that pass every rule.
 */
function summarize(model: string, list: Row[]): Summary {
  const judged = list.filter((row) => row.verdict !== null);
  const mean = (pick: (verdict: Verdict) => number): number => (judged.length === 0 ? 0 : judged.reduce((sum, row) => sum + pick(row.verdict!), 0) / judged.length);
  const meaning = list.flatMap((row) => (row.meaningMs === null ? [] : [row.meaningMs]));
  const total = list.flatMap((row) => (row.totalMs === null ? [] : [row.totalMs]));
  const costs = list.map((row) => row.costMicroUsd);
  const passShare = list.length === 0 ? 0 : list.filter((row) => row.failed.length === 0).length / list.length;
  const score = judged.length === 0 ? 100 * passShare
    : judged.reduce((sum, row) => sum + 25 * row.verdict!.meaning + 10 * row.verdict!.explanation + 5 * row.verdict!.translation + (row.failed.length === 0 ? 20 : 0), 0) / judged.length;
  return {
    model, n: list.length,
    rulesPass: list.filter((row) => row.failed.length === 0).length,
    byRule: Object.fromEntries(ANSWER_RULES.map((rule) => [rule, list.filter((row) => row.failed.includes(rule)).length])),
    lemmaOk: list.filter((row) => row.lemmaOk).length,
    judged: judged.length,
    meaning: mean((v) => v.meaning), explanation: mean((v) => v.explanation), translation: mean((v) => v.translation),
    meaningRight: judged.filter((row) => row.verdict!.meaning === 2).length,
    meaningWrong: judged.filter((row) => row.verdict!.meaning === 0).length,
    score,
    meaningMedianMs: quantile(meaning, 0.5), meaningP90Ms: quantile(meaning, 0.9), totalMedianMs: quantile(total, 0.5),
    usdPer1000: costs.some((cost) => cost === null) || costs.length === 0 ? null : (costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0) / costs.length) * 1000 / 1e6,
    retries: list.reduce((sum, row) => sum + Math.max(0, row.attempts - 1), 0),
  };
}
function quantile(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? null;
}

function report(summaries: Summary[], before: { file: string; summaries: Summary[] } | null): string {
  const pct = (part: number, whole: number): string => (whole === 0 ? '-' : `${Math.round((100 * part) / whole)}%`);
  const seconds = (ms: number | null): string => (ms === null ? '-' : `${(ms / 1000).toFixed(1)}s`);
  const two = (value: number): string => value.toFixed(2);
  const delta = (model: string, now: number): string => {
    const old = before?.summaries.find((s) => s.model === model);
    if (old?.score === undefined) return '';
    const change = Math.round(now - old.score);
    return change === 0 ? ' (=)' : ` (${change > 0 ? '+' : ''}${change})`;
  };
  const lines = [
    '| Model | Điểm /100 | Nghĩa /2 | Giải thích /2 | Dịch câu /2 | Nghĩa đúng / sai | Đạt mọi luật | Từ gốc đúng | Ra nghĩa (trung vị / p90) | Xong (trung vị) | $ / 1000 lượt |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const s of summaries) {
    lines.push(`| ${s.model} | ${Math.round(s.score)}${delta(s.model, s.score)} | ${two(s.meaning)} | ${two(s.explanation)} | ${two(s.translation)} | ${s.meaningRight} / ${s.meaningWrong} of ${s.judged} | ${pct(s.rulesPass, s.n)} | ${pct(s.lemmaOk, s.n)} | ${seconds(s.meaningMedianMs)} / ${seconds(s.meaningP90Ms)} | ${seconds(s.totalMedianMs)} | ${s.usdPer1000 === null ? '?' : `$${s.usdPer1000.toFixed(3)}`} |`);
  }
  const broken = summaries.map((s) => `${s.model}: ${Object.entries(s.byRule).filter(([, n]) => n > 0).map(([rule, n]) => `${rule} ${n}`).join(', ') || 'no rule failed'}; ${s.retries} retries`);
  return [...lines, '', ...broken, before === null ? '' : `Compared with ${before.file}`].join('\n');
}
function details(list: Row[]): string {
  const lines = ['', '| Case | Model | Meaning | Lemma | Judge (meaning, explanation, translation) | Rules failed |', '|---|---|---|---|---|---|'];
  for (const row of [...list].sort((a, b) => a.id.localeCompare(b.id) || a.trial - b.trial || a.model.localeCompare(b.model))) {
    const cell = (text: string | null): string => (text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push(`| ${row.id} | ${row.model} | ${cell(row.error ?? row.meaning)} | ${cell(row.lemma)}${row.lemmaOk ? '' : ' ✗'} | ${row.verdict === null ? '-' : `${row.verdict.meaning} ${row.verdict.explanation} ${row.verdict.translation}: ${cell(row.verdict.reason)}`} | ${row.failed.join(', ')} |`);
  }
  return lines.join('\n');
}
function latestRun(): { file: string; summaries: Summary[] } | null {
  let names: string[];
  try {
    names = readdirSync(OUT).filter((name) => name.endsWith('.json')).sort();
  } catch {
    return null;
  }
  const name = names.at(-1);
  if (name === undefined) return null;
  const parsed = JSON.parse(readFileSync(join(OUT, name), 'utf8')) as { summaries?: Summary[] };
  return { file: name, summaries: parsed.summaries ?? [] };
}
async function inPool<T>(items: readonly T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}
function fail(message: string): never {
  console.error(message);
  process.exit(2);
}
