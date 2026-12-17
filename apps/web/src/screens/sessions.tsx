import { useCallback, useEffect, useState } from 'react';
import { Globe, LogOut, Puzzle, Sparkles } from 'lucide-react';
import type { GrantView } from '@meng/domain';
import type { MessageKey } from '@meng/ui/i18n';
import { Button } from '@meng/ui/components/button';
import { ErrorNote, Lead, Loading, Sheet, dayWord } from '../show.tsx';
import { useT } from '../locale.tsx';
import { useFail, useWeb } from '../use.ts';

const CLIENTS: Record<string, MessageKey> = { web: 'sessions.web', extension: 'sessions.extension' };

/** Where the vault is open: this browser first, then the others, each with when it was last used and one way to end it. */
export function SessionsScreen() {
  const { meng, signedOut } = useWeb();
  const t = useT();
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
  const sorted = grants === null ? null : [...grants].sort((a, b) => Number(b.current) - Number(a.current) || b.lastUsedAt - a.lastUsedAt);

  return (
    <section data-meng-screen="sessions" className="flex flex-col gap-6">
      <Lead title={t('sessions.title')}
        aside={<Button variant="secondary" disabled={busy} onClick={() => void act(() => meng.account.signOut(), true)} data-meng-sign-out><LogOut />{t('action.signOut')}</Button>}>
        {t('web.sessions.lead')}
      </Lead>
      {error !== null && <ErrorNote code={error} />}
      {sorted === null && error === null && <Loading />}
      {sorted !== null && sorted.length > 0 && (
        <Sheet data="sessions">
          {sorted.map((grant) => {
            const Icon = grant.agent !== null ? Sparkles : grant.client === 'extension' ? Puzzle : Globe;
            return (
              <div key={grant.id} className="flex items-center gap-3 border-t border-hair-soft px-4 py-3 first:border-t-0" data-meng-grant={grant.id} data-meng-current={grant.current}>
                <span className={`grid size-9 shrink-0 place-items-center rounded-full ${grant.agent !== null ? 'bg-cream' : 'bg-sunk'} text-ink-soft`}><Icon size={16} aria-hidden /></span>
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <p className="flex flex-wrap items-center gap-2 font-extrabold">
                    {grant.agent !== null ? t('sessions.agent', { name: grant.agent.name }) : Object.hasOwn(CLIENTS, grant.client) ? t(CLIENTS[grant.client]!) : grant.client}
                    {grant.current && <span className="rounded-full bg-jade-soft px-2 py-px text-xs font-bold text-jade">{t('sessions.current')}</span>}
                  </p>
                  <p className="truncate text-[13px] leading-5 text-ink-muted">
                    {grant.agent !== null && <>{t('sessions.agentHost', { host: grant.agent.host })} · </>}
                    {t('web.sessions.when', { used: dayWord(t, grant.lastUsedAt), created: dayWord(t, grant.createdAt) })}
                  </p>
                </div>
                <Button variant="destructive" size="sm" disabled={busy} onClick={() => void act(() => meng.account.revokeGrant(grant.id), grant.current)} data-meng-revoke={grant.id}>
                  {t('sessions.revoke')}
                </Button>
              </div>
            );
          })}
        </Sheet>
      )}
    </section>
  );
}
