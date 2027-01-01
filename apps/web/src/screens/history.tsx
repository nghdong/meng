import { useEffect, useState } from 'react';
import type { Lookup, LookupId, Timestamp } from '@meng/domain';
import { Switch } from '@meng/ui/components/switch';
import { hrefOf, replaceRoute } from '../route.ts';
import { HELD, HowTo, Lead, Loading, LookupRow, PagedFooter, Said, Sheet, Waiting, dayKey, dayTitle, focusBeside } from '../show.tsx';
import { useT } from '../locale.tsx';
import { usePaged, useWeb } from '../use.ts';

/** Every lookup, newest first, under the day it was made. A row opens in place; "Bỏ" inside it erases for good.
 *  Nothing hides a lookup any more. Lookups an older version hid show only with the switch, which shows only while some exist. */
export function HistoryScreen({ hidden: showHidden }: { hidden: boolean }) {
  const { meng, places } = useWeb();
  const t = useT();
  const href = hrefOf({ screen: 'history', hidden: showHidden });
  const [back] = useState(() => { const place = places.get('history'); return place?.href === href && place.keep.screen === 'history' ? place.keep : null; });
  const [open, setOpen] = useState<LookupId | null>(back?.open ?? null);
  /** Null until known: the switch it brings may add a line above the list, so the list waits for it rather than jump down when it lands. */
  const [hasHidden, setHasHidden] = useState<boolean | null>(back?.hasHidden ?? null);
  const [turn, setTurn] = useState(0);
  const lookups = usePaged(href, 50, (cursor, limit) => meng.lookups({ cursor, limit, hidden: showHidden ? 'include' : 'exclude' }), { screen: 'history', open, hasHidden: hasHidden === true });
  useEffect(() => {
    let live = true;
    meng.lookups({ cursor: null, limit: 1, hidden: 'only' }).then((page) => { if (live) setHasHidden(page.items.length > 0); }, () => { if (live) setHasHidden(false); });
    return () => { live = false; };
  }, [meng, turn]);
  const changed = (id: LookupId, kind: 'lookup.erase' | 'lookup.hidden') => {
    if (kind === 'lookup.erase') {
      focusBeside(lookups.items, id);
      setOpen(null);
      lookups.edit((rows) => rows.filter((row) => row.id !== id));
    } else lookups.edit((rows) => rows.map((row) => (row.id === id ? { ...row, hidden: false } : row)));
    setTurn((n) => n + 1);
  };
  const known = hasHidden !== null;
  const empty = known && !lookups.loading && lookups.error === null && lookups.items.length === 0;

  return (
    <section data-meng-screen="history" className="flex flex-col gap-6">
      <Lead title={t('web.history.title')} aside={(hasHidden || showHidden) && (
        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink-soft">
          {lookups.stale && lookups.items.length > 0 && <Waiting className="text-ink-muted" />}
          <Switch checked={showHidden} onCheckedChange={(hidden) => replaceRoute({ screen: 'history', hidden })} data-meng-hidden-switch />
          {t('history.showHidden')}
        </label>
      )}>
        {t('web.history.lead')}
      </Lead>
      {known && byDay(lookups.items).map(({ key, at, items }) => (
        <div key={key} className={`grid gap-2 ${HELD}`} aria-busy={lookups.stale} data-meng-day={key}>
          <h2 className="px-1 text-[13px] leading-5 font-medium text-ink-muted">{dayTitle(t, at)}</h2>
          <Sheet>
            {items.map((lookup) => (
              <LookupRow key={lookup.id} lookup={lookup} head="word" open={open === lookup.id}
                onToggle={() => setOpen(open === lookup.id ? null : lookup.id)} onChanged={(kind) => changed(lookup.id, kind)} />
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
