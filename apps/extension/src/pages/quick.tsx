import { useEffect, useState } from 'react';
import { Mascot } from '@meng/ui/components/mascot';
import { createRoot } from 'react-dom/client';
import { IconProvider } from '@meng/ui/components/icon-provider';
import { startPage, usePrefs, useTranslate } from './call.ts';
import { QuickLookup } from './quick-lookup.tsx';
import { KEYS, readQuickPlaces } from '../storage.ts';
import './styles.css';
import './quick.css';

function Quick() {
  const prefs = usePrefs();
  const t = useTranslate(prefs);
  useEffect(() => { document.title = `${t('quick.page')} · Meng`; }, [t]);
  const placed = usePlaced();
  const hint = placed === false && (
    <p className="flex flex-none items-center gap-2 border-t border-hair px-3.5 py-2 text-[13px] leading-[18px] text-ink-soft" data-meng-quick-place-hint>
      <Mascot pose="normal" size={28} />{t('quick.placeHint')}
    </p>
  );
  return <QuickLookup t={t} prefs={prefs} surface="window" footer={hint} />;
}

/** Whether the window has a place kept for some screen layout: until the reader first moves it, the chim Lạc says that it can be moved. Null until read. */
function usePlaced(): boolean | null {
  const [placed, setPlaced] = useState<boolean | null>(null);
  useEffect(() => {
    const read = (): void => { void readQuickPlaces().then((places) => setPlaced(Object.keys(places).length > 0), () => {}); };
    read();
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => { if (area === 'local' && KEYS.quickPlaces in changes) read(); };
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, []);
  return placed;
}

void startPage(() => createRoot(document.getElementById('root')!).render(<IconProvider><Quick /></IconProvider>));
