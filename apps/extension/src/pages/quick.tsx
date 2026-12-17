import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { IconProvider } from '@meng/ui/components/icon-provider';
import { startPage, usePrefs, useTranslate } from './call.ts';
import { QuickLookup } from './quick-lookup.tsx';
import './styles.css';
import './quick.css';

function Quick() {
  const prefs = usePrefs();
  const t = useTranslate(prefs);
  useEffect(() => { document.title = `${t('quick.page')} · Meng`; }, [t]);
  return <QuickLookup t={t} prefs={prefs} surface="window" />;
}

void startPage(() => createRoot(document.getElementById('root')!).render(<IconProvider><Quick /></IconProvider>));
