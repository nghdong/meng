import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@meng/ui/components/tooltip';
import type { Locale, Translate } from '@meng/ui/i18n';
import { DEFAULT_LOCALE, LOCALES, LOCALE_NAMES, localeOf, translator } from '@meng/ui/i18n';
import { SEGMENT } from '@meng/ui/lib/segment';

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

/** Two short segments, as on the extension's Options page; each says its full name to a screen reader. */
export function LocaleSwitch({ onChange }: { onChange: (locale: Locale) => void }) {
  const t = useT();
  return (
    <div role="radiogroup" aria-label={t('locale.label')} className={SEGMENT.group} data-meng-locale={t.locale}>
      {LOCALES.map((locale) => (
        <Tooltip key={locale}>
          <TooltipTrigger render={
            <button type="button" role="radio" aria-checked={t.locale === locale} aria-label={LOCALE_NAMES[locale]}
              onClick={() => onChange(locale)} data-meng-locale-option={locale}
              className={`${SEGMENT.item} tracking-wide uppercase`} />
          }>
            {locale}
          </TooltipTrigger>
          <TooltipContent side="bottom">{LOCALE_NAMES[locale]}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}
