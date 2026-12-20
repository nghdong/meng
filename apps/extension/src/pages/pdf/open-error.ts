/** The reader closed the password prompt: no failure to show, the viewer goes back to what it showed before. */
export const OPEN_CANCELLED = 'viewer_pdf_cancelled';
/** What the viewer says when pdf.js cannot open a file. pdf.js speaks English, so its message is never shown: each failure becomes a code of the catalog
 *  (`error.viewer_pdf_*`), except `OPEN_CANCELLED`, which says nothing. `cancelled`: the reader closed the password prompt. */
export function openErrorOf(thrown: unknown, cancelled: boolean): { code: string } {
  if (cancelled) return { code: OPEN_CANCELLED };
  const name = typeof thrown === 'object' && thrown !== null && 'name' in thrown ? thrown.name : null;
  if (name === 'PasswordException') return { code: 'viewer_pdf_locked' };
  if (name === 'InvalidPDFException') return { code: 'viewer_pdf_invalid' };
  return { code: 'viewer_pdf_unreadable' };
}
