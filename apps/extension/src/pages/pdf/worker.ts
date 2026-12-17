import * as pdfjs from 'pdfjs-dist';

/** Constraint 17. The extension does not take over Chrome's PDF viewer, and this viewer never fetches a file itself (Constraint 19). */
pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdf.worker.min.mjs');

let shared: pdfjs.PDFWorker | null = null;
/** The one pdf.js worker of the page, for the file the viewer shows and for the copies `save.ts` reads apart from it. A task opened without a worker
 *  starts its own and stops it when destroyed, and each start loads and compiles the 1.3 MB worker script: reading a file's fingerprint before showing it
 *  delayed the first page by about 140 ms. A task given this worker leaves it running when destroyed. */
export const pdfWorker = (): pdfjs.PDFWorker => (shared ??= new pdfjs.PDFWorker({ verbosity: pdfjs.VerbosityLevel.ERRORS }));
