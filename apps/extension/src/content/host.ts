import type { SurfaceDeps, Surfaced } from './page.ts';

/** What the surface tells a guest that draws text of its own on the page. */
export type Guest = Required<Pick<SurfaceDeps, 'onLookup' | 'onCardClosed' | 'onFocus' | 'busy'>>;
/** Meng's subtitles on YouTube are a second content script, loaded only on YouTube, so no other page pays for them. Both scripts run in the extension's one
 *  isolated world of the page, and they meet here: on a property of that world's global object, which the page's own scripts cannot see. */
export interface SurfaceHost { surface: Surfaced | null; guest: Guest | null }
const KEY = '__mengSurfaceHost';
export const surfaceHost = (): SurfaceHost => ((globalThis as unknown as Record<string, SurfaceHost | undefined>)[KEY] ??= { surface: null, guest: null });
