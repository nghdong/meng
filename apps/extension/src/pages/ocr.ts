import type { Worker } from 'tesseract.js';
import { PSM, createWorker } from 'tesseract.js';
import type { OcrTarget, OcrText } from '../protocol.ts';
import type { ReadBlock } from './ocr-read.ts';
import { cropOf, ocrTextOf } from './ocr-read.ts';

/** The offscreen document that reads text in images. Tesseract, its worker, its WebAssembly core and the English model all ship inside the extension
 *  (`ocr/`), so nothing is fetched and no picture leaves the device. */
const OCR_IDLE_MS = 60_000;
const at = (file: string): string => chrome.runtime.getURL(`ocr/${file}`);
let worker: Promise<Worker> | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
let resting = false;
/** The background drops its end of the port each time Chrome stops its service worker, about 30 s after its last event, while this document lives on. So the
 *  document connects again at once, which starts the service worker again: it would otherwise wait for a port that never comes, and every read after it would hang. */
let port = connect();
function connect(): chrome.runtime.Port {
  const made = chrome.runtime.connect({ name: 'ocr' });
  made.onMessage.addListener(onRead);
  made.onDisconnect.addListener(() => {
    if (port !== made) return;
    port = connect();
    // Idle while nobody listened: the background closes this document only once it hears so.
    if (resting) post({ type: 'idle' });
  });
  return made;
}
const post = (message: unknown): void => {
  try {
    port.postMessage(message);
  } catch {}
};

/** Tesseract's library starts in single-block mode, which reads a slide or a page of columns as one block: a line ran across all the columns, and a headline
 *  outside the block was lost. Automatic layout finds the columns and blocks first, as Tesseract's own command line does. */
const reader = (): Promise<Worker> => (worker ??= createWorker('eng', 1, {
  workerPath: at('worker.min.js'), corePath: at('tesseract-core-simd-lstm.js'), langPath: chrome.runtime.getURL('ocr'),
  workerBlobURL: false, gzip: true, cacheMethod: 'none',
}).then(async (made) => {
  await made.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
  return made;
}));

const pictureOf = async (image: string): Promise<ImageBitmap> => createImageBitmap(await (await fetch(image)).blob());
async function readAll(image: string, width: number, targets: OcrTarget[]): Promise<OcrText[]> {
  const picture = await pictureOf(image);
  const scale = picture.width / width;
  const tesseract = await reader();
  const texts: OcrText[] = [];
  for (const target of targets) {
    const crop = cropOf(target, scale, picture);
    if (crop === null) {
      texts.push([]);
      continue;
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(crop.width * crop.zoom);
    canvas.height = Math.round(crop.height * crop.zoom);
    const context = canvas.getContext('2d')!;
    context.imageSmoothingQuality = 'high';
    context.drawImage(picture, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
    const { data } = await tesseract.recognize(canvas, {}, { text: false, blocks: true });
    texts.push(ocrTextOf((data.blocks ?? []) as unknown as ReadBlock[], crop));
  }
  picture.close();
  return texts;
}

let queue: Promise<unknown> = Promise.resolve();
function onRead(message: { id: number; image: string; width: number; targets: OcrTarget[] }): void {
  if (idle !== null) clearTimeout(idle);
  resting = false;
  queue = queue.then(() => readAll(message.image, message.width, message.targets)).then(
    (text) => post({ id: message.id, text }),
    (error: unknown) => post({ id: message.id, error: error instanceof Error ? error.message : String(error) }),
  ).finally(() => {
    if (idle !== null) clearTimeout(idle);
    idle = setTimeout(() => {
      const closing = worker;
      worker = null;
      void closing?.then((one) => one.terminate()).catch(() => {});
      resting = true;
      post({ type: 'idle' });
    }, OCR_IDLE_MS);
  });
}
