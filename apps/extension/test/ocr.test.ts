import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LookupId, PageKey } from '@meng/domain';
import type { Sender } from '../src/background/hub.ts';
import { createHub, senderOf } from '../src/background/hub.ts';
import { CONNECT_MS, GRANT_MS, createOcr, freshIntent, granted, mayCapture } from '../src/background/ocr.ts';
import { FRAGMENTS, fragmentsOnly, joined, mergeRead, mergeTones, partial, seenOf, toneAt, tonesUnder, unseen } from '../src/content/partial.ts';
import { laidOver, lettersOf } from '../src/content/images.ts';
import { INTENT_MS, OCR_TARGETS } from '../src/protocol.ts';
import type { ReadBlock } from '../src/pages/ocr-read.ts';
import { LINE_CONFIDENCE, MAX_ZOOM, SURE_WORD, WORD_CONFIDENCE, TONE_CELLS, cropOf, ocrTextOf, toneGridOf, tonesOf } from '../src/pages/ocr-read.ts';
import type { OcrBox, OcrTarget, OcrText, Reply } from '../src/protocol.ts';
import { OCR_DAYS, OCR_GRACE_MS, OCR_LAYERS, OCR_PAGES, OCR_WORDS, cappedText, keepOcrLayer, ocrPagesAfter, pruneOcrLayers } from '../src/storage.ts';
import { NO_PAYER } from '../src/background/payer.ts';
import { NO_NEWS } from '../src/news.ts';

const word = (text: string, confidence: number, x0: number, y0 = 10) => ({ text, confidence, bbox: { x0, y0, x1: x0 + 40, y1: y0 + 20 } });

test('Test 39: a target is cropped to the picture, enlarged when small, and skipped when too small to hold text', () => {
  const picture = { width: 2400, height: 1600 };
  const crop = cropOf({ x: -50, y: 100, width: 300, height: 120 }, 2, picture)!;
  assert.deepEqual([crop.x, crop.y, crop.width, crop.height], [0, 200, 500, 240], 'the part off screen is cut, in picture pixels');
  assert.equal(crop.zoom, MAX_ZOOM);
  assert.equal(cropOf({ x: 0, y: 0, width: 1200, height: 800 }, 2, picture)!.zoom, 1, 'a picture as large as the screen is not enlarged');
  assert.equal(cropOf({ x: 10, y: 10, width: 40, height: 100 }, 1, picture), null);
  assert.equal(cropOf({ x: 1190, y: 10, width: 300, height: 100 }, 1, { width: 1200, height: 800 }), null, 'only 10 pixels of it are on screen');
});

test('Test 39: Tesseract\'s words become fractions of the image box, and noise is dropped', () => {
  const crop = cropOf({ x: 100, y: 50, width: 400, height: 200 }, 1, { width: 1200, height: 800 })!;
  const blocks: ReadBlock[] = [{
    paragraphs: [
      { lines: [{ bbox: { x0: 0, y0: 0, x1: 400, y1: 40 }, words: [word('Serendipity', 95, 0), word('|', 96, 60), word('is', 40, 120), word('rare', 90, 160)] }] },
      { lines: [{ bbox: { x0: 0, y0: 100, x1: 400, y1: 140 }, words: [word('~~', 30, 0, 100), word('xq', 60, 40, 100)] }] },
    ],
  }];
  const text = ocrTextOf(blocks, crop);
  assert.equal(text.length, 1, 'a paragraph with no line left is dropped');
  assert.deepEqual(text[0]![0]!.words.map((one) => one.text), ['Serendipity', 'rare'], `no word without a letter, none under ${WORD_CONFIDENCE}`);
  const [left, top, width, height] = text[0]![0]!.words[0]!.box;
  assert.deepEqual([left, top, width, height], [0, 0.025, 0.05, 0.05], 'the zoom is undone');
  assert.ok(LINE_CONFIDENCE > WORD_CONFIDENCE);
});

