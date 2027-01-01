/** The Meng 2 palette by day: a white-grey ground, as ReUI's (Đông chose it over the cream paper on 19/12/2026), with Meng's red, yellow and brown ink. One look for every product surface: the extension pages, the content script and the webapp. `globals.css` holds the same
 *  values under the same names. */
export const MENG_COLORS = {
  paper: '#f6f5f4',
  surface: '#ffffff',
  cream: '#f3f2f0',
  creamLine: '#e0dfde',
  sunk: '#ededeb',
  sunkHover: '#e6e5e3',
  sunkPress: '#dedddb',
  ink: '#1f0b05',
  inkSoft: '#4b413c',
  inkMuted: '#656361',
  hair: '#e7e6e4',
  hairSoft: '#f0efed',
  fieldLine: '#888785',
  red: '#e03523',
  redDeep: '#c62a1a',
  redPress: '#a3200f',
  redSoft: '#fbe0d6',
  /** A soft red button under the pointer: one step deeper than `redSoft`, with `redPress` on it. */
  redSoftHover: '#f7d0c3',
  onRed: '#ffffff',
  yellow: '#ffd23f',
  amber: '#f0a820',
  jade: '#1d6b55',
  jadeSoft: '#d9eedf',
  night: '#2e1309',
  onNight: '#ffffff',
  bronze: '#9a5b12',
  /** Red as text or an icon on a surface. As a fill (`redDeep`, `redPress`) red is the same by day and by night, with white on it. */
  redInk: '#c62a1a',
  redLine: '#efb7a8',
  /** What is written on yellow: yellow is the same by day and by night, so this never turns light. */
  onYellow: '#1f0b05',
  /** A line that has to show more than a hairline: a dashed frame, the edge of a key. */
  line: '#dbdad8',
  /** A band set into a sheet, a step below the surface. */
  well: '#fbfaf9',
  note: '#fff3c4',
  noteLine: '#f2d77a',
} as const;

/** The same names by night ("Đêm"), for Meng's pages in Chrome's frame when Chrome is dark: the side panel, the options, the quick lookup, the report. White-grey
 *  by day and charcoal by night, after ReUI (Đông, 19/12/2026), with a trace of warmth (chroma 0.003 in OKLCH) to sit with Meng's brown ink. Red and yellow as fills do not change; red as text turns light. */
export const MENG_NIGHT: Record<keyof typeof MENG_COLORS, string> = {
  paper: '#151413',
  surface: '#1e1c1b',
  cream: '#282726',
  creamLine: '#41403e',
  sunk: '#2f2e2c',
  sunkHover: '#393736',
  sunkPress: '#434241',
  ink: '#f0e8de',
  inkSoft: '#c2bcb8',
  inkMuted: '#9f9a96',
  hair: '#353433',
  hairSoft: '#2b2a29',
  fieldLine: '#81807e',
  red: '#e03523',
  redDeep: '#c62a1a',
  /** By night the red of an error or of what deletes, as text. The pressed fill of the red button stays the day's `redPress`. */
  redPress: '#fa8978',
  redSoft: '#461d17',
  redSoftHover: '#57241c',
  onRed: '#ffffff',
  yellow: '#ffd23f',
  amber: '#f0a820',
  jade: '#84d1af',
  jadeSoft: '#193429',
  night: '#ebe3d8',
  onNight: '#1f0b05',
  bronze: '#e3ac64',
  redInk: '#fa8978',
  redLine: '#7d372d',
  onYellow: '#1f0b05',
  line: '#514f4e',
  well: '#1a1817',
  note: '#3a2b11',
  noteLine: '#5f4920',
};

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
  /** The scheme of what the browser draws itself, the scrollbar of a long answer. */
  scheme: 'light' | 'dark';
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
  /** A link in the card: red as text. */
  link: string;
  /** The hover fill of a see-through button on a notice. */
  veilHover: string;
  /** The small sheet of the hint under the M. */
  hint: string;
}

