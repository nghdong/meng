import type { PDFDocumentProxy } from 'pdfjs-dist';

type OutlineItem = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number];
/** One entry of the outline, flattened, with the page its destination points to (`null` when it cannot be resolved). */
export interface Chapter { title: string; depth: number; page: number | null; dest: string | unknown[] | null; url: string | null }

const MAX_CHAPTERS = 2000;

async function pageOf(pdf: PDFDocumentProxy, dest: string | unknown[] | null): Promise<number | null> {
  try {
    const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    const target = explicit?.[0];
    if (typeof target === 'number') return target + 1;
    if (typeof target === 'object' && target !== null && 'num' in target && 'gen' in target) return (await pdf.getPageIndex(target as { num: number; gen: number })) + 1;
  } catch {
    return null;
  }
  return null;
}

/** The outline in reading order, each entry with its page, so the sidebar can show page numbers and the dock the current chapter. */
export async function chaptersOf(pdf: PDFDocumentProxy): Promise<Chapter[]> {
  const outline = await pdf.getOutline().catch(() => null);
  const flat: { item: OutlineItem; depth: number }[] = [];
  const walk = (items: readonly OutlineItem[], depth: number) => {
    for (const item of items) {
      if (flat.length >= MAX_CHAPTERS) return;
      flat.push({ item, depth });
      walk(item.items, depth + 1);
    }
  };
  walk(outline ?? [], 0);
  return Promise.all(flat.map(async ({ item, depth }) => ({ title: item.title, depth, page: await pageOf(pdf, item.dest), dest: item.dest, url: item.url })));
}

/** The chapter a page belongs to: the entry with the highest page not past it; of entries on the same page, the last one in the outline. */
export function chapterAt(chapters: readonly Chapter[], page: number): Chapter | null {
  let found: Chapter | null = null;
  for (const chapter of chapters) {
    if (chapter.page === null || chapter.page > page) continue;
    if (found === null || chapter.page >= found.page!) found = chapter;
  }
  return found;
}
