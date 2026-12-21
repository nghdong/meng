import type { PDFPageProxy } from 'pdfjs-dist';
import type { Worker } from 'tesseract.js';
import type { ReadBlock } from '../ocr-read.ts';
import type { PageScan, ShareBox } from './scan-text.ts';
import { flatten, scanOf, turnBox, turnOf } from './scan-text.ts';

/** Reads the words in the pictures of a PDF page, in the viewer itself: the viewer draws the page, so it needs no picture of the tab and no permission.
 *  Tesseract, its WebAssembly core and the English model ship inside the extension (`ocr/`, as for images on the web), so no picture leaves the device.
 *  The worker starts with the first page to read and stops after a minute with nothing to read, giving back its memory. */

const IDLE_MS = 60_000;
/** A crop is drawn so its longer side has about this many pixels, between 1× and 4× the page's own size: Tesseract reads small print better enlarged. */
const LONG_SIDE = 2000;
const MAX_SCALE = 4;
const at = (file: string): string => chrome.runtime.getURL(`ocr/${file}`);

export interface Scanner { read(page: PDFPageProxy, crops: readonly ShareBox[]): Promise<PageScan>; stop(): void }

export function createScanner(): Scanner {
  let worker: Promise<Worker> | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  const reader = (): Promise<Worker> => (worker ??= import('tesseract.js').then(async ({ PSM, createWorker }) => {
    const made = await createWorker('eng', 1, {
      workerPath: at('worker.min.js'), corePath: at('tesseract-core-simd-lstm.js'), langPath: chrome.runtime.getURL('ocr'),
      workerBlobURL: false, gzip: true, cacheMethod: 'none',
    });
    // Automatic layout finds the columns and blocks of a page first, as for images on the web (`pages/ocr.ts`).
    await made.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
    return made;
  }));
  const stop = (): void => {
    if (idle !== null) clearTimeout(idle);
    idle = null;
    const closing = worker;
    worker = null;
    void closing?.then((one) => one.terminate()).catch(() => {});
  };
  return {
    async read(page, crops) {
      if (idle !== null) clearTimeout(idle);
      try {
        const tesseract = await reader();
        const lines: PageScan['lines'] = [];
        // The page is read upright, turned by its `/Rotate` as a reader shows it: a scan stored sideways reads as nothing. `layScan` turns the words back.
        const turn = turnOf(page.rotate);
        for (const unturned of crops) {
          const crop = turnBox(unturned, turn);
          const base = page.getViewport({ scale: 1, rotation: turn });
          const longest = Math.max(crop[2] * base.width, crop[3] * base.height);
          if (longest <= 0) continue;
          const scale = Math.min(MAX_SCALE, Math.max(1, LONG_SIDE / longest));
          const viewport = page.getViewport({ scale, rotation: turn });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(crop[2] * viewport.width));
          canvas.height = Math.max(1, Math.round(crop[3] * viewport.height));
          await page.render({ canvas, viewport, transform: [1, 0, 0, 1, -crop[0] * viewport.width, -crop[1] * viewport.height], background: 'white' }).promise;
          const context = canvas.getContext('2d', { willReadFrequently: true })!;
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
          flatten(pixels.data, canvas.width, canvas.height);
          context.putImageData(pixels, 0, 0);
          const { data } = await tesseract.recognize(canvas, {}, { text: false, blocks: true });
          lines.push(...scanOf((data.blocks ?? []) as unknown as ReadBlock[], crop, canvas.width, canvas.height));
          canvas.width = 0;
          canvas.height = 0;
        }
        return turn === 0 ? { lines } : { lines, turn };
      } finally {
        idle = setTimeout(stop, IDLE_MS);
      }
    },
    stop,
  };
}
