import { useCallback, useEffect, useState } from 'react';
import type { GrantView } from '@meng/domain';
import type { MessageKey } from '@meng/ui/i18n';
import { Badge } from '@meng/ui/components/badge';
import { Button } from '@meng/ui/components/button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@meng/ui/components/item';
import { Spinner } from '@meng/ui/components/spinner';
import { ErrorNote, useDate } from '../show.tsx';
import { useT } from '../locale.tsx';
import { useFail, useWeb } from '../use.ts';

const CLIENTS: Record<string, MessageKey> = { web: 'sessions.web', extension: 'sessions.extension' };

export function SessionsScreen() {
  const { meng, signedOut } = useWeb();
  const t = useT();
  const date = useDate();
  const fail = useFail();
  const [grants, setGrants] = useState<GrantView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    meng.account.grants().then(setGrants, (thrown: unknown) => setError(fail(thrown)));
  }, [meng, fail]);
  useEffect(load, [load]);

  const act = async (run: () => Promise<unknown>, leaves: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await run();
      if (leaves) signedOut(null);
      else load();
    } catch (thrown) {
      setError(fail(thrown));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-meng-screen="sessions" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-extrabold">{t('sessions.title')}</h1>
        <Button variant="outline" disabled={busy} onClick={() => void act(() => meng.account.signOut(), true)} data-meng-sign-out>{t('action.signOut')}</Button>
      </div>
      {error !== null && <ErrorNote code={error} />}
      {grants === null && error === null && <div className="flex justify-center p-4"><Spinner /></div>}
      <ItemGroup className="gap-2">
        {grants?.map((grant) => (
          <Item key={grant.id} variant="outline" data-meng-grant={grant.id} data-meng-current={grant.current}>
            <ItemContent>
              <ItemTitle>
                {grant.agent !== null ? t('sessions.agent', { name: grant.agent.name }) : Object.hasOwn(CLIENTS, grant.client) ? t(CLIENTS[grant.client]!) : grant.client}
                {grant.current && <Badge>{t('sessions.current')}</Badge>}
              </ItemTitle>
              <ItemDescription>
                {grant.agent !== null && <>{t('sessions.agentHost', { host: grant.agent.host })} · </>}
                {t('sessions.times', { created: date(grant.createdAt), used: date(grant.lastUsedAt) })}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => void act(() => meng.account.revokeGrant(grant.id), grant.current)} data-meng-revoke={grant.id}>
                {t('sessions.revoke')}
              </Button>
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </section>
  );
}
