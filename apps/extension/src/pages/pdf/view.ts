/** How a file was last shown, kept on this device under its fingerprint (`viewKey`), so it opens again where the reader left it:
 *  the page of each pane, whether the view was split, and the share of the width the first pane took. */
export interface PdfView { split: boolean; ratio: number; pages: [number, number] }
export const DEFAULT_VIEW: PdfView = { split: false, ratio: 0.5, pages: [1, 1] };
export const viewKey = (fingerprint: string): string => `pdfView:${fingerprint}`;

const pageOf = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : 1);
/** A value it cannot read falls back to the default, and the ratio stays between 0.2 and 0.8 so neither pane disappears. */
export function viewOf(stored: unknown): PdfView {
  if (typeof stored !== 'object' || stored === null) return DEFAULT_VIEW;
  const { split, ratio, pages } = stored as Record<string, unknown>;
  const list = Array.isArray(pages) ? pages : [];
  return {
    split: split === true,
    ratio: typeof ratio === 'number' && Number.isFinite(ratio) ? clampRatio(ratio) : DEFAULT_VIEW.ratio,
    pages: [pageOf(list[0]), pageOf(list[1])],
  };
}
export const clampRatio = (ratio: number): number => Math.min(0.8, Math.max(0.2, ratio));
