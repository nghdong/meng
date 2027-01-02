import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MengLibrary } from '@meng/client';
import type { Lookup, LookupId, Page, WordSummary } from '@meng/domain';
import { onComeBack } from '@meng/ui/lib/come-back';

export interface Web { meng: MengLibrary; signedOut: (code: string | null) => void; places: Places }
export const WebContext = createContext<Web | null>(null);
export function useWeb(): Web {
  const web = useContext(WebContext);
  if (web === null) throw new Error('useWeb outside WebContext');
  return web;
}

/** The landing's support page, and the email it lists. */
export const SUPPORT_URL = 'https://meng.nguyenhuydong.com/support';
export const SUPPORT_EMAIL = 'nguyenhuydong1998@gmail.com';

export function codeOf(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : 'internal';
}
/** The errors that mean the session is gone, so the way on is to sign in again. */
export const SESSION_LOST = new Set(['unauthenticated', 'session_expired']);

export function useFail(): (error: unknown) => string {
  const { signedOut } = useWeb();
  return useCallback((error: unknown) => {
    const code = codeOf(error);
    if (SESSION_LOST.has(code)) signedOut(code);
    return code;
  }, [signedOut]);
}

/** What a list had on show when the reader left it, under its address. Coming back draws the same rows at the same height, then reads them again.
 *  A list left with no row of that address yet keeps none, so coming back reads it from the top. */
export interface Place { href: string; items: unknown[]; next: string | null; scroll: number; keep: Keep }
/** The last place of each list, for as long as the page lives. */
export type Places = Map<Keep['screen'], Place>;
/** Takes an erased lookup out of the lists the reader may come back to, so it is not seen again even when the next reading fails. */
export function forgetLookup(places: Places, lookup: Pick<Lookup, 'id' | 'lemma' | 'hidden'>): void {
  const history = places.get('history');
  if (history !== undefined) history.items = (history.items as Lookup[]).filter((row) => row.id !== lookup.id);
  const words = places.get('words');
  // A word counts only the lookups that are not hidden.
  if (words === undefined || lookup.lemma === null || lookup.hidden) return;
  words.items = (words.items as WordSummary[]).flatMap((row) => (row.word.lemma !== lookup.lemma ? [row] : row.lookups > 1 ? [{ ...row, lookups: row.lookups - 1 }] : []));
}

/** `stale`: the rows are still those of the key before, kept on show until the new ones land. Only a list with a `keep` has such rows. */
export interface Paged<T> {
  items: T[]; next: string | null; loading: boolean; stale: boolean; error: string | null; more: () => void; reload: () => void;
  /** Changes the rows on show after a change the server took, so the list stays where it is. */
  edit: (change: (items: T[]) => T[]) => void;
}
/** A list that keeps its place, with what else its height hangs on. The `key` of such a list is the address of its screen. */
export type Keep = { screen: 'words' } | { screen: 'history'; open: LookupId | null; hasHidden: boolean };

/** The first `count` rows, however many pages they take, and the cursor after them. */
export async function readRows<T>(load: (cursor: string | null, limit: number) => Promise<Page<T>>, count: number): Promise<Page<T>> {
  const items: T[] = [];
  let next: string | null = null;
  do {
    const page: Page<T> = await load(next, count - items.length);
    items.push(...page.items);
    next = page.next;
  } while (next !== null && items.length < count);
  return { items, next };
}

interface Rows<T> { key: string; items: T[]; next: string | null; loading: boolean; error: string | null }

