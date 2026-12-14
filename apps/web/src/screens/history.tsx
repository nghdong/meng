import { useEffect, useRef, useState } from 'react';
import type { Lookup } from '@meng/domain';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@meng/ui/components/alert-dialog';
import { Button } from '@meng/ui/components/button';
import { Field, FieldLabel } from '@meng/ui/components/field';
import { ItemGroup } from '@meng/ui/components/item';
import { Switch } from '@meng/ui/components/switch';
import { ErrorNote, LookupRow, PagedFooter } from '../show.tsx';
import { useT } from '../locale.tsx';
import { useFail, usePaged, useWeb } from '../use.ts';

/** "Bỏ" erases the lookup for good. Hiding is no longer offered; a lookup hidden by an older version can still be shown again. */
export function LookupActions({ lookup, onDone }: { lookup: Lookup; onDone: () => void }) {
  const { meng } = useWeb();
  const t = useT();
  const fail = useFail();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const send = async (change: Parameters<typeof meng.change>[0][number]) => {
    setBusy(true);
    setError(null);
    try {
      const { results: [result] } = await meng.change([change]);
      if (result.status === 'rejected') setError(result.code);
      else onDone();
    } catch (thrown) {
      setError(fail(thrown));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-end gap-1" data-meng-hidden={lookup.hidden}>
      <div className="flex gap-1">
        {lookup.hidden && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void send({ kind: 'lookup.hidden', lookupId: lookup.id, hidden: false })} data-meng-unhide={lookup.id}>
            {t('history.unhide')}
          </Button>
        )}
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAsking(true)} data-meng-erase={lookup.id}>{t('erase.action')}</Button>
      </div>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent initialFocus={confirm} data-meng-erase-dialog={lookup.id}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('erase.title', { word: lookup.text })}</AlertDialogTitle>
            <AlertDialogDescription>{t('erase.body')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('erase.cancel')}</AlertDialogCancel>
            <Button ref={confirm} variant="destructive" data-meng-erase-confirm
              onClick={() => { setAsking(false); void send({ kind: 'lookup.erase', lookupId: lookup.id }); }}>
              {t('erase.action')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {error !== null && <ErrorNote code={error} />}
    </div>
  );
}

export function HistoryScreen() {
  const { meng } = useWeb();
  const t = useT();
  const [showHidden, setShowHidden] = useState(false);
  const [hasHidden, setHasHidden] = useState(false);
  const [turn, setTurn] = useState(0);
  const lookups = usePaged(JSON.stringify([showHidden, turn]), (cursor) => meng.lookups({ cursor, limit: 50, hidden: showHidden ? 'include' : 'exclude' }));
  useEffect(() => {
    let live = true;
    meng.lookups({ cursor: null, limit: 1, hidden: 'only' }).then((page) => { if (live) setHasHidden(page.items.length > 0); }, () => {});
    return () => { live = false; };
  }, [meng, turn]);
  return (
    <section data-meng-screen="history" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-extrabold">{t('history.title')}</h1>
        {(hasHidden || showHidden) && (
          <Field orientation="horizontal" className="w-auto">
            <Switch id="show-hidden" checked={showHidden} onCheckedChange={setShowHidden} data-meng-hidden-switch />
            <FieldLabel htmlFor="show-hidden">{t('history.showHidden')}</FieldLabel>
          </Field>
        )}
      </div>
      <ItemGroup className="gap-2">
        {lookups.items.map((lookup) => <LookupRow key={lookup.id} lookup={lookup} action={<LookupActions lookup={lookup} onDone={() => setTurn((n) => n + 1)} />} />)}
      </ItemGroup>
      <PagedFooter list={lookups} empty={t('history.empty')} />
    </section>
  );
}