test('Test 39: a read tells where the image is light and where it is dark, only in the part on screen', () => {
  const crop = cropOf({ x: 100, y: -128, width: 256, height: 384 }, 2, { width: 2400, height: 1600 })!;
  assert.deepEqual(toneGridOf(crop, 2), { columns: 4, rows: 6, x: 0, y: 2, width: 4, height: 4 }, 'a third of it is above the window');
  const tall = toneGridOf(cropOf({ x: 0, y: 0, width: 20, height: 20_000 }, 4, { width: 4800, height: 3200 }) ?? { x: 0, y: 0, width: 80, height: 3200, zoom: 1, target: { x: 0, y: 0, width: 80, height: 80_000 } }, 4);
  assert.deepEqual([tall.columns, tall.rows], [1, TONE_CELLS]);
  const cells = [[0, 0, 0, 0], [255, 255, 255, 255], [24, 25, 28, 255], [200, 190, 180, 255], [90, 90, 90, 255], [255, 255, 255, 20]];
  assert.deepEqual(tonesOf(cells.flat(), 3), [' ld', 'ld '], 'a cell mostly off screen says nothing');
});

test('Test 39: the tone at a point of an image, and of an image read in two parts', () => {
  assert.equal(toneAt(['ld', ' d'], 0.2, 0.2), 'light');
  assert.equal(toneAt(['ld', ' d'], 0.9, 1), 'dark');
  assert.equal(toneAt(['ld', ' d'], 0.2, 0.7), null, 'off screen when it was read');
  assert.equal(toneAt([], 0.5, 0.5), null, 'text kept before tones were');
  assert.deepEqual(mergeTones(['ll', '  '], ['  ', 'dd']), ['ll', 'dd']);
  assert.deepEqual(mergeTones(['d', ' '], ['  ', '  ', 'll', 'll']), ['dd', 'dd', 'll', 'll'], 'the image was enlarged between the two reads');
});

test('Test 39: an image read keeps its tones when its address changes, and speaks only for the points on it', () => {
  const source = { src: 'white.png', getBoundingClientRect: () => ({ left: 100, top: 50, right: 300, bottom: 150, width: 200, height: 100 }) as DOMRect };
  const layers = [{ source, key: 'white.png', tones: ['ld'] }];
  assert.deepEqual(tonesUnder(layers, 120, 60), [{ source, tone: 'light' }]);
  source.src = 'white.png?hd=1';
  assert.deepEqual(tonesUnder(layers, 120, 60), [{ source, tone: 'light' }], 'a sharper file of the same picture');
  assert.deepEqual(tonesUnder(layers, 250, 60), [{ source, tone: 'dark' }]);
  assert.deepEqual(tonesUnder(layers, 99, 60), []);
  assert.deepEqual(tonesUnder([{ source, tones: [] }], 120, 60), [], 'text kept before tones were');
});

test('Test 39: a word read surely stays in a line that icons beside it pull under the line confidence', () => {
  const crop = cropOf({ x: 0, y: 0, width: 400, height: 200 }, 1, { width: 1200, height: 800 })!;
  const line = { bbox: { x0: 0, y0: 0, x1: 400, y1: 30 }, words: [word('@', 10, 0), word('Oo', 5, 40), word('queue.', SURE_WORD + 6, 80), word('xq', 70, 160)] };
  const text = ocrTextOf([{ paragraphs: [{ lines: [line] }] }], crop);
  assert.deepEqual(text[0]![0]!.words.map((one) => one.text), ['queue.'], `in a line under ${LINE_CONFIDENCE}, only words of ${SURE_WORD} or more`);
});

test('Test 39: an Alt+M shortcut uses only the fresh intent of its own tab', () => {
  const intent = { tabId: 4, frameId: 2, page: false, panel: false, at: 1_000 };
  assert.equal(freshIntent(intent, 4, 1_500), intent);
  assert.equal(freshIntent(intent, 5, 1_500), null, 'another tab');
  assert.equal(freshIntent(intent, 4, 1_000 + INTENT_MS), null, 'too old');
  assert.equal(freshIntent(null, 4, 1_500), null);
});

