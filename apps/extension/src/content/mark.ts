import markSvg from '@meng/ui/assets/logos/meng-mark-small.svg?raw';

/** Meng's mark at the foot of the lookup card, beside what is new: a lighter copy of the logo's mark, drawn small. */
let mark: SVGElement | null = null;
export const markOf = (): SVGElement => {
  if (mark === null) {
    mark = new DOMParser().parseFromString(markSvg, 'image/svg+xml').documentElement as unknown as SVGElement;
    for (const extra of mark.querySelectorAll('metadata, title, style')) extra.remove();
    mark.removeAttribute('role');
    mark.removeAttribute('aria-label');
    mark.setAttribute('aria-hidden', 'true');
  }
  return mark.cloneNode(true) as SVGElement;
};
