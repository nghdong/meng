import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { Locale, Translate } from '@meng/ui/i18n';
import { DEFAULT_LOCALE, LOCALES, LOCALE_NAMES, localeOf, translator } from '@meng/ui/i18n';
import { NativeSelect, NativeSelectOption } from '@meng/ui/components/native-select';

const STORAGE_KEY = 'meng.locale';

export const LocaleContext = createContext<Translate>(translator(DEFAULT_LOCALE));
export const useT = (): Translate => useContext(LocaleContext);

/** The choice lives in this browser only. Storage can throw in a private window, and the page still works with the default. */
export function useLocale(): [Translate, (locale: Locale) => void] {
  const [locale, setLocale] = useState<Locale>(() => {
    try {
      return localeOf(window.localStorage.getItem(STORAGE_KEY));
    } catch {
      return DEFAULT_LOCALE;
    }
  });
  useEffect(() => {
    document.documentElement.lang = locale;
    try {
      window.localStorage.setItem(STORAGE_KEY, locale);
    } catch { /* kept for this tab only */ }
  }, [locale]);
  return [useMemo(() => translator(locale), [locale]), setLocale];
}

export function LocaleSwitch({ onChange }: { onChange: (locale: Locale) => void }) {
  const t = useT();
  return (
    <NativeSelect size="sm" aria-label={t('locale.label')} value={t.locale} onChange={(event) => onChange(localeOf(event.target.value))} data-meng-locale>
      {LOCALES.map((locale) => <NativeSelectOption key={locale} value={locale}>{LOCALE_NAMES[locale]}</NativeSelectOption>)}
    </NativeSelect>
  );
}
