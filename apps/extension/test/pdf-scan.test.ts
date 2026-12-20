import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadBlock } from '../src/pages/ocr-read.ts';
import type { PageScan, ScanIndex, ShareBox } from '../src/pages/pdf/scan-text.ts';
import { flatten, scanIndexOf, scanOf, scanOfStored, storedOf, textOfScan, withScan } from '../src/pages/pdf/scan-text.ts';
import type { ScanState } from '../src/pages/pdf/scan-run.ts';
import { startScanRun } from '../src/pages/pdf/scan-run.ts';

const word = (text: string, confidence: number, x0: number, y0 = 10) => ({ text, confidence, bbox: { x0, y0, x1: x0 + 40, y1: y0 + 20 } });
const block = (...lines: Array<ReturnType<typeof word>[]>): ReadBlock => ({
  paragraphs: [{ lines: lines.map((words) => ({ bbox: { x0: 0, y0: 0, x1: 0, y1: 0 }, words })) }],
});

test('words read in a crop land on the page; noise goes and a doubtful word is kept as unsure', () => {
  const crop: ShareBox = [0.5, 0.25, 0.5, 0.5];
  const lines = scanOf([block([word('Modern', 92, 0), word('rnethods', 60, 100), word('~', 99, 200), word('xq', 30, 300)])], crop, 400, 200);
  assert.deepEqual(lines.map((line) => line.map((one) => [one.text, one.unsure])), [[['Modern', false], ['rnethods', true]]]);
  // x 0..40 of 400 px in a crop that starts half way across the page and spans half of it.
  assert.deepEqual(lines[0]![0]!.box, [0.5, 0.275, 0.05, 0.05]);
  // A line that averages low keeps only its sure words.
  assert.deepEqual(scanOf([block([word('Sure', 95, 0), word('maybe', 70, 50), word('no', 20, 100)])], [0, 0, 1, 1], 400, 200)[0]!.map((one) => one.text), ['Sure']);
  assert.deepEqual(scanOf([block([word('##', 99, 0)])], [0, 0, 1, 1], 400, 200), []);
});

test('the text of a page joins what the PDF holds and what Meng read, on a line of its own', () => {
  const scan: PageScan = { lines: [[{ text: 'Hello', box: [0, 0, 0.1, 0.02], unsure: false }, { text: 'world', box: [0.2, 0, 0.1, 0.02], unsure: true }], [{ text: 'Again', box: [0, 0.1, 0.1, 0.02], unsure: false }]] };
  assert.equal(textOfScan(scan), 'Hello world\nAgain');
  assert.equal(withScan('', scan), 'Hello world\nAgain');
  assert.equal(withScan('Figure 1', scan), 'Figure 1\nHello world\nAgain');
  assert.equal(withScan('Figure 1\n', scan), 'Figure 1\nHello world\nAgain');
  assert.equal(withScan('Only text', null), 'Only text');
  assert.equal(withScan('Only text', { lines: [] }), 'Only text');
});

test('a scan kept on the device reads back as it was, and anything else reads as nothing kept', () => {
  const scan: PageScan = { lines: [[{ text: 'café', box: [0.1, 0.2, 0.3, 0.04], unsure: true }]] };
  assert.deepEqual(scanOfStored(JSON.parse(JSON.stringify(storedOf(scan)))), scan);
  assert.deepEqual(scanOfStored(storedOf({ lines: [] })), { lines: [] });
  assert.equal(scanOfStored(null), null);
  assert.equal(scanOfStored({ v: 2, lines: [] }), null);
  assert.equal(scanOfStored({ v: 1, lines: [[['word', 0, 0, 2, 0.1, 0]]] }), null);
  assert.equal(scanOfStored({ v: 1, lines: [[['', 0, 0, 0.1, 0.1, 0]]] }), null);
  assert.deepEqual(scanIndexOf({ pages: [3, 1, 1, -1, 2.5, 'x'], whole: true }), { pages: [1, 3], whole: true });
  assert.deepEqual(scanIndexOf(undefined), { pages: [], whole: false });
});

test('flatten turns a shadow on the paper white and keeps the ink dark', () => {
  const width = 160;
  const height = 80;
  const pixels = new Uint8ClampedArray(width * height * 4);
  const ink = (x: number, y: number) => x % 20 < 3 && y % 16 < 10;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Paper that darkens to the right, as under a fold: from 240 down to 120.
      const paper = 240 - (120 * x) / width;
      const value = ink(x, y) ? paper * 0.25 : paper;
      const at = (y * width + x) * 4;
      pixels.set([value, value, value, 255], at);
    }
  }
  flatten(pixels, width, height);
  const at = (x: number, y: number) => pixels[(y * width + x) * 4]!;
  // Paper in the shadow comes out nearly white, ink in the shadow stays dark.
  assert.ok(at(width - 5, 13) > 220, `paper ${at(width - 5, 13)}`);
  assert.ok(at(width - 20, 2) < 90, `ink ${at(width - 20, 2)}`);
  assert.ok(at(5, 13) > 220);
});

