import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { MengLibrary } from '@meng/client';
import type { Page } from '@meng/domain';

export interface Web { meng: MengLibrary; signedOut: (code: string | null) => void }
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
const SESSION_LOST = new Set(['unauthenticated', 'session_expired']);

export function useFail(): (error: unknown) => string {
  const { signedOut } = useWeb();
  return useCallback((error: unknown) => {
    const code = codeOf(error);
    if (SESSION_LOST.has(code)) signedOut(code);
    return code;
  }, [signedOut]);
}

export interface Paged<T> { items: T[]; next: string | null; loading: boolean; error: string | null; more: () => void; reload: () => void }

export function usePaged<T>(key: string, load: (cursor: string | null) => Promise<Page<T>>): Paged<T> {
  const fail = useFail();
  const [state, setState] = useState<Omit<Paged<T>, 'more' | 'reload'>>({ items: [], next: null, loading: true, error: null });
  const latest = useRef({ load, turn: 0, reading: false });
  latest.current.load = load;

  const read = useCallback((cursor: string | null) => {
    if (cursor !== null && latest.current.reading) return;
    const turn = cursor === null ? ++latest.current.turn : latest.current.turn;
    latest.current.reading = true;
    setState((now) => ({ ...now, loading: true, error: null, ...(cursor === null ? { items: [], next: null } : {}) }));
    latest.current.load(cursor).then(
      (page) => {
        if (turn !== latest.current.turn) return;
        latest.current.reading = false;
        setState((now) => ({ items: cursor === null ? page.items : [...now.items, ...page.items], next: page.next, loading: false, error: null }));
      },
      (error: unknown) => {
        if (turn !== latest.current.turn) return;
        latest.current.reading = false;
        setState((now) => ({ ...now, loading: false, error: fail(error) }));
      },
    );
  }, [fail]);

  useEffect(() => { read(null); }, [key, read]);
  return {
    ...state,
    more: () => { if (state.next !== null) read(state.next); },
    reload: () => read(null),
  };
}