test('Test 39: the text kept for a page adds each lookup once, and the oldest pages go first', () => {
  const text = [[{ box: [0, 0, 1, 0.1] as [number, number, number, number], words: [{ text: 'gadgets', box: [0, 0, 0.2, 0.1] as [number, number, number, number] }] }]];
  const once = keepOcrLayer({}, 'https://x/a.png', 'l1' as LookupId, { text, tones: ['l'] }, 1);
  const twice = keepOcrLayer(once, 'https://x/a.png', 'l1' as LookupId, { text, tones: ['l'] }, 2);
  const both = keepOcrLayer(twice, 'https://x/a.png', 'l2' as LookupId, { text, tones: ['d'] }, 3)['https://x/a.png']!;
  assert.deepEqual([both.lookups, both.tones], [['l1', 'l2'], ['d']]);
  let full = {};
  for (let at = 0; at <= OCR_LAYERS; at++) full = keepOcrLayer(full, `https://x/${at}.png`, 'l1' as LookupId, { text, tones: ['l'] }, at);
  assert.equal(Object.keys(full).length, OCR_LAYERS);
  assert.equal('https://x/0.png' in full, false, 'the image used longest ago goes');
  const long = [[{ box: text[0]![0]!.box, words: Array.from({ length: OCR_WORDS + 50 }, () => text[0]![0]!.words[0]!) }]];
  assert.equal(cappedText(long).flat().reduce((sum, line) => sum + line.words.length, 0), OCR_WORDS);
  const index = Object.fromEntries(Array.from({ length: OCR_PAGES }, (_, at) => [`p${at}`, at]));
  const after = ocrPagesAfter(index, 'new' as PageKey, 10_000);
  assert.deepEqual(after.dropped, ['p0']);
  assert.equal(Object.keys(after.index).length, OCR_PAGES);
  assert.equal(after.index.new, 10_000);
  const old = ocrPagesAfter({ stale: 0, used: OCR_DAYS * 86_400_000 }, null, OCR_DAYS * 86_400_000 + 1);
  assert.deepEqual(old.dropped, ['stale'], `a page unused for ${OCR_DAYS} days goes`);
});

test('Test 39: kept text goes with the last of its lookups, but not while a new lookup is being saved', () => {
  const text = [[{ box: [0, 0, 1, 0.1] as [number, number, number, number], words: [{ text: 'gadgets', box: [0, 0, 0.2, 0.1] as [number, number, number, number] }] }]];
  const layers = { a: { lookups: ['l1', 'l2'] as LookupId[], text, at: 0 }, b: { lookups: ['l3'] as LookupId[], text, at: 0 }, c: { lookups: ['l4'] as LookupId[], text, at: 10_000 } };
  const after = pruneOcrLayers(layers, new Set(['l2'] as LookupId[]), 10_000 + OCR_GRACE_MS - 1);
  assert.deepEqual(after.a!.lookups, ['l2']);
  assert.equal('b' in after, false, 'an image with no lookup left goes');
  assert.deepEqual(after.c!.lookups, ['l4'], 'a lookup kept a moment ago may not be saved yet');
  assert.equal('c' in pruneOcrLayers(layers, new Set(), 10_000 + OCR_GRACE_MS), false);
});

test('Test 39: each picture of a tab needs its own Alt+M or menu click, on that tab, a moment before', () => {
  assert.equal(granted({ tabId: 3, at: 1_000 }, 3, 1_500), true);
  assert.equal(granted({ tabId: 3, at: 1_000 }, 4, 1_500), false, 'another tab');
  assert.equal(granted({ tabId: 3, at: 1_000 }, 3, 1_000 + GRANT_MS), false, 'too old');
  assert.equal(granted(null, 3, 1_500), false);
  const top = { tabId: 3, frameId: 0, page: false };
  assert.equal(mayCapture(null, top, true, 1_500), true, 'a double click on an image of the top frame');
  assert.equal(mayCapture(null, { ...top, frameId: 2 }, true, 1_500), false, 'a frame below the top reads no image');
  assert.equal(mayCapture(null, { ...top, page: true }, true, 1_500), false, 'an extension page');
  assert.equal(mayCapture(null, top, false, 1_500), false, 'with no click, Alt+M or the menu must come first');
});

