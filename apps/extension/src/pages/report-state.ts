import type { ReportDetail, ReportDraft, ReportKind } from '@meng/domain';
import { REPORT_LIMITS } from '@meng/domain';
import type { ErrorLogEntry, LookupSnapshot, ReportOpening } from '../protocol.ts';

/** The items of "Meng gửi kèm vài thông tin": the first three are on unless the user turns them off; the rest wait for the user, except
 *  the word and sentence of "Meng giải thích chưa đúng", which the user just pointed at. */
export type ItemId = 'app' | 'account' | 'errors' | 'spot' | 'host' | 'url' | 'lookup';
export type Picked = Record<ItemId, boolean>;
export const picksOf = (opening: ReportOpening): Picked => ({
  app: true, account: true, errors: true, spot: false, host: false, url: false, lookup: opening.lookup !== null,
});

/** What the page gathers on its own: never a key, the history or the vault. */
export interface Facts {
  version: string; channel: 'store' | 'unpacked'; browser: string; locale: string; screen: string;
  account: { kind: 'user'; email: string | null } | { kind: 'guest' } | null;
  funds: string | null; keys: string[]; sync: string | null;
  errors: ErrorLogEntry[];
}

/** The items the page offers, in order, for this opening. */
export function itemsOf(opening: ReportOpening, picked: Picked): ItemId[] {
  const items: ItemId[] = ['app', 'account', 'errors'];
  if (opening.spot !== null) items.push('spot');
  if (pageOf(opening) !== null) items.push('host');
  if (picked.host && pageOf(opening) !== null) items.push('url');
  if (opening.lookup !== null) items.push('lookup');
  return items;
}
export const pageOf = (opening: ReportOpening): string | null => opening.url ?? opening.spot?.url ?? null;
export function hostOf(url: string): string | null {
  if (url.startsWith('pdf:')) return 'PDF';
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'file:' ? 'file' : parsed.host || null;
  } catch {
    return null;
  }
}

const time = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ');
const cut = (text: string, limit: number = REPORT_LIMITS.detailValue): string => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text);

/** Exactly the lines `POST /v1/reports` carries in `details`, the ones "Xem đúng những gì sẽ gửi" shows. Keys and values are plain text for the people who read reports. */
export function detailsOf(opening: ReportOpening, facts: Facts, picked: Picked, share: boolean): ReportDetail[] {
  if (!share) return [];
  const lines: ReportDetail[] = [];
  const add = (key: string, value: string) => { lines.push({ key, value: cut(value) }); };
  add('opened_from', opening.from);
  if (picked.app) {
    add('meng', `${facts.version} (${facts.channel})`);
    add('browser', facts.browser);
    add('interface', `${facts.locale} · screen ${facts.screen}`);
  }
  if (picked.account) {
    add('account', facts.account === null ? 'unknown' : facts.account.kind === 'user' ? 'signed in' : 'guest');
    add('lookup_with', facts.keys.length === 0 ? `Meng quota${facts.funds === null ? '' : ` · ${facts.funds}`}` : `own keys: ${facts.keys.join(', ')} (keys not sent)`);
    if (facts.sync !== null) add('sync', facts.sync);
  }
  if (picked.errors) add('errors', facts.errors.length === 0 ? 'none in 24 h' : facts.errors.map((one) => `${time(one.at)}Z ${one.surface} ${one.code}`).join('\n'));
  const spot: LookupSnapshot | null = opening.spot;
  if (picked.spot && spot !== null) {
    add('selected', spot.selected);
    add('snapped', spot.snapped);
    add('sentence', spot.sentence);
    if (spot.anchor !== null) add('anchor', `…${spot.anchor.prefix}⟦${spot.anchor.exact}⟧${spot.anchor.suffix}…`);
    if (spot.html !== '') add('html', spot.html);
    add('looked_up_at', `${time(spot.at)}Z`);
  }
  const page = pageOf(opening);
  if (picked.host && page !== null) add('page', picked.url ? page : hostOf(page) ?? 'unknown');
  if (picked.lookup && opening.lookup !== null) {
    add('word', opening.lookup.text);
    add('word_sentence', opening.lookup.sentence);
    if (opening.lookup.meaning !== null) add('meng_said', opening.lookup.meaning);
  }
  return lines.slice(0, REPORT_LIMITS.details);
}

export interface Shot { name: string; type: ReportDraft['images'][number]['type']; data: string; bytes: number }
export function draftOf(kind: ReportKind, message: string, replyTo: string | null, details: ReportDetail[], shots: Shot[]): ReportDraft {
  return { kind, message: message.trim(), replyTo, details, images: shots.map(({ name, type, data }) => ({ name: cut(name, REPORT_LIMITS.imageName), type, data })) };
}

/** The text of "Xem đúng những gì sẽ gửi", the same that "Chép nội dung" copies: every field of the draft, the images by name and size. */
export function previewOf(draft: ReportDraft, shots: Shot[]): string {
  const pad = (key: string) => key.padEnd(14);
  const lines = [`${pad('kind')}${draft.kind}`, `${pad('message')}${draft.message === '' ? '(empty)' : draft.message}`];
  if (shots.length > 0) lines.push(`${pad('images')}${shots.map((shot) => `${shot.name} (${Math.ceil(shot.bytes / 1024)} KB)`).join(', ')}`);
  if (draft.replyTo !== null) lines.push(`${pad('reply_to')}${draft.replyTo}`);
  if (draft.details.length > 0) lines.push('');
  for (const { key, value } of draft.details) lines.push(`${pad(key)}${value.replace(/\n/g, `\n${' '.repeat(14)}`)}`);
  return lines.join('\n');
}

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** The opening of a page opened with no entry point's context, such as a bookmark of report.html. */
export const PLAIN_OPENING: ReportOpening = { from: 'options', kind: 'bug', error: null, spot: null, url: null, lookup: null };

/** Where a person who needs help now goes: the landing's support page, and the email it lists. */
export const SUPPORT_URL = 'https://meng.nguyenhuydong.com/support';
export const SUPPORT_EMAIL = 'nguyenhuydong1998@gmail.com';
