import type { Meng } from '@meng/client';
import { useEffect, useMemo, useState } from 'react';
import type { Translate } from '@meng/ui/i18n';
import { DEFAULT_LOCALE, translator } from '@meng/ui/i18n';
import type { ContentRequest, ExtensionPrefs, PageCall, ReportOpening, ReportSurface, Reply } from '../protocol.ts';
import { KEYS, extensionPrefsOf, readExtensionPrefs } from '../storage.ts';

type Method = PageCall['method'];
type Returned<F> = F extends (...args: never[]) => infer R ? Awaited<R> : never;
type Result<M extends Method> = M extends `${infer O extends 'account' | 'heldKey' | 'group'}.${infer A}` ? A extends keyof Meng[O] ? Returned<Meng[O][A]> : never : M extends keyof Meng ? Returned<Meng[M]> : never;

export async function call<M extends Method>(method: M, ...args: Extract<PageCall, { method: M }>['args']): Promise<Result<M>> {
  const reply = await chrome.runtime.sendMessage({ type: 'call', method, args } as PageCall) as Reply<Result<M>> | undefined;
  if (reply === undefined) throw { code: 'offline', message: 'the background did not answer' };
  if (!reply.ok) throw reply.error;
  return reply.value;
}

/** What a page's first render starts from, read by `startPage` before React draws anything. */
let firstPrefs: ExtensionPrefs | null = null;

/** Reads the preferences, then draws the page. Drawing first would show one frame in the default language and redraw it in the user's, which moves everything on the page. */
export async function startPage(draw: () => void): Promise<void> {
  firstPrefs = await readExtensionPrefs().catch(() => null);
  if (firstPrefs !== null) document.documentElement.lang = firstPrefs.locale;
  draw();
}

export function usePrefs(): ExtensionPrefs | null {
  const [prefs, setPrefs] = useState<ExtensionPrefs | null>(firstPrefs);
  useEffect(() => {
    if (firstPrefs === null) void readExtensionPrefs().then(setPrefs);
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const changed = changes[KEYS.extension];
      if (area === 'local' && changed !== undefined) setPrefs(extensionPrefsOf(changed.newValue as Partial<ExtensionPrefs> | undefined));
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);
  useEffect(() => {
    if (prefs === null) return;
    document.documentElement.lang = prefs.locale;
  }, [prefs]);
  return prefs;
}

export const useTranslate = (prefs: ExtensionPrefs | null): Translate => {
  const locale = prefs?.locale ?? DEFAULT_LOCALE;
  return useMemo(() => translator(locale), [locale]);
};

export const codeOf = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : 'internal';

/** Adds one line to the device's error log, through the background, which is its only writer. */
export const logError = (code: string, surface: ReportSurface): void => {
  void chrome.runtime.sendMessage({ type: 'log_error', code, surface } satisfies ContentRequest).catch(() => {});
};
/** Opens the report page in a new tab with what this entry point knows. */
export const openReport = (opening: ReportOpening): void => {
  void chrome.runtime.sendMessage({ type: 'open_report', opening } satisfies ContentRequest).catch(() => {});
};
