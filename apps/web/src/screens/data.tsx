import { useState } from 'react';
import { exportFile, importFile } from '@meng/client';
import { Alert, AlertDescription, AlertTitle } from '@meng/ui/components/alert';
import { Button } from '@meng/ui/components/button';
import { Input } from '@meng/ui/components/input';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@meng/ui/components/item';
import { ErrorNote } from '../show.tsx';
import { useT } from '../locale.tsx';
import { useFail, useWeb } from '../use.ts';

type Imported = Awaited<ReturnType<typeof importFile>>;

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

export function DataScreen() {
  const { meng, signedOut } = useWeb();
  const t = useT();
  const fail = useFail();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const [imported, setImported] = useState<Imported | null>(null);
  const [confirming, setConfirming] = useState(false);

  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (thrown) {
      setError(fail(thrown));
    } finally {
      setBusy(false);
    }
  };

  const onExport = () => act(async () => {
    setExported(null);
    const name = exportName(new Date());
    saveFile(await exportFile(meng), name);
    setExported(name);
  });
  const onImport = (file: File) => act(async () => {
    setImported(null);
    setImported(await importFile(meng, file));
  });
  const onDelete = () => act(async () => {
    await meng.account.delete();
    signedOut(null);
  });

  return (
    <section data-meng-screen="data" className="flex flex-col gap-4">
      <h1 className="text-xl font-extrabold">{t('data.title')}</h1>
      {error !== null && <ErrorNote code={error} />}
      <ItemGroup className="gap-2">
        <Item variant="outline">
          <ItemContent>
            <ItemTitle>{t('action.export')}</ItemTitle>
            <ItemDescription className="line-clamp-none">{t('data.exportBody')}</ItemDescription>
            {exported !== null && <p className="text-sm text-muted-foreground" data-meng-export-done={exported}>{t('export.done', { name: exported })}</p>}
          </ItemContent>
          <ItemActions>
            <Button variant="outline" disabled={busy} onClick={() => void onExport()} data-meng-export>{t('action.export')}</Button>
          </ItemActions>
        </Item>

        <Item variant="outline">
          <ItemContent>
            <ItemTitle>{t('data.import')}</ItemTitle>
            <ItemDescription className="line-clamp-none">{t('data.importBody')}</ItemDescription>
            {imported !== null && (
              <p className="text-sm text-muted-foreground" data-meng-import-result data-meng-sent={imported.sent} data-meng-added={imported.added} data-meng-rejected={imported.rejected}>
                {t('data.imported', { sent: imported.sent, added: imported.added, rejected: imported.rejected })}
              </p>
            )}
          </ItemContent>
          <ItemActions>
            <Input
              type="file"
              className="max-w-64"
              accept=".ndjson,application/x-ndjson"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file !== undefined) void onImport(file);
              }}
              data-meng-import-file
            />
          </ItemActions>
        </Item>

        <Item variant="outline">
          <ItemContent>
            <ItemTitle>{t('data.delete')}</ItemTitle>
            <ItemDescription className="line-clamp-none">{t('data.deleteBody')}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button variant="destructive" disabled={busy || confirming} onClick={() => setConfirming(true)} data-meng-delete-account>{t('data.delete')}</Button>
          </ItemActions>
        </Item>
      </ItemGroup>

      {confirming && (
        <Alert variant="destructive" data-meng-delete-confirming>
          <AlertTitle>{t('data.deleteConfirm')}</AlertTitle>
          <AlertDescription>
            <p>{t('data.deleteAfter')}</p>
            <div className="mt-2 flex gap-2">
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => void onDelete()} data-meng-delete-confirm>{t('data.deleteForever')}</Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirming(false)} data-meng-delete-cancel>{t('action.cancel')}</Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
    </section>
  );
}
