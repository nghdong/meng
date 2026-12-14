import type { Meng } from '@meng/client';
import { useEffect, useMemo, useState } from 'react';
import type { Translate } from '@meng/ui/i18n';
import { DEFAULT_LOCALE, translator } from '@meng/ui/i18n';
import type { ContentRequest, ExtensionPrefs, PageCall, ReportOpening, ReportSurface, Reply } from '../protocol.ts';
import { KEYS, extensionPrefsOf, readExtensionPrefs } from '../storage.ts';

type Method = PageCall['method'];
type Returned<F> = F extends (...args: never[]) => infer R ? Awaited<R> : never;
type Result<M extends Method> = M extends `account.${infer A}` ? A extends keyof Meng['account'] ? Returned<Meng['account'][A]> : never : M extends keyof Meng ? Returned<Meng[M]> : never;

export async function call<M extends Method>(method: M, ...args: Extract<PageCall, { method: M }>['args']): Promise<Result<M>> {
  const reply = await chrome.runtime.sendMessage({ type: 'call', method, args } as PageCall) as Reply<Result<M>> | undefined;
  if (reply === undefined) throw { code: 'offline', message: 'the background did not answer' };
  if (!reply.ok) throw reply.error;
  return reply.value;
}

export function usePrefs(): ExtensionPrefs | null {
  const [prefs, setPrefs] = useState<ExtensionPrefs | null>(null);
  useEffect(() => {
    void readExtensionPrefs().then(setPrefs);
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
