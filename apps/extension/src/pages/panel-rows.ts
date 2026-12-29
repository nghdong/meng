import type { MarkView } from '@meng/client';
import { LONG_PASSAGE } from '@meng/ui/lib/quote';
import type { LookupId } from '@meng/domain';
import type { PageState } from '../protocol.ts';

/** One row of the side panel: a word with every lookup of it on the page, or one passage (Đông, 17/12/2026: "timeout" looked up in two places is one row that says
 *  it was looked up twice, and steps between those two places only). `marks` are in page order. `key` is the oldest of them (ids are UUIDv7, so they sort by time):
 *  it stays the row's key when a newer lookup of the word lands above it, so the open row stays open. `pageIndex` is where the row first stands, for the PDF's page labels. */
export interface Row { key: LookupId; marks: readonly MarkView[]; pageIndex: number | null }

const fold = (text: string): string => text.trim().toLowerCase();
const groupOf = (mark: MarkView): string => (mark.mode === 'word' ? `word ${fold(mark.text)}` : `passage ${mark.lookupId}`);
const oldest = (marks: readonly MarkView[]): LookupId => marks.reduce((a, b) => (b.lookupId < a.lookupId ? b : a)).lookupId;

function rowsOf(marks: readonly MarkView[]): Row[] {
  const groups = new Map<string, MarkView[]>();
  for (const mark of marks) groups.set(groupOf(mark), [...(groups.get(groupOf(mark)) ?? []), mark]);
  return [...groups.values()].map((group) => ({ key: oldest(group), marks: group, pageIndex: group[0]!.pageIndex }));
}

/** The rows of the lookups found on the page, in the page order of each word's first place. */
export function placedRows(places: PageState['places'], byId: ReadonlyMap<string, MarkView>): Row[] {
  return rowsOf(places.flatMap((place) => byId.get(place.lookupId) ?? []));
}

/** The rows of lookups that are not on the page (no longer found there, or listed while underlines are off), grouped by word the same way, in the order given. */
export const offPageRows = (marks: readonly MarkView[]): Row[] => rowsOf(marks);

/** The lookup an open row shows: the one its stepper stands on, or its first place on the page. */
export const shownOf = (row: Row, at: LookupId | null): MarkView => row.marks.find((mark) => mark.lookupId === at) ?? row.marks[0]!;

/** Whether the sentence of a lookup tells more than its text: a phrase (a passage too, from four words up) needs it, while a whole sentence or a long passage would
 *  only read twice. */
export function sentenceAdds(mark: Pick<MarkView, 'text' | 'sentence'>): boolean {
  const plain = (text: string): string => fold(text.replace(/\s+/gu, ' ')).replace(/[.!?…"”’)]+$/u, '');
  return mark.text.length <= LONG_PASSAGE && !plain(mark.text).includes(plain(mark.sentence));
}

export const rowOf = (rows: readonly Row[], lookupId: LookupId): Row | null => rows.find((row) => row.marks.some((mark) => mark.lookupId === lookupId)) ?? null;
