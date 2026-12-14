import type { RecentFile, RecentSource } from '@meng/store-idb';
import type { Translate } from '@meng/ui/i18n';
import { dayText } from '@meng/ui/i18n';

/** A row of "Gần đây": a file the viewer opened, with the page it was left on (`PdfView`). */
export type Recent = RecentFile<FileSystemFileHandle> & { page: number };

/** One row per file: a web file by its URL, a file on this computer by its fingerprint, so a file picked or opened from its tab again replaces its old row. */
export const recentId = (source: RecentSource<unknown>, fingerprint: string | null, name: string): string =>
  source.kind === 'web' ? `web:${source.url}` : `local:${fingerprint ?? name}`;

/** "Trên máy này", or the host the file came from. */
export function sourceText(t: Translate, source: RecentSource<unknown>): string {
  if (source.kind !== 'web') return t('viewer.recentLocal');
  try {
    return new URL(source.url).host;
  } catch {
    return source.url;
  }
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const startOfDay = (at: number): number => new Date(at).setHours(0, 0, 0, 0);
/** When a file was last opened, in words, by calendar day after the first day. */
export function agoText(t: Translate, at: number, now: number): string {
  const gap = Math.max(0, now - at);
  if (gap < MINUTE) return t('viewer.ago.now');
  if (gap < HOUR) return t('viewer.ago.minutes', { n: Math.floor(gap / MINUTE) });
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY);
  if (days <= 0) return t('viewer.ago.hours', { n: Math.floor(gap / HOUR) });
  if (days === 1) return t('viewer.ago.yesterday');
  if (days < 7) return t('viewer.ago.days', { n: days });
  if (days < 14) return t('viewer.ago.week');
  if (days < 28) return t('viewer.ago.weeks', { n: Math.floor(days / 7) });
  return dayText(t, at);
}
