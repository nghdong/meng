import type { IconNode } from 'lucide';
import { BookOpen, Check, ChevronRight, Hourglass, Languages, Lightbulb, PanelRight, Pin, RotateCcw, RotateCw, SkipBack, SkipForward, Sparkles, Trash, TriangleAlert, X } from 'lucide';

/** Every Lucide icon in Meng's product: 2px strokes, 16px inside a control, 20px on its own, in the colour of the text beside it. */
export const ICON = { stroke: 2, size: 16, large: 20 } as const;

const SVG = 'http://www.w3.org/2000/svg';

/** A Lucide icon as plain DOM, for the content script, which has no React. `className` lands on the `<svg>`. */
export function iconSvg(node: IconNode, options: { size?: number; label?: string; className?: string } = {}): SVGSVGElement {
  const size = String(options.size ?? ICON.size);
  const svg = document.createElementNS(SVG, 'svg');
  const attrs: Record<string, string> = {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': String(ICON.stroke), 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  };
  for (const [name, value] of Object.entries(attrs)) svg.setAttribute(name, value);
  if (options.className !== undefined) svg.setAttribute('class', options.className);
  if (options.label === undefined) svg.setAttribute('aria-hidden', 'true');
  else {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', options.label);
  }
  for (const [tag, childAttrs] of node) {
    const child = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(childAttrs)) if (value !== undefined) child.setAttribute(name, String(value));
    svg.append(child);
  }
  return svg;
}

/** The one AI icon of Meng, Lucide's sparkles, always in the colour of the text beside it: an outline asks the AI, a solid star marks what the AI wrote. Its
 *  parts are named so that the big star, the plus and the small circle can move on their own. */
export const AI_WAIT_NODE: IconNode = /* @__PURE__ */ Sparkles.map(([tag, attrs], at) => [tag, { ...attrs, class: at === 0 ? 'big' : at === 3 ? 'tw2' : 'tw1' }]);
/** What makes its star solid, after the selector of its holder. The line is thinner than an icon's, so that the points stay sharp. */
export const AI_SOLID = ':is(.big, .tw2) { fill: currentColor; stroke-width: 1.2; }';

/** The one sign for "the AI is answering", on the popup, the side panel, the PDF viewer and under a video's subtitles: the big star grows and shrinks, the two
 *  small parts bloom in turn, 1.6 s a round. It stands still when the person asks for reduced motion. */
export const AI_WAIT_CSS = `
.meng-ai { display: inline-grid; flex: none; vertical-align: -3px; color: inherit; }
.meng-ai svg { overflow: visible; }
.meng-ai :is(.big, .tw1, .tw2) { transform-box: fill-box; transform-origin: center; }
.meng-ai ${AI_SOLID}
@keyframes meng-ai-grow { 0%, 100% { scale: .6; } 55% { scale: 1; } }
@keyframes meng-ai-pop { 0%, 100% { scale: 0; opacity: 0; } 45% { scale: 1.15; opacity: 1; } 60% { scale: 1; opacity: 1; } 85% { scale: 0; opacity: 0; } }
@media (prefers-reduced-motion: no-preference) {
  .meng-ai .big { animation: meng-ai-grow 1.6s -.9s ease-in-out infinite; }
  .meng-ai .tw1 { animation: meng-ai-pop 1.6s -.75s ease-out infinite; }
  .meng-ai .tw2 { animation: meng-ai-pop 1.6s -1.55s ease-out infinite; }
}
`;

/** The AI wait sign as plain DOM. Pair it with `AI_WAIT_CSS` in the same shadow root. */
export function aiWait(size: number = ICON.size): HTMLElement {
  const holder = document.createElement('span');
  holder.className = 'meng-ai';
  holder.dataset.mengAi = '';
  holder.append(iconSvg(AI_WAIT_NODE, { size }));
  return holder;
}

/** Lucide's key as the mockup draws it, the ring at the bottom left, so the dot at the top right does not cover the ring. Lucide 1.x mirrored it. */
const KEY: IconNode = [
  ['path', { d: 'm15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4' }],
  ['path', { d: 'm21 2-9.6 9.6' }],
  ['circle', { cx: '7.5', cy: '15.5', r: '5.5' }],
];
/** The Lucide icons the content script draws on a page: the sign of the AI's meaning, the popup's tabs, its three actions, the pin, the backup key and the two kinds of notice.
 *  Made in a call marked pure, so a bundle that draws none of them (`youtube.js`) does not carry them. */
export const PAGE_ICONS = /* @__PURE__ */ (() => ({
  ai: AI_WAIT_NODE,
  explanation: Lightbulb, translation: Languages, dictionary: BookOpen, pin: Pin,
  details: PanelRight, again: RotateCw, discard: Trash, key: KEY, limit: Hourglass, error: TriangleAlert, check: Check,
  next: ChevronRight, close: X,
}) as const satisfies Record<string, IconNode>)();
/** The three small buttons over Meng's subtitles on a video. Apart from `PAGE_ICONS`, so the content script of every other page does not carry them. */
export const VIDEO_ICONS = { previous: SkipBack, replay: RotateCcw, next: SkipForward } as const satisfies Record<string, IconNode>;
