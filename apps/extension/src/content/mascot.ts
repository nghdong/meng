/** A pose of the chim Lạc, drawn inline in one of Meng's closed shadow roots. The style blocks of the mascot files go to the shadow root's own sheet (`css`), so
 *  neither the page's CSP on inline styles nor its own rules reach them. Drawn inline, the files' media queries would read the page's width: the `data-size="m"`
 *  rules give the outline the weight a bird of about 56 pixels needs. */
export function mascotOf(source: string, size: number): { svg: SVGElement; css: string } {
  const parsed = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement as unknown as SVGElement;
  const css = [...parsed.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n');
  for (const extra of parsed.querySelectorAll('style, metadata, title')) extra.remove();
  parsed.removeAttribute('role');
  parsed.removeAttribute('aria-label');
  parsed.setAttribute('aria-hidden', 'true');
  parsed.setAttribute('data-size', 'm');
  parsed.setAttribute('width', String(size));
  parsed.setAttribute('height', String(size));
  return { svg: parsed, css };
}
