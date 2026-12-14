import { randomInt } from 'node:crypto';
import type { MengError, Page, Principal, ReportDetail, ReportDraft, ReportId, ReportImageType, ReportKind, ReportReceipt, Timestamp } from '@meng/domain';
import { REPORT_LIMITS } from '@meng/domain';

/** `sender`: who may delete the report, see `senderOf`. */
export interface StoredReport {
  id: ReportId; at: Timestamp; sender: string; kind: ReportKind; message: string; replyTo: string | null; details: ReportDetail[];
  images: StoredImage[];
}
export interface StoredImage { type: ReportImageType; name: string; bytes: Uint8Array }
export interface ReportSummary { id: ReportId; at: Timestamp; sender: string; kind: ReportKind; message: string; replyTo: string | null; images: number; bytes: number }

export interface ReportsTx {
  has(id: ReportId): boolean;
  add(report: StoredReport, bytes: number): void;
  /** Deletes the report only when `sender` sent it, and returns whether it did. */
  remove(id: ReportId, sender: string): boolean;
  /** Deletes every report that arrived before `before`, and returns how many. */
  purge(before: Timestamp): number;
  bytes(): number;
}
/** The operator's view, through `meng reports`. Newest first; the cursor is the last row's id. */
export interface ReportReads {
  reports(cursor: string | null, limit: number): Page<ReportSummary>;
  report(id: ReportId): StoredReport | null;
}

export const senderOf = (principal: Principal): string => (principal.kind === 'guest' ? `g:${principal.guest}` : `u:${principal.user}`);
export const keptSince = (now: Timestamp): Timestamp => (now - REPORT_LIMITS.keepDays * 86_400_000) as Timestamp;

/** Purges expired reports first, so they never count against the cap. Checks that every image is the type it claims, by its first bytes. */
export function fileReport(tx: ReportsTx, draft: ReportDraft, sender: string, now: Timestamp): ReportReceipt {
  tx.purge(keptSince(now));
  const images = draft.images.map(({ type, name, data }, index): StoredImage => {
    const bytes = new Uint8Array(Buffer.from(data, 'base64'));
    if (bytes.length > REPORT_LIMITS.imageBytes) throw refused('too_large', `images.${index}: larger than ${REPORT_LIMITS.imageBytes} bytes`);
    if (!looksLike(type, bytes)) throw refused('invalid_request', `images.${index}: not a ${type} file`);
    return { type, name, bytes };
  });
  const text = new TextEncoder();
  const bytes = 256 + text.encode(JSON.stringify([draft.kind, draft.message, draft.replyTo, draft.details])).length
    + images.reduce((sum, image) => sum + image.bytes.length + text.encode(image.name).length, 0);
  if (tx.bytes() + bytes > REPORT_LIMITS.storeBytes) throw refused('capacity_exhausted', 'the server holds as many reports as it can: try again later');
  let id = newReportId();
  while (tx.has(id)) id = newReportId();
  tx.add({ id, at: now, sender, kind: draft.kind, message: draft.message, replyTo: draft.replyTo, details: draft.details, images }, bytes);
  return { id, keptUntil: (now + REPORT_LIMITS.keepDays * 86_400_000) as Timestamp };
}

/** Deleting a report that is gone, or that another sender sent, says 'not_found' either way, so a code reveals nothing about other people's reports. */
export function withdrawReport(tx: ReportsTx, id: ReportId, sender: string): void {
  if (!tx.remove(id, sender)) throw refused('not_found', 'no such report from this sender');
}

const CODE_LETTERS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const newReportId = (): ReportId => `M-${Array.from({ length: 6 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('')}` as ReportId;
const refused = (code: MengError['code'], message: string): MengError => ({ code, message });

const MAGIC: Record<ReportImageType, (bytes: Uint8Array) => boolean> = {
  'image/png': (b) => starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  'image/jpeg': (b) => starts(b, [0xff, 0xd8, 0xff]),
  'image/gif': (b) => starts(b, [0x47, 0x49, 0x46, 0x38]),
  'image/webp': (b) => starts(b, [0x52, 0x49, 0x46, 0x46]) && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP',
};
const looksLike = (type: ReportImageType, bytes: Uint8Array): boolean => MAGIC[type](bytes);
const starts = (bytes: Uint8Array, prefix: number[]): boolean => prefix.every((value, index) => bytes[index] === value);
