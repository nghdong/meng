import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Download, Trash2, Upload } from 'lucide-react';
import { exportFile, importFile } from '@meng/client';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@meng/ui/components/alert-dialog';
import { Button } from '@meng/ui/components/button';
import { Spinner } from '@meng/ui/components/spinner';
import { ErrorNote, Lead, Sheet } from '../show.tsx';
import { useT } from '../locale.tsx';
import { useFail, useWeb } from '../use.ts';

type Imported = Awaited<ReturnType<typeof importFile>>;
type Busy = 'export' | 'import' | 'delete' | null;

const exportName = (now: Date): string =>
  `meng-export-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}.ndjson`;

function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // The browser reads the URL after `click` returns, so revoking it at once can break the download.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Take the words away, bring them back, or leave for good. Leaving asks first, in a dialog. */
export function DataScreen() {
  const { meng, signedOut } = useWeb();
  const t = useT();
  const fail = useFail();
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const [imported, setImported] = useState<Imported | null>(null);
  const [confirming, setConfirming] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  const act = async (what: Exclude<Busy, null>, run: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await run();
    } catch (thrown) {
      setError(fail(thrown));
      setConfirming(false);
    } finally {
      setBusy(null);
    }
  };

  const onExport = () => act('export', async () => {
    setExported(null);
    const name = exportName(new Date());
    saveFile(await exportFile(meng), name);
    setExported(name);
  });
  const onImport = (chosen: File) => act('import', async () => {
    setImported(null);
    setImported(await importFile(meng, chosen));
  });
  const onDelete = () => act('delete', async () => {
    await meng.account.delete();
    signedOut(null);
  });

  return (
    <section data-meng-screen="data" className="flex flex-col gap-6">
      <Lead title={t('web.data.title')} />
      {error !== null && <ErrorNote code={error} />}
      <Sheet data="data">
        <Row icon={<Download size={16} aria-hidden />} title={t('web.data.exportTitle')} body={t('data.exportBody')}
          action={<Button disabled={busy !== null} onClick={() => void onExport()} data-meng-export>{busy === 'export' ? <Spinner /> : <Download />}{t('web.data.exportAction')}</Button>}>
          {exported !== null && <p className="text-sm font-medium text-jade" data-meng-export-done={exported}>{t('export.done', { name: exported })}</p>}
        </Row>
        <Row icon={<Upload size={16} aria-hidden />} title={t('data.import')} body={t('data.importBody')}
          action={(
            <>
              <input ref={file} type="file" className="sr-only" tabIndex={-1} accept=".ndjson,application/x-ndjson" disabled={busy !== null}
                onChange={(event) => {
                  const chosen = event.target.files?.[0];
                  event.target.value = '';
                  if (chosen !== undefined) void onImport(chosen);
                }}
                data-meng-import-file />
              <Button variant="secondary" disabled={busy !== null} onClick={() => file.current?.click()} data-meng-import>
                {busy === 'import' ? <Spinner /> : <Upload />}{t('web.data.importAction')}
              </Button>
            </>
          )}>
          {imported !== null && (
            <p className="text-sm font-medium text-jade" data-meng-import-result data-meng-sent={imported.sent} data-meng-added={imported.added} data-meng-rejected={imported.rejected}>
              {t('data.imported', { sent: imported.sent, added: imported.added, rejected: imported.rejected })}
            </p>
          )}
        </Row>
      </Sheet>

      <div className="grid gap-2 px-1 pt-4">
        <h2 className="text-[13px] leading-5 font-medium text-ink-muted">{t('web.data.leave')}</h2>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 basis-80 text-sm text-ink-soft">{t('data.deleteBody')}</p>
          <Button variant="destructive-quiet" className="max-sm:-ml-3" disabled={busy !== null} onClick={() => setConfirming(true)} data-meng-delete-account><Trash2 />{t('data.delete')}</Button>
        </div>
      </div>

      <AlertDialog open={confirming} onOpenChange={(next) => { if (busy !== 'delete') setConfirming(next); }}>
        <AlertDialogContent initialFocus={cancel} data-meng-delete-confirming>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('data.deleteConfirm')}</AlertDialogTitle>
            <AlertDialogDescription>{t('data.deleteAfter')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancel} disabled={busy === 'delete'} data-meng-delete-cancel>{t('action.cancel')}</AlertDialogCancel>
            <Button variant="destructive" busy={busy === 'delete'} onClick={() => void onDelete()} data-meng-delete-confirm>
              <Trash2 data-icon="inline-start" />{t('data.deleteForever')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function Row({ icon, title, body, action, children }: { icon: ReactNode; title: string; body: string; action: ReactNode; children?: ReactNode }) {
  return (
    <div className="grid grid-cols-[32px_1fr] gap-x-3 gap-y-3 border-t border-hair-soft px-3.5 py-3.5 first:border-t-0 sm:grid-cols-[32px_1fr_auto]">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-hair bg-well text-ink-soft">{icon}</span>
      <div className="grid gap-1">
        <h2 className="text-sm leading-5 font-medium">{title}</h2>
        <p className="text-[13px] leading-[18px] text-ink-soft">{body}</p>
        {children}
      </div>
      <div className="col-start-2 flex items-start sm:col-start-3">{action}</div>
    </div>
  );
}