test('Test 39: the background takes the sender\'s frame and window, caps the images read, and forgets the text of images only on a real sign-out', async () => {
  const intents: Array<[Sender, boolean]> = [];
  const reads: OcrTarget[][] = [];
  const captures: boolean[] = [];
  let forgot = 0;
  let linesForgot = 0;
  let forgotPayer = 0;
  let status = 'leftovers';
  const pruned: Array<PageKey[] | 'all'> = [];
  let change: (notice: { pages: PageKey[] | 'all' }) => void = () => {};
  const meng = {
    onChange: (listener: typeof change) => { change = listener; },
    pageMarks: async () => ({ pageKey: 'https://story.example/a.html', ignoredBy: [], marks: [{ lookupId: 'l1' }] }),
    account: { signOut: async () => ({ status }) },
  } as never;
  const hub = createHub(meng, {
    tabIds: async () => [], toTab: () => {}, toPages: () => {}, openPanel: () => {}, openOptions: () => {}, savePin: async () => {}, countMTip: async () => {}, countOcrTip: async () => {}, saveVideo: async () => {}, update: () => {},
    logError: async () => {}, openReport: async () => {}, openQuick: () => {}, relay: async () => undefined,
    ocr: { intend: (sender, panel) => { intents.push([sender, panel]); }, capture: async (_sender, click) => { captures.push(click === true); }, read: async (_sender, _width, targets) => { reads.push(targets); return []; } },
    keepOcr: async () => {}, ocrLayers: async () => ({}), forgetOcr: async () => { forgot++; }, translations: async () => ({ lines: {}, own: false }), keepTranslation: async () => {}, forgetTranslations: async () => { linesForgot++; }, signingOut: async () => false, setSigningOut: async () => {}, payer: { paid: async () => NO_PAYER, next: async () => NO_PAYER, forget: async () => { forgotPayer++; } },
    news: async (change) => change(NO_NEWS, 0), panelOpen: async () => false, showNews: async () => {},
    pruneOcr: async (pages, alive) => {
      pruned.push(pages);
      if (pages !== 'all') assert.deepEqual(await alive(pages[0]!), ['l1']);
    },
  }, async () => ({ snapToWord: true, hoverLookup: false, dot: {}, locale: 'vi', pinned: 'explanation', mTipsLeft: 5, pdfHintsLeft: 3, ocrTipsLeft: 3, video: { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true } }));
  const ours = { id: 'meng', root: 'chrome-extension://meng/' };
  const frame = senderOf({ id: 'meng', frameId: 7, tab: { id: 3, windowId: 9 }, url: 'https://story.example/a.html' }, ours);
  assert.deepEqual(frame, { tabId: 3, page: false, frameId: 7, windowId: 9, tab: null });
  const send = (message: unknown, sender: Sender) => new Promise<Reply<unknown> | undefined>((resolve) => {
    if (!hub.message(message, sender, resolve)) setTimeout(() => resolve(undefined), 0);
  });
  await send({ type: 'alt_intent', panel: true }, frame);
  assert.deepEqual(intents, [[frame, true]]);
  await send({ type: 'ocr_capture' }, frame);
  await send({ type: 'ocr_capture', by: 'click' }, frame);
  await send({ type: 'ocr_capture', by: 'anything' }, frame);
  assert.deepEqual(captures, [false, true, false], 'only `by: click` asks for a picture of a double click');
  const many = Array.from({ length: 20 }, (_, at) => ({ x: at, y: 0, width: 100, height: 50 }));
  assert.deepEqual(await send({ type: 'ocr_read', width: 1200, targets: many }, frame), { ok: true, value: [] });
  assert.equal(reads[0]!.length, OCR_TARGETS);
  const panel = senderOf({ id: 'meng', url: 'chrome-extension://meng/options.html' }, ours);
  await send({ type: 'call', method: 'account.signOut', args: [] }, panel);
  assert.equal(linesForgot, 0);
  assert.equal(forgot, 0, 'a sign-out that stops on leftovers keeps them');
  status = 'signed_out';
  await send({ type: 'call', method: 'account.signOut', args: [] }, panel);
  assert.equal(linesForgot, 1, 'the AI\'s translations of video sentences go too');
  assert.deepEqual([forgot, forgotPayer], [1, 1]);
  change({ pages: ['https://story.example/a.html' as PageKey] });
  await send({ type: 'ocr_layers', page: 'https://story.example/b.html' }, frame);
  assert.deepEqual(pruned, ['all', ['https://story.example/a.html'], ['https://story.example/b.html']], 'on start, on a change of marks, and before a page reads its kept text');
});