const sure = (text: string): PageScan => ({ lines: [[{ text, box: [0.1, 0.1, 0.2, 0.05], unsure: false }]] });
/** A run over a file of `pages` pages where `pictures` lists the pages with something to read; reads answer at once, unless held. */
function fakeRun(pages: number, pictures: number[], kept: Map<number, PageScan> = new Map(), index: ScanIndex = { pages: [...kept.keys()], whole: false }) {
  const reads: number[] = [];
  const applied: number[] = [];
  const saved = new Map<number, PageScan>();
  const states: ScanState[] = [];
  const store = { index };
  const blank = new Set<number>();
  const run = startScanRun<number>({
    pages,
    targets: async (pageIndex) => ({ page: pageIndex, crops: pictures.includes(pageIndex) ? [[0, 0, 1, 1]] : [] }),
    read: async (pageIndex) => {
      reads.push(pageIndex);
      return blank.has(pageIndex) ? { lines: [] } : sure(`page${pageIndex}`);
    },
    apply: (pageIndex) => applied.push(pageIndex),
    load: async (list) => new Map(list.flatMap((page) => (kept.has(page) ? [[page, kept.get(page)!] as const] : []))),
    save: async (pageIndex, scan) => { saved.set(pageIndex, scan); },
    index: { read: async () => store.index, write: async (next) => { store.index = next; } },
    onState: (state) => states.push(state),
  });
  return { run, reads, applied, saved, states, store, blank };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('Meng reads the page in view and the next, skips pages of text, and never reads a page twice', async () => {
  const fake = fakeRun(5, [0, 1, 3]);
  const run = await fake.run;
  run.want([0, 1]);
  await settle();
  assert.deepEqual(fake.reads, [0, 1]);
  assert.deepEqual([...fake.saved.keys()], [0, 1]);
  assert.deepEqual(fake.store.index, { pages: [0, 1], whole: false });
  run.want([1, 2]);
  await settle();
  assert.deepEqual(fake.reads, [0, 1]);
  assert.equal(run.page(1), 'read');
  assert.equal(run.page(2), 'none');
  assert.equal(run.page(3), 'unread');
  assert.equal(run.state().kept, 2);
});

test('a file opened again draws what was read before and reads nothing again', async () => {
  const fake = fakeRun(3, [0, 1, 2], new Map([[0, sure('kept')]]));
  const run = await fake.run;
  assert.deepEqual(fake.applied, [0]);
  run.want([0]);
  await settle();
  assert.deepEqual(fake.reads, []);
  assert.equal(run.state().kept, 1);
});

test('"Đọc cả file" reads every page, can stop, goes on when the file opens again, and says which pages held nothing', async () => {
  const fake = fakeRun(4, [0, 1, 2, 3]);
  fake.blank.add(2);
  const run = await fake.run;
  run.whole(true);
  await settle();
  assert.deepEqual(fake.reads, [0, 1, 2, 3]);
  const last = run.state();
  assert.equal(last.finished, true);
  assert.deepEqual(last.whole, { done: 4, total: 4 });
  assert.deepEqual(last.unreadable, [2]);
  assert.equal(run.page(2), 'empty');
  assert.equal(fake.store.index.whole, false);

  // Asked for, then the tab closed after one page: the next open goes on by itself.
  const again = fakeRun(3, [0, 1, 2]);
  const first = await again.run;
  first.whole(true);
  first.close();
  await settle();
  assert.equal(again.store.index.whole, true);
  const resumed = fakeRun(3, [0, 1, 2], new Map(again.saved), again.store.index);
  await resumed.run;
  await settle();
  assert.deepEqual([...again.reads, ...resumed.reads].sort(), [0, 1, 2]);

  // "Thôi" stops before the next page.
  const stopped = fakeRun(3, [0, 1, 2]);
  const run3 = await stopped.run;
  run3.whole(true);
  run3.whole(false);
  await settle();
  assert.ok(stopped.reads.length <= 1);
  assert.equal(run3.state().whole, null);
  assert.equal(run3.state().stopped, true);
});

test('erasing what was read stops the reading', async () => {
  const fake = fakeRun(3, [0, 1, 2]);
  const run = await fake.run;
  run.want([0]);
  await settle();
  run.forget();
  run.want([1, 2]);
  await settle();
  assert.deepEqual(fake.reads, [0]);
  assert.equal(run.state().kept, 0);
});

test('a page read when its scans were erased (sign-out, "Xoá") is neither saved nor listed again', async () => {
  let finish: (scan: PageScan) => void = () => {};
  const writes: string[] = [];
  const run = await startScanRun<number>({
    pages: 3,
    targets: async (pageIndex) => ({ page: pageIndex, crops: [[0, 0, 1, 1]] }),
    read: () => new Promise<PageScan>((resolve) => { finish = resolve; }),
    apply: () => {},
    load: async () => new Map(),
    save: async (pageIndex) => { writes.push(`page ${pageIndex}`); },
    index: { read: async () => ({ pages: [], whole: false }), write: async () => { writes.push('index'); } },
    onState: () => {},
  });
  run.whole(true);
  writes.length = 0;
  await settle();
  run.forget();
  finish(sure('late'));
  await settle();
  run.whole(true);
  await settle();
  assert.deepEqual(writes, []);
});
