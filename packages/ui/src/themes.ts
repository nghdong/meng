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

type Line = { color: string; style: 'wavy' | 'solid' | 'dotted'; thickness: string };

/** What the content script draws on someone else's page: the popup, the M button and the underline. */
export interface PageStyle {
  /** Generic families only, since a page's `@font-face` can redefine any named family, even in a shadow root. */
  font: string;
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
  /** The filled pin and the AI sparkle. */
  accent: string;
  /** The dot on the backup key icon. */
  warning: string;
  shadow: string;
  bubbleShadow: string;
  mark: Line;
  pending: Line;
  focusRing: string;
  /** The background of the place the side panel points at. */
  focusBackground: string;
}

export const PAGE_STYLE: PageStyle = {
  font: 'system-ui, sans-serif',
  radius: '12px',
  controlRadius: '8px',
  background: MENG_COLORS.surface,
  foreground: MENG_COLORS.ink,
  muted: MENG_COLORS.sunk,
  mutedHover: MENG_COLORS.sunkHover,
  mutedForeground: MENG_COLORS.inkSoft,
  faintForeground: MENG_COLORS.inkMuted,
  hover: MENG_COLORS.paper,
  primary: MENG_COLORS.redDeep,
  primaryHover: MENG_COLORS.redPress,
  primaryForeground: MENG_COLORS.onRed,
  border: MENG_COLORS.hair,
  divider: MENG_COLORS.hairSoft,
  error: MENG_COLORS.redPress,
  limitBackground: MENG_COLORS.cream,
  errorBackground: MENG_COLORS.redSoft,
  success: MENG_COLORS.jade,
  successBackground: MENG_COLORS.jadeSoft,
  tooltipBackground: MENG_COLORS.night,
  accent: MENG_COLORS.yellow,
  warning: MENG_COLORS.amber,
  shadow: MENG_SHADOWS.float,
  bubbleShadow: MENG_SHADOWS.bubble,
  mark: { color: MENG_COLORS.red, style: 'wavy', thickness: '2px' },
  pending: { color: MENG_COLORS.bronze, style: 'dotted', thickness: '2px' },
  focusRing: MENG_COLORS.ink,
  focusBackground: 'rgba(255, 210, 63, 0.45)',
};