export function usePaged<T>(key: string, limit: number, load: (cursor: string | null, limit: number) => Promise<Page<T>>, keep?: Keep): Paged<T> {
  const { places } = useWeb();
  const fail = useFail();
  const [state, setState] = useState<Rows<T>>(() => {
    const place = keep === undefined ? undefined : places.get(keep.screen);
    return place?.href === key && place.items.length > 0
      ? { key, items: place.items as T[], next: place.next, loading: false, error: null }
      : { key, items: [], next: null, loading: true, error: null };
  });
  /** `turn`: the reading from the top that counts. `edits`: how often the rows on show changed, so a quiet reading never undoes a newer change.
   *  `quiet`: the quiet reading that counts. `owed`: one is due, because the last did not count or the list was being read. */
  const latest = useRef({ key, load, limit, state, keep, turn: 0, edits: 0, quiet: 0, owed: false, reading: null as 'top' | 'more' | null });
  Object.assign(latest.current, { key, load, limit, state, keep });

  const read = useCallback((from: string, cursor: string | null) => {
    const now = latest.current;
    if (cursor !== null && now.reading !== null) return;
    const turn = cursor === null ? ++now.turn : now.turn;
    now.reading = cursor === null ? 'top' : 'more';
    now.edits++;
    if (cursor === null) { now.quiet++; now.owed = false; }
    setState((rows) => ({ ...rows, loading: true, error: null }));
    now.load(cursor, now.limit).then(
      (page) => {
        if (turn !== now.turn) return;
        now.reading = null;
        setState((rows) => ({ key: from, items: cursor === null ? page.items : [...rows.items, ...page.items], next: page.next, loading: false, error: null }));
      },
      (error: unknown) => {
        if (turn !== now.turn) return;
        now.reading = null;
        const code = fail(error);
        setState((rows) => ({ ...rows, key: from, ...(cursor === null ? { items: [], next: null } : {}), loading: false, error: code }));
      },
    );
  }, [fail]);

  /** Rows on show may have changed since they were read. A reading that fails leaves them: they are what the reader came back to. At least one page is read,
   *  so a short list shows the rows it gained. */
  const readAgain = useCallback(() => {
    const now = latest.current;
    const edits = now.edits;
    const quiet = ++now.quiet;
    now.owed = false;
    readRows(now.load, Math.max(now.state.items.length, now.limit)).then(
      (page) => {
        if (quiet !== now.quiet) return;
        if (edits === now.edits) setState((rows) => ({ ...rows, items: page.items, next: page.next, error: null }));
        else if (now.reading === null) readAgain();
        else now.owed = true;
      },
      (error: unknown) => { fail(error); },
    );
  }, [fail]);

  const restored = useRef(!state.loading);
  useEffect(() => {
    if (restored.current) readAgain();
    else read(key, null);
    restored.current = false;
  }, [key, read, readAgain]);

  // A word saved from the extension while the list was open shows when the reader comes back to it.
  const keeps = keep !== undefined;
  useEffect(() => (keeps ? onComeBack(() => {
    if (latest.current.reading === null) readAgain();
    else latest.current.owed = true;
  }) : undefined), [keeps, readAgain]);
  useEffect(() => { if (latest.current.owed && latest.current.reading === null && state.error === null) readAgain(); }, [state, readAgain]);

  useLayoutEffect(() => () => {
    const { key: href, state: rows, keep: kept } = latest.current;
    if (kept === undefined) return;
    places.set(kept.screen, rows.key === href && rows.items.length > 0
      ? { href, items: rows.items, next: rows.next, scroll: window.scrollY, keep: kept } : { href, items: [], next: null, scroll: 0, keep: kept });
  }, [places]);

  /** The key changes one draw before its reading starts, and that draw is already a loading one. */
  const stale = state.key !== key;
  const shown = stale && keep === undefined ? { items: [], next: null } : { items: state.items, next: state.next };
  return {
    ...shown,
    stale,
    loading: state.loading || stale,
    error: stale ? null : state.error,
    more: () => { if (state.next !== null) read(key, state.next); },
    reload: () => read(key, null),
    // The change was asked for in an earlier render, and the address may have changed since: what counts is the list on show now.
    edit: (change) => {
      const now = latest.current;
      now.edits++;
      const items = change(now.state.items);
      setState((rows) => ({ ...rows, items: change(rows.items) }));
      // A reading from the top that is under way may carry an answer from before the change, so it starts again.
      if (now.reading === 'top' || (items.length === 0 && now.state.next !== null)) read(now.key, null);
    },
  };
}
