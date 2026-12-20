import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Translate } from '@meng/ui/i18n';
import type { NoteColor, PdfNote } from './notes.ts';
import { NotesList } from './notes-ui.tsx';
import { SWATCHES } from './notes.ts';
import type { SaveWay } from './chrome.tsx';
import type { Chapter } from './outline.ts';
import { Seg } from './seg.tsx';

const THUMB_WIDTH = 112;

/** Thumbnails render one at a time, so a long file does not flood the worker while the pages in view render. */
let queue: Promise<void> = Promise.resolve();
function Thumbnail({ pdf, number, ratio, current, colors, onPick, t }: {
  pdf: PDFDocumentProxy; number: number; ratio: number; current: boolean; colors: readonly NoteColor[]; onPick: (page: number) => void; t: Translate;
}) {
  const box = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (element === null || drawn) return;
    let cancelled = false;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen.disconnect();
      queue = queue.then(async () => {
        if (cancelled || canvas.current === null) return;
        const page = await pdf.getPage(number);
        const viewport = page.getViewport({ scale: (THUMB_WIDTH * devicePixelRatio) / page.getViewport({ scale: 1 }).width });
        canvas.current.width = viewport.width;
        canvas.current.height = viewport.height;
        await page.render({ canvas: canvas.current, viewport }).promise;
        if (!cancelled) setDrawn(true);
      }).catch(() => {});
    }, { rootMargin: '200px' });
    seen.observe(element);
    return () => {
      cancelled = true;
      seen.disconnect();
    };
  }, [pdf, number, drawn]);
  useEffect(() => {
    if (current) box.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  return (
    <button ref={box} type="button" onClick={() => onPick(number)} aria-current={current ? 'page' : undefined} aria-label={t('viewer.pageOf', { page: number })}
      className="group flex flex-col items-center gap-1.5 rounded-lg p-0.5 text-xs font-medium text-ink-muted tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring" data-meng-thumb={number}>
      <span className="relative block">
        <canvas ref={canvas} className={`block bg-white ring-1 ring-hair ${current ? 'outline-3 outline-yellow' : 'group-hover:ring-ink-muted'}`}
          style={{ width: THUMB_WIDTH, height: THUMB_WIDTH * ratio }} />
        {colors.length > 0 && (
          <span className="absolute top-1.5 right-1.5 flex gap-0.5" data-meng-thumb-notes>
            {colors.map((color) => <span key={color} className="size-2.5 rounded-full border border-ink/35" style={{ background: SWATCHES[color] }} />)}
          </span>
        )}
      </span>
      <span className={current ? 'rounded-full bg-ink px-2 text-white' : ''}>{number}</span>
    </button>
  );
}

function Contents({ chapters, here, onPick }: { chapters: readonly Chapter[]; here: Chapter | null; onPick: (chapter: Chapter) => void }) {
  return (
    <nav className="grid gap-0.5">
      {chapters.map((chapter, index) => {
        const current = chapter === here;
        return (
          <button key={index} type="button" onClick={() => onPick(chapter)} aria-current={current ? 'true' : undefined} style={{ paddingLeft: 10 + Math.min(chapter.depth, 4) * 16 }}
            className={`flex min-h-9 w-full items-baseline gap-2 rounded-lg py-2 pr-2.5 text-left text-sm outline-none hover:bg-sunk focus-visible:ring-2 focus-visible:ring-ring ${chapter.depth === 0 ? 'font-medium text-ink' : 'text-ink-soft'} ${current ? 'bg-cream shadow-[inset_3px_0_0_var(--yellow)] hover:bg-cream' : ''}`}>
            <span className="min-w-0 flex-1">{chapter.title}</span>
            {chapter.page !== null && <span className={`shrink-0 text-xs font-medium tabular-nums ${current ? 'text-ink' : 'text-ink-muted'}`}>{chapter.page}</span>}
          </button>
        );
      })}
    </nav>
  );
}

const TABS = ['outline', 'pages', 'notes'] as const;
type Tab = (typeof TABS)[number];
/** Closed until asked for. It opens on the outline, or on the pages when the file has none. */
export function Sidebar({ pdf, page, chapters, here, notes, save, onPage, onChapter, onNote, t }: {
  pdf: PDFDocumentProxy; page: number; chapters: readonly Chapter[] | null; here: Chapter | null; notes: readonly PdfNote[]; save: SaveWay;
  onPage: (page: number) => void; onChapter: (chapter: Chapter) => void; onNote: (note: PdfNote) => void; t: Translate;
}) {
  const [tab, setTab] = useState<Tab>(chapters !== null && chapters.length === 0 ? 'pages' : 'outline');
  const [ratio, setRatio] = useState(1.4);
  const empty = chapters !== null && chapters.length === 0;
  const settled = useRef(chapters !== null);
  useEffect(() => {
    if (chapters === null || settled.current) return;
    settled.current = true;
    if (chapters.length === 0) setTab('pages');
  }, [chapters]);
  useEffect(() => {
    let live = true;
    // `getPage` of a destroyed document throws at once, not through its promise, and a throw here would take the whole viewer down.
    Promise.resolve().then(() => pdf.getPage(1)).then((first) => {
      const viewport = first.getViewport({ scale: 1 });
      if (live) setRatio(viewport.height / viewport.width);
    }, () => {});
    return () => { live = false; };
  }, [pdf]);
  const colorsOf = new Map<number, NoteColor[]>();
  for (const note of notes) {
    const list = colorsOf.get(note.pageIndex + 1) ?? [];
    if (!list.includes(note.color)) list.push(note.color);
    colorsOf.set(note.pageIndex + 1, list);
  }
  return (
    <aside className="flex w-70 shrink-0 flex-col border-r border-hair bg-paper" aria-label={t('viewer.sidebar')} data-meng-sidebar={tab}>
      <div className="px-3 pt-3 pb-2.5">
        <Seg label={t('viewer.sideTabs')} value={tab} onChange={setTab} options={[
          { value: 'outline', label: t('viewer.outline') },
          { value: 'pages', label: t('viewer.thumbnails') },
          { value: 'notes', label: t('viewer.notes'), count: notes.length, hook: 'data-meng-notes-tab' },
        ]} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-0.5 pb-4">
        {tab === 'pages' ? (
          <div className="grid grid-cols-2 justify-items-center gap-x-3 gap-y-3.5 pt-1">
            {Array.from({ length: pdf.numPages }, (_, index) => (
              <Thumbnail key={index} pdf={pdf} number={index + 1} ratio={ratio} current={page === index + 1} colors={colorsOf.get(index + 1) ?? []} onPick={onPage} t={t} />
            ))}
          </div>
        ) : tab === 'notes' ? (
          <NotesList t={t} notes={notes} save={save} onPick={onNote} />
        ) : chapters === null ? null : empty ? (
          <p className="px-2 py-4 text-sm text-ink-soft">{t('viewer.noOutline')}</p>
        ) : (
          <Contents chapters={chapters} here={here} onPick={onChapter} />
        )}
      </div>
    </aside>
  );
}
