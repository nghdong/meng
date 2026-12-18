import { randomInt } from 'node:crypto';
import type { AdminReport, AdminReportDetail, MengError, Page, Principal, ReportDetail, ReportDraft, ReportId, ReportImageType, ReportKind, ReportReceipt, Timestamp } from '@meng/domain';
import { REPORT_LIMITS, reportImageTypeOf } from '@meng/domain';

/** `sender`: who may delete the report, see `senderOf`. */
export interface StoredReport {
  id: ReportId; at: Timestamp; sender: string; kind: ReportKind; message: string; replyTo: string | null; details: ReportDetail[];
  images: StoredImage[];
}
export interface StoredImage { type: ReportImageType; name: string; bytes: Uint8Array }
/** `excerpt`: the first `ADMIN_EXCERPT` code points of the message. `named`: the sender attached who they are (a `SENDER_DETAIL` line). */
export interface ReportSummary {
  id: ReportId; at: Timestamp; sender: string; kind: ReportKind; excerpt: string; named: boolean; replyTo: string | null; images: number; bytes: number;
}
/** A report without the bytes of its images, each image with its weight instead. */
export interface ReportOutline extends Omit<StoredReport, 'images'> { images: Array<{ type: ReportImageType; name: string; bytes: number }> }
/** The detail the report page sends when "Tài khoản" is ticked under the attached information: whether an account or a guest wrote. Without it
 *  the sender chose not to say, so the admin page does not say either. */
export const SENDER_DETAIL = 'account';

export interface ReportsTx {
  has(id: ReportId): boolean;
  add(report: StoredReport, bytes: number): void;
  /** Deletes the report only when `sender` sent it, and returns whether it did. */
  remove(id: ReportId, sender: string): boolean;
  /** Deletes every report that arrived before `before`, and returns how many. */
  purge(before: Timestamp): number;
  /** The weight of the reports that arrived at `since` or later, or of all of them. */
  bytes(since: Timestamp | null): number;
  /** Deletes the oldest reports until the rest weigh at most `keep`, and returns how many it deleted. */
  trim(keep: number): number;
}
/** The operator's view, through `meng reports` and the admin page. Newest first; the cursor is the last row's id. */
export interface ReportReads {
  reports(cursor: string | null, limit: number): Page<ReportSummary>;
  report(id: ReportId): StoredReport | null;
  /** The report as the admin page opens it, without reading the bytes of its images. */
  reportOutline(id: ReportId): ReportOutline | null;
  /** One image of a report, by its place among them from 0, so the admin page reads one image without the others. */
  reportImage(id: ReportId, index: number): StoredImage | null;
}

export const senderOf = (principal: Principal): string => (principal.kind === 'guest' ? `g:${principal.guest}` : `u:${principal.user}`);
/** The sender's id stays on the server: the admin page learns only whether an account or a guest sent the report, and only when the sender said so. */
const fromOf = (sender: string, named: boolean): AdminReport['from'] => (!named ? null : sender.startsWith('u:') ? 'user' : 'guest');
export function adminReportOf(row: ReportSummary): AdminReport {
  return { id: row.id, at: row.at, kind: row.kind, from: fromOf(row.sender, row.named), excerpt: row.excerpt, replyTo: row.replyTo, images: row.images };
}
export function adminReportDetailOf(report: ReportOutline): AdminReportDetail {
  return {
    id: report.id, at: report.at, keptUntil: (report.at + REPORT_LIMITS.keepDays * 86_400_000) as Timestamp, kind: report.kind,
    from: fromOf(report.sender, report.details.some((detail) => detail.key === SENDER_DETAIL)), message: report.message, replyTo: report.replyTo,
    details: report.details, images: report.images,
  };
}
export const keptSince = (now: Timestamp): Timestamp => (now - REPORT_LIMITS.keepDays * 86_400_000) as Timestamp;

/** Purges expired reports first. Checks that every image is the type it claims, by its first bytes.
 *  Screenshots of one UTC day weigh at most `REPORT_LIMITS.dayImageBytes` together, so a flood fills one day, not the store: past that, a report with
 *  images is refused with 'capacity_exhausted' until the next day, and a report without images still goes through. When the store is full, the oldest
 *  reports go to make room, so reports never stop for weeks. */
export function fileReport(tx: ReportsTx, draft: ReportDraft, sender: string, now: Timestamp): ReportReceipt {
  tx.purge(keptSince(now));
  const images = draft.images.map(({ type, name, data }, index): StoredImage => {
    const bytes = new Uint8Array(Buffer.from(data, 'base64'));
    if (bytes.length > REPORT_LIMITS.imageBytes) throw refused('too_large', `images.${index}: larger than ${REPORT_LIMITS.imageBytes} bytes`);
    if (reportImageTypeOf(bytes) !== type) throw refused('invalid_request', `images.${index}: not a ${type} file`);
    return { type, name, bytes };
  });
  const text = new TextEncoder();
  const bytes = 256 + text.encode(JSON.stringify([draft.kind, draft.message, draft.replyTo, draft.details])).length
    + images.reduce((sum, image) => sum + image.bytes.length + text.encode(image.name).length, 0);
  if (images.length > 0 && tx.bytes(dayStart(now)) + bytes > REPORT_LIMITS.dayImageBytes) {
    throw refused('capacity_exhausted', 'the screenshots of today are full: send it without images, or tomorrow');
  }
  if (tx.bytes(null) + bytes > REPORT_LIMITS.storeBytes) tx.trim(REPORT_LIMITS.storeBytes - bytes);
  let id = newReportId();
  while (tx.has(id)) id = newReportId();
  tx.add({ id, at: now, sender, kind: draft.kind, message: draft.message, replyTo: draft.replyTo, details: draft.details, images }, bytes);
  return { id, keptUntil: (now + REPORT_LIMITS.keepDays * 86_400_000) as Timestamp };
}

/** Deleting a report that is gone, or that another sender sent, says 'not_found' either way, so a code reveals nothing about other people's reports. */
export function withdrawReport(tx: ReportsTx, id: ReportId, sender: string): void {
  if (!tx.remove(id, sender)) throw refused('not_found', 'no such report from this sender');
}

const dayStart = (now: Timestamp): Timestamp => (Math.floor(now / 86_400_000) * 86_400_000) as Timestamp;
const CODE_LETTERS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const newReportId = (): ReportId => `M-${Array.from({ length: 6 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('')}` as ReportId;
const refused = (code: MengError['code'], message: string): MengError => ({ code, message });

