import { useEffect, useState } from 'react';
import type { Lookup, LookupId, Timestamp } from '@meng/domain';
import { Switch } from '@meng/ui/components/switch';
import { HowTo, Lead, Loading, LookupRow, PagedFooter, Said, Sheet, dayKey, dayTitle } from '../show.tsx';
import { useT } from '../locale.tsx';
import { usePaged, useWeb } from '../use.ts';

/** Every lookup, newest first, under the day it was made. A row opens in place; "Bỏ" inside it erases for good.
 *  Nothing hides a lookup any more. Lookups an older version hid show only with the switch, which shows only while some exist. */
export function HistoryScreen() {
  const { meng } = useWeb();
  const t = useT();
  const [showHidden, setShowHidden] = useState(false);
  /** Null until known: the switch it brings may add a line above the list, so the list waits for it rather than jump down when it lands. */
  const [hasHidden, setHasHidden] = useState<boolean | null>(null);
  const [turn, setTurn] = useState(0);
  const [open, setOpen] = useState<LookupId | null>(null);
  const lookups = usePaged(JSON.stringify([showHidden, turn]), (cursor) => meng.lookups({ cursor, limit: 50, hidden: showHidden ? 'include' : 'exclude' }));
  useEffect(() => {
    let live = true;
    meng.lookups({ cursor: null, limit: 1, hidden: 'only' }).then((page) => { if (live) setHasHidden(page.items.length > 0); }, () => { if (live) setHasHidden(false); });
    return () => { live = false; };
  }, [meng, turn]);
  const changed = () => { setOpen(null); setTurn((n) => n + 1); };
  const known = hasHidden !== null;
  const empty = known && !lookups.loading && lookups.error === null && lookups.items.length === 0;

  return (
    <section data-meng-screen="history" className="flex flex-col gap-6">
      <Lead title={t('web.history.title')} aside={(hasHidden || showHidden) && (
        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink-soft">
          <Switch checked={showHidden} onCheckedChange={setShowHidden} data-meng-hidden-switch />
          {t('history.showHidden')}
        </label>
      )}>
        {t('web.history.lead')}
      </Lead>
      {known && byDay(lookups.items).map(({ key, at, items }) => (
        <div key={key} className="grid gap-2" data-meng-day={key}>
          <h2 className="px-1 text-[13px] leading-5 font-medium text-ink-muted">{dayTitle(t, at)}</h2>
          <Sheet>
            {items.map((lookup) => (
              <LookupRow key={lookup.id} lookup={lookup} head="word" open={open === lookup.id}
                onToggle={() => setOpen(open === lookup.id ? null : lookup.id)} onChanged={changed} />
            ))}
          </Sheet>
        </div>
      ))}
      {empty && <Said pose="normal" title={t('web.history.emptyTitle')} data="history"><HowTo /></Said>}
      {known ? <PagedFooter list={lookups} /> : <Loading />}
    </section>
  );
}

function byDay(lookups: Lookup[]): Array<{ key: string; at: Timestamp; items: Lookup[] }> {
  const days: Array<{ key: string; at: Timestamp; items: Lookup[] }> = [];
  for (const lookup of lookups) {
    const key = dayKey(lookup.capturedAt);
    const last = days.at(-1);
    if (last !== undefined && last.key === key) last.items.push(lookup);
    else days.push({ key, at: lookup.capturedAt, items: [lookup] });
  }
  return days;
}