/** The font of everything Meng draws on someone's page: the system's own, since a page's fonts are not Meng's to load. */
export const PAGE_FONT = 'system-ui, sans-serif';
/** Made in a call marked pure, like `NIGHT_STYLE` and `VIDEO_STYLE`, so a bundle that draws no card (`youtube.js`) carries neither it nor the colours it reads. */
export const PAGE_STYLE: PageStyle = /* @__PURE__ */ (() => ({
  scheme: 'light',
  font: PAGE_FONT,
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
  link: MENG_COLORS.redDeep,
  veilHover: 'rgba(255, 255, 255, .55)',
  hint: 'rgba(255, 255, 255, .96)',
}))();
/** The card inside a video player wears the player's clothes: dark and frosted like YouTube's own menus, with Meng's red M and red marks kept (Đông,
 *  19/12/2026, canvas "Meng làm khách trên trang": on someone else's page the card is Meng's paper, inside the host's player it is the host's). */
export const VIDEO_STYLE: PageStyle = /* @__PURE__ */ (() => ({
  ...PAGE_STYLE,
  scheme: 'dark',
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
  link: '#ff8f7d',
  veilHover: 'rgba(255, 255, 255, .1)',
  hint: 'rgba(40, 40, 40, .96)',
}))();

/** The greys of `PAGE_GREYS` turned over, for a dark page. Neutral for the same reason: the page behind is not Meng's, and Meng's warm night would read as a
 *  brown film on it. */
export const NIGHT_GREYS = {
  card: '#232427',
  ink: '#f1f1f3',
  inkSoft: '#c5c5cc',
  inkMuted: '#9d9da6',
  sunk: '#34353b',
  sunkHover: '#404148',
  hover: '#2c2d32',
  line: '#3d3e45',
  lineSoft: '#303136',
  quiet: '#2c2d32',
  redSoft: '#3f1f1b',
  redAlert: '#ff9482',
  red: '#ff6b57',
  jade: '#7ad7a6',
  jadeSoft: '#1b3529',
  tip: '#4a4b53',
} as const;
/** What Meng draws on a dark page: a card is a guest on the page it opens on, so it follows that page, light on a light one and dark on a dark one, whatever
 *  Chrome's own scheme is (`toneBehind` in the content script reads the page). The red M, the red marks and the red button stay.
 *  Made in a call marked pure, so a bundle that draws no card (the YouTube script, close to its size budget) does not carry it. */
export const NIGHT_STYLE: PageStyle = /* @__PURE__ */ (() => ({
  ...PAGE_STYLE,
  scheme: 'dark',
  background: NIGHT_GREYS.card,
  foreground: NIGHT_GREYS.ink,
  muted: NIGHT_GREYS.sunk,
  mutedHover: NIGHT_GREYS.sunkHover,
  mutedForeground: NIGHT_GREYS.inkSoft,
  faintForeground: NIGHT_GREYS.inkMuted,
  hover: NIGHT_GREYS.hover,
  border: NIGHT_GREYS.line,
  divider: NIGHT_GREYS.lineSoft,
  error: NIGHT_GREYS.redAlert,
  limitBackground: NIGHT_GREYS.quiet,
  errorBackground: NIGHT_GREYS.redSoft,
  success: NIGHT_GREYS.jade,
  successBackground: NIGHT_GREYS.jadeSoft,
  tooltipBackground: NIGHT_GREYS.tip,
  accent: NIGHT_GREYS.red,
  shadow: '0 0 0 1px rgba(0, 0, 0, .5), 0 1px 2px rgba(0, 0, 0, .4), 0 14px 36px rgba(0, 0, 0, .55)',
  focusRing: '#fff',
  link: NIGHT_GREYS.redAlert,
  veilHover: 'rgba(255, 255, 255, .08)',
  hint: 'rgba(44, 45, 50, .96)',
}))();
