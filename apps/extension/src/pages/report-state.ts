import type { ReportDetail, ReportDraft, ReportKind } from '@meng/domain';
import type { MessageKey, Translate } from '@meng/ui/i18n';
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
  funds: { used: number; limit: number; daily: boolean } | null; keys: string[];
  sync: { at: number | null; changes: number; lookups: number } | null;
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

/** Words of the interface language for the values, as in the mockup: the user reads them in the preview, and the person who reads reports reads both languages. */
export type Say = (key: string, vars?: Record<string, string>) => string;
/** A key the catalog lacks (a surface of a newer version) shows as its last part. */
export const sayOf = (t: Translate): Say => (key, vars) => (t.maybe(key) === null ? key.slice(key.lastIndexOf('.') + 1) : t(key as MessageKey, vars));

/** Exactly the lines `POST /v1/reports` carries in `details`, the ones "Xem đúng những gì sẽ gửi" shows. Keys stay fixed for the people who read reports;
 *  values are in the interface language, apart from codes, versions and what the page holds. */
export function detailsOf(opening: ReportOpening, facts: Facts, picked: Picked, share: boolean, say: Say): ReportDetail[] {
  if (!share) return [];
  const lines: ReportDetail[] = [];
  const add = (key: string, value: string) => { lines.push({ key, value: cut(value) }); };
  add('opened_from', opening.from);
  if (picked.app) {
    add('meng', `${facts.version} (${say(`report.value.${facts.channel}`)})`);
    add('browser', facts.browser);
    add('interface', say('report.value.interface', { lang: say(`report.value.lang.${facts.locale}`), screen: facts.screen }));
  }
  if (picked.account) {
    add('account', say(facts.account === null ? 'report.value.unknown' : facts.account.kind === 'user' ? 'report.value.user' : 'report.value.guest'));
    const funds = facts.funds;
    add('lookup_with', facts.keys.length > 0 ? say('report.value.ownKeys', { keys: facts.keys.join(', ') })
      : funds === null ? say('report.value.quota')
      : say(funds.daily ? 'report.value.quotaToday' : 'report.value.quotaUsed', { used: String(funds.used), limit: String(funds.limit) }));
    const sync = facts.sync;
    if (sync !== null) {
      add('sync', say(sync.at === null ? 'report.value.notSynced' : 'report.value.sync', { at: sync.at === null ? '' : `${time(sync.at).slice(11)}Z`, changes: String(sync.changes), lookups: String(sync.lookups) }));
    }
  }
  if (picked.errors) {
    add('errors', facts.errors.length === 0 ? say('report.value.noErrors')
      : facts.errors.map((one) => `${time(one.at)}Z  ${say(`report.surface.${one.surface}`)}  ${one.code}`).join('\n'));
  }
  const spot: LookupSnapshot | null = opening.spot;
  if (picked.spot && spot !== null) {
    add('selected', spot.selected);
    add('snapped', spot.snapped);
    add('sentence', spot.sentence);
    if (spot.anchor !== null) add('anchor', `…${spot.anchor.prefix}⟦${spot.anchor.exact}⟧${spot.anchor.suffix}…`.replace(/\s+/g, ' '));
    if (spot.html !== '') add('html', spot.html);
    add('looked_up_at', `${time(spot.at)}Z`);
  }
  const page = pageOf(opening);
  if (picked.host && page !== null) add('page', picked.url ? page : hostOf(page) ?? say('report.value.unknown'));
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

/** The first key of each group of details, after which the preview leaves a blank line, as the mockup does. */
const GROUPS = new Set(['account', 'errors', 'selected', 'page', 'word']);
/** How the preview names a field: the label of the interface language, or `null` to show the key as it travels. */
export interface PreviewWords { label(key: string): string | null; kind(kind: ReportKind): string; empty: string }

/** The text of "Xem đúng những gì sẽ gửi", the same that "Chép nội dung" copies: every field of the draft under its label, the images by name and size.
 *  The values are what the server keeps; only the labels are translated. */
export function previewOf(draft: ReportDraft, shots: Shot[], words: PreviewWords): string {
  const rows: Array<[string, string]> = [['kind', words.kind(draft.kind)], ['message', draft.message === '' ? words.empty : draft.message]];
  if (shots.length > 0) rows.push(['images', shots.map((shot) => `${shot.name} (${Math.ceil(shot.bytes / 1024)} KB)`).join(', ')]);
  if (draft.replyTo !== null) rows.push(['reply_to', draft.replyTo]);
  const first = rows.length;
  for (const { key, value } of draft.details) rows.push([key, value]);
  const labelled = rows.map(([key, value]): [string, string] => [words.label(key) ?? key, value]);
  const width = Math.max(...labelled.map(([label]) => label.length)) + 2;
  const lines = labelled.map(([label, value]) => `${label.padEnd(width)}${value.replace(/\n/g, `\n${' '.repeat(width)}`)}`);
  for (let at = lines.length - 1; at > first; at--) if (GROUPS.has(rows[at]![0])) lines.splice(at, 0, '');
  if (lines.length > first) lines.splice(first, 0, '');
  return lines.join('\n');
}

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** The opening of a page opened with no entry point's context, such as a bookmark of report.html. */
export const PLAIN_OPENING: ReportOpening = { from: 'options', kind: 'bug', error: null, spot: null, url: null, lookup: null };

/** Where a person who needs help now goes: the landing's support page, and the email it lists. */
export const SUPPORT_URL = 'https://meng.nguyenhuydong.com/support';
export const SUPPORT_EMAIL = 'nguyenhuydong1998@gmail.com';