test('Test 39: a word picked in an image leaves out the punctuation Tesseract read around it', () => {
  const cut = (text: string) => text.slice(lettersOf(text).start, lettersOf(text).end);
  assert.equal(cut('steps,'), 'steps');
  assert.equal(cut('(today.'), 'today');
  assert.equal(cut("don't"), "don't");
  assert.equal(cut('“Hello!”'), 'Hello');
  assert.equal(cut('2025.'), '2025');
  assert.equal(cut('—'), '—', 'a word with no letter keeps its text');
});

test('Test 39: an image read in part keeps the text of the part off screen when its rest is read, and shows when its rest is worth reading', () => {
  assert.deepEqual(seenOf({ y: -100, height: 400 }, 800), [0.25, 1], 'its top a quarter above the window');
  assert.deepEqual(seenOf({ y: 600, height: 400 }, 800), [0, 0.5], 'its bottom half below the window');
  assert.equal(partial([0, 1]), false);
  assert.equal(partial([0.25, 1]), true);
  assert.equal(unseen([0.25, 1], [0, 1]), 0.25, 'its top now shows: the dot sits at the edge of the part read');
  assert.equal(unseen([0, 0.5], [0.1, 1]), 0.5);
  assert.equal(unseen([0, 0.5], [0, 0.55]), null, 'a sliver more is not worth a dot');
  assert.deepEqual(joined([0.25, 1], [0, 0.6]), [0, 1]);
  const box = (top: number): [number, number, number, number] => [0.1, top, 0.2, 0.04];
  const line = (text: string, top: number) => [{ box: box(top), words: [{ text, box: box(top) }] }];
  const before = [line('Measure', 0.8)];
  const after = [line('Legacy', 0.1), line('Measure', 0.8)];
  assert.deepEqual(mergeRead(before, after, [0, 1]).map((lines) => lines[0]!.words[0]!.text), ['Legacy', 'Measure'], 'the new read replaces the part it covers');
  assert.deepEqual(mergeRead(before, [line('Legacy', 0.1)], [0, 0.5]).map((lines) => lines[0]!.words[0]!.text), ['Legacy', 'Measure'], 'the part not read again stays, in order down the image');
});

test('Test 39: an Alt+M with no word from the page opens the side panel and asks the top frame to answer, and a late word from it is not acted on twice', () => {
  const sent: Array<{ tabId: number; message: unknown; frameId: number | undefined }> = [];
  const opened: number[] = [];
  const saved = (globalThis as { chrome?: unknown }).chrome;
  (globalThis as { chrome?: unknown }).chrome = {
    sidePanel: { open: ({ tabId }: { tabId: number }) => { opened.push(tabId); return Promise.resolve(); } },
    tabs: { sendMessage: (tabId: number, message: unknown, options?: { frameId?: number }) => { sent.push({ tabId, message, frameId: options?.frameId }); return Promise.resolve(); } },
    runtime: { sendMessage: () => Promise.resolve() },
  };
  try {
    const ocr = createOcr();
    const top = { tabId: 3, frameId: 0, windowId: 1, page: false, tab: null } as Sender;
    ocr.command(3);
    assert.deepEqual(opened, [3]);
    assert.deepEqual(sent, [{ tabId: 3, message: { type: 'alt_m', tabId: 3, blind: true }, frameId: 0 }], 'the top frame answers from where the pointer rests');
    ocr.intend(top, false);
    assert.equal(sent.length, 1, 'the top frame was asked already');
    ocr.command(3);
    ocr.intend({ ...top, frameId: 4 }, false);
    assert.deepEqual(sent.at(-1), { tabId: 3, message: { type: 'alt_m', tabId: 3 }, frameId: 4 }, 'a frame below the top with a selection still gets its Alt+M');
    ocr.intend(top, false);
    const before = sent.length;
    ocr.command(3);
    assert.equal(opened.length, 2, 'an Alt+M the page spoke for in time opens no side panel');
    assert.deepEqual(sent.slice(before), [{ tabId: 3, message: { type: 'alt_m', tabId: 3 }, frameId: 0 }]);
  } finally {
    (globalThis as { chrome?: unknown }).chrome = saved;
  }
});

