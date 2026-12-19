/** The Meng 2 palette, light only. One look for every product surface: the extension pages, the content script and the webapp. */
export const MENG_COLORS = {
  paper: '#f3eee6',
  surface: '#ffffff',
  cream: '#fdf4db',
  creamLine: '#f0dfa8',
  sunk: '#ece4d6',
  sunkHover: '#e3d9c9',
  sunkPress: '#d9cdba',
  ink: '#1f0b05',
  inkSoft: '#5c3a2a',
  inkMuted: '#6f6154',
  hair: '#e4dacb',
  hairSoft: '#eee7dc',
  fieldLine: '#958470',
  red: '#e03523',
  redDeep: '#c62a1a',
  redPress: '#a3200f',
  redSoft: '#fbe0d6',
  onRed: '#ffffff',
  yellow: '#ffd23f',
  amber: '#f0a820',
  jade: '#1d6b55',
  jadeSoft: '#d9eedf',
  night: '#2e1309',
  bronze: '#9a5b12',
} as const;

export const MENG_SHADOWS = {
  float: '0 1px 2px rgba(31,11,5,.06), 0 8px 24px rgba(31,11,5,.12)',
  dialog: '0 2px 6px rgba(31,11,5,.08), 0 18px 44px rgba(31,11,5,.20)',
  bubble: '0 1px 2px rgba(31,11,5,.18), 0 4px 10px rgba(31,11,5,.18)',
} as const;

/** `background` tints the text under the line, for the place the pointer is on. */
type Line = { color: string; style: 'wavy' | 'solid' | 'dotted'; thickness: string; background?: string };

/** The popup sits on someone else's page, mostly white: warm beige lines and fills read as an ivory film there, so its greys are neutral (Đông, 15/12/2026). Meng's red stays the one accent. */
export const PAGE_GREYS = {
  ink: '#141416',
  inkSoft: '#4a4a52',
  inkMuted: '#6b6b73',
  sunk: '#f0f0f2',
  sunkHover: '#e6e6e9',
  hover: '#f6f6f7',
  line: '#e1e1e5',
  lineSoft: '#ececef',
  quiet: '#f4f4f6',
  redSoft: '#fdecea',
  redAlert: '#b42318',
  jadeSoft: '#e3f2ea',
} as const;

/** What the content script draws on someone else's page: the popup, the M button and the underline. */
export interface PageStyle {
  /** Generic families only, since a page's `@font-face` can redefine any named family, even in a shadow root. */
  font: string;
  /** The word looked up, at the head of the card. Generic families only, as for `font`. */
  headwordFont: string;
  radius: string;
  controlRadius: string;
  background: string;
  foreground: string;
  muted: string;
  mutedHover: string;
  mutedForeground: string;
  /** Captions and parts of speech, a step quieter than `mutedForeground`. */
  faintForeground: string;
  /** The hover fill of a tab that is not shown. */
  hover: string;
  primary: string;
  primaryHover: string;
  primaryForeground: string;
  border: string;
  divider: string;
  error: string;
  /** A notice for a limit (out of lookups, signed out): not something broken. */
  limitBackground: string;
  /** A notice for an error (a key, the network, the server). */
  errorBackground: string;
  /** A notice that something worked (signed in), its text and its background. */
  success: string;
  successBackground: string;
  tooltipBackground: string;
  /** The filled pin and the line under the open tab. */
  accent: string;
  /** The dot on the backup key icon. */
  warning: string;
  shadow: string;
  /** What shows through the card: frosted inside a video player, as YouTube's own menus are. */
  backdrop: string;
  bubbleShadow: string;
  /** A looked-up place at rest: a faint line that stays out of the way while reading. */
  mark: Line;
  pending: Line;
  /** The same place while the pointer is on it or its card is open: Meng's wavy red, or the bronze dots of a lookup kept only on this device. */
  markHot: Line;
  pendingHot: Line;
  focusRing: string;
  /** The background of the place the side panel points at. */
  focusBackground: string;
}

export const PAGE_STYLE: PageStyle = {
  font: 'system-ui, sans-serif',
  headwordFont: 'ui-serif, serif',
  radius: '12px',
  controlRadius: '8px',
  background: MENG_COLORS.surface,
  foreground: PAGE_GREYS.ink,
  muted: PAGE_GREYS.sunk,
  mutedHover: PAGE_GREYS.sunkHover,
  mutedForeground: PAGE_GREYS.inkSoft,
  faintForeground: PAGE_GREYS.inkMuted,
  hover: PAGE_GREYS.hover,
  primary: MENG_COLORS.redDeep,
  primaryHover: MENG_COLORS.redPress,
  primaryForeground: MENG_COLORS.onRed,
  border: PAGE_GREYS.line,
  divider: PAGE_GREYS.lineSoft,
  error: PAGE_GREYS.redAlert,
  limitBackground: PAGE_GREYS.quiet,
  errorBackground: PAGE_GREYS.redSoft,
  success: MENG_COLORS.jade,
  successBackground: PAGE_GREYS.jadeSoft,
  tooltipBackground: PAGE_GREYS.ink,
  accent: MENG_COLORS.redDeep,
  warning: MENG_COLORS.amber,
  shadow: '0 1px 2px rgba(16,16,20,.06), 0 12px 32px rgba(16,16,20,.14)',
  backdrop: 'none',
  bubbleShadow: MENG_SHADOWS.bubble,
  mark: { color: 'rgba(224, 53, 35, 0.35)', style: 'solid', thickness: '1px' },
  pending: { color: 'rgba(154, 91, 18, 0.45)', style: 'dotted', thickness: '1px' },
  markHot: { color: MENG_COLORS.red, style: 'wavy', thickness: '2px', background: 'rgba(224, 53, 35, 0.07)' },
  pendingHot: { color: MENG_COLORS.bronze, style: 'dotted', thickness: '2px', background: 'rgba(154, 91, 18, 0.07)' },
  focusRing: PAGE_GREYS.ink,
  focusBackground: 'rgba(255, 210, 63, 0.45)',
};
/** The card inside a video player wears the player's clothes: dark and frosted like YouTube's own menus, with Meng's red M and red marks kept (Đông,
 *  19/12/2026, canvas "Meng làm khách trên trang": on someone else's page the card is Meng's paper, inside the host's player it is the host's). */
export const VIDEO_STYLE: PageStyle = {
  ...PAGE_STYLE,
  background: 'rgba(24, 24, 24, .88)',
  foreground: '#fff',
  muted: 'rgba(255, 255, 255, .12)',
  mutedHover: 'rgba(255, 255, 255, .2)',
  mutedForeground: 'rgba(255, 255, 255, .72)',
  faintForeground: 'rgba(255, 255, 255, .52)',
  hover: 'rgba(255, 255, 255, .08)',
  border: 'rgba(255, 255, 255, .14)',
  divider: 'rgba(255, 255, 255, .1)',
  error: '#ff8f7d',
  limitBackground: 'rgba(255, 255, 255, .08)',
  errorBackground: 'rgba(255, 107, 87, .18)',
  success: '#7ad7a6',
  successBackground: 'rgba(80, 200, 140, .18)',
  tooltipBackground: '#3a3a3a',
  accent: '#ff6b57',
  shadow: '0 8px 28px rgba(0, 0, 0, .4)',
  backdrop: 'blur(16px)',
  focusRing: '#fff',
};
