import type { Timestamp } from './model.ts';

type Brand<T, B extends string> = T & { readonly __brand: B };

/** The code a sender reads on the page after sending, `M-` and six letters or digits, and the id that `DELETE /v1/reports/{id}` takes. */
export type ReportId = Brand<string, 'ReportId'>;
export const REPORT_KINDS = ['bug', 'answer', 'idea'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export const REPORT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export type ReportImageType = (typeof REPORT_IMAGE_TYPES)[number];

/** `data` is the image's bytes in base64. */
export interface ReportImage { type: ReportImageType; name: string; data: string }
/** One line of the attached information, exactly as the report page showed it under "what will be sent". */
export interface ReportDetail { key: string; value: string }
/** What the report page sends. `replyTo`: the address to answer, or null when the sender wants no answer. `message` may be empty when the page
 *  was opened from an error, because the error codes in `details` already say what happened. */
export interface ReportDraft { kind: ReportKind; message: string; replyTo: string | null; details: ReportDetail[]; images: ReportImage[] }
export interface ReportReceipt { id: ReportId; keptUntil: Timestamp }

/** Lengths count code points. `imageBytes` counts decoded bytes. `keepDays`: the server deletes a report this long after it arrived.
 *  `storeBytes`: the most the reports on the server weigh; past it, the oldest go first.
 *  `dayImageBytes`: the most the reports with screenshots of one UTC day weigh together; past it, those are refused until the next day. */
export const REPORT_LIMITS = {
  message: 5000, replyTo: 254, details: 40, detailKey: 40, detailValue: 4000, images: 3, imageName: 200, imageBytes: 5 * 1024 * 1024,
  keepDays: 90, storeBytes: 1024 * 1024 * 1024, dayImageBytes: 256 * 1024 * 1024,
} as const;

/** The type an image's first bytes show, whatever its file name says. A file saved as `.png` is often JPEG or WebP. */
export function reportImageTypeOf(bytes: Uint8Array): ReportImageType | null {
  const starts = (prefix: number[]): boolean => prefix.every((value, index) => bytes[index] === value);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (starts([0x52, 0x49, 0x46, 0x46]) && [0x57, 0x45, 0x42, 0x50].every((value, index) => bytes[8 + index] === value)) return 'image/webp';
  return null;
}