test('Test 39: a reader document left from before the service worker stopped is used once it connects again, and replaced when it does not', async () => {
  const made: string[] = [];
  const saved = (globalThis as { chrome?: unknown }).chrome;
  const fakePort = () => {
    const listeners: Array<(message: unknown) => void> = [];
    return {
      posted: [] as Array<{ id: number }>,
      onMessage: { addListener: (listener: (message: unknown) => void) => listeners.push(listener) },
      onDisconnect: { addListener: () => {} },
      postMessage(message: { id: number }) {
        this.posted.push(message);
        queueMicrotask(() => { for (const listener of listeners) listener({ id: message.id, read: [] }); });
      },
    };
  };
  let ocr: ReturnType<typeof createOcr>;
  let reconnects = true;
  (globalThis as { chrome?: unknown }).chrome = {
    offscreen: {
      Reason: { WORKERS: 'WORKERS' },
      hasDocument: async () => true,
      closeDocument: async () => { made.push('closed'); },
      createDocument: async () => {
        made.push('created');
        setTimeout(() => ocr.connect(fakePort() as unknown as chrome.runtime.Port), 0);
      },
    },
    tabs: { get: async () => ({ active: true, windowId: 1 }), captureVisibleTab: async () => 'data:image/png;base64,' },
  };
  try {
    const top = { tabId: 3, frameId: 0, windowId: 1, page: false, tab: null } as Sender;
    ocr = createOcr();
    setTimeout(() => { if (reconnects) ocr.connect(fakePort() as unknown as chrome.runtime.Port); }, 10);
    ocr.menu(3);
    await ocr.capture(top);
    assert.deepEqual(await ocr.read(top, 1200, [{ x: 0, y: 0, width: 100, height: 50 }]), []);
    assert.deepEqual(made, [], 'the document that connected again is used');
    reconnects = false;
    ocr = createOcr();
    ocr.menu(3);
    await ocr.capture(top);
    assert.deepEqual(await ocr.read(top, 1200, [{ x: 0, y: 0, width: 100, height: 50 }]), []);
    assert.deepEqual(made, ['closed', 'created'], `one silent past ${CONNECT_MS} ms is replaced`);
  } finally {
    (globalThis as { chrome?: unknown }).chrome = saved;
  }
});

test('Test 39: a read left with only a few stray fragments, once the page\'s own text is dropped, counts as nothing read', () => {
  const of = (...lines: string[][]): OcrText => [lines.map((words) => ({ box: [0, 0, 1, 0.1] as OcrBox, words: words.map((text) => ({ text, box: [0, 0, 0.1, 0.1] as OcrBox })) }))];
  assert.equal(fragmentsOnly(of(['R'])), true, 'a frame of people, the chapter title of the player\'s bar dropped');
  assert.equal(fragmentsOnly(of(['A', 'Il'])), true, 'surely read or not, a fragment is no text');
  assert.equal(fragmentsOnly(of(['R', 'Il', 'ok', 'at'])), false, `more than ${FRAGMENTS.words} words is text`);
  assert.equal(fragmentsOnly(of(['WORK', 'PER', 'DAY'])), false, `a word of more than ${FRAGMENTS.letters} letters is text`);
  assert.equal(fragmentsOnly(of(['I', 'did', 'a', 'TED', 'Talk', 'once'])), false);
  assert.equal(fragmentsOnly([]), false, 'nothing is already nothing');
});

test('Test 39: what a page lays over an image, a glass, a zoom icon or a full screen layer, does not hide the image from Alt+M', () => {
  const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const image = { media: true, box: box(30, 100, 720, 200) };
  assert.equal(laidOver({ media: false, box: box(30, 100, 720, 200) }, image), true, 'a magnifier drawn as the background of a layer over the whole image');
  assert.equal(laidOver({ media: true, box: box(30, 100, 64, 64) }, image), true, 'a zoom icon in its corner');
  assert.equal(laidOver({ media: true, box: box(100, 120, 400, 150) }, image), false, 'an image as big as a third of it is a picture of its own');
  assert.equal(laidOver({ media: true, box: box(700, 280, 64, 64) }, image), false, 'an icon that stands mostly outside it');
  assert.equal(laidOver({ media: true, box: box(30, 100, 64, 64) }, { media: false, box: box(0, 0, 1200, 3000) }), false,
    'a small image on a section with a background pattern stays the image the reader points at');
});
