import { useCallback, useEffect, useState } from 'react';
import { Eye, Gift, Globe, Info, LogOut } from 'lucide-react';
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { MengLibrary } from '@meng/client';
import type { GroupInvite, GroupStatus } from '@meng/domain';
import { cleanName, maskEmail } from '@meng/domain';
import { Button } from '@meng/ui/components/button';
import { Mascot } from '@meng/ui/components/mascot';
import type { MessageKey } from '@meng/ui/i18n';
import { numberText } from '@meng/ui/i18n';
import { ErrorNote, Lead, Loading, Notice, Said, Sheet, Trouble } from '../show.tsx';
import { useT } from '../locale.tsx';
import { ALL_WORDS, hrefOf } from '../route.ts';
import { SUPPORT_EMAIL, codeOf, useFail, useWeb } from '../use.ts';
import { NameField, ReportGroup } from './group.tsx';

/** A server that keeps no keys answers `not_found`, and so has no group behind any link. */
const DEAD_LINK = new Set(['invite_expired', 'not_found', 'invalid_request']);

const INVITE_KEY = 'meng.invite';
/** Google's sign-in comes back to the first page of the webapp, so the code waits in this tab until then. */
export function keepInvite(code: string): void {
  try { sessionStorage.setItem(INVITE_KEY, code); } catch { /* A browser that keeps nothing: the person opens the link again. */ }
}
export function takeInvite(): string | null {
  try {
    const code = sessionStorage.getItem(INVITE_KEY);
    sessionStorage.removeItem(INVITE_KEY);
    return code;
  } catch {
    return null;
  }
}

type Asked = { kind: 'loading' } | { kind: 'dead' } | { kind: 'failed'; code: string } | { kind: 'open'; invite: GroupInvite };
const askInvite = (meng: MengLibrary, code: string): Promise<Asked> => (code === '' ? Promise.resolve<Asked>({ kind: 'dead' })
  : meng.group.invite(code).then((invite): Asked => ({ kind: 'open', invite }), (thrown: unknown): Asked => (DEAD_LINK.has(codeOf(thrown)) ? { kind: 'dead' } : { kind: 'failed', code: codeOf(thrown) })));

function DeadLink() {
  const t = useT();
  return <Said pose="sleep" title={t('web.invite.expired.title')} data="invite-expired"><p>{t('web.invite.expired.body')}</p></Said>;
}
function FullGroup({ invite }: { invite: GroupInvite }) {
  const t = useT();
  return (
    <Said pose="think" title={t('web.invite.full.title')} data="invite-full"><p className="wrap-anywhere">{t('web.invite.full.body', { name: invite.name, lead: invite.lead, size: numberText(t, invite.size) })}</p></Said>
  );
}

/** What someone with a link sees before they sign in: the two names and no more. */
export function InviteWelcome({ meng, code }: { meng: MengLibrary; code: string }) {
  const t = useT();
  const [asked, setAsked] = useState<Asked>({ kind: 'loading' });
  const load = useCallback(() => { setAsked({ kind: 'loading' }); void askInvite(meng, code).then(setAsked); }, [meng, code]);
  useEffect(load, [load]);
  switch (asked.kind) {
    case 'loading': return <Loading />;
    case 'dead': return <DeadLink />;
    case 'failed': return <Trouble code={asked.code} onRetry={load} />;
    case 'open': return asked.invite.full ? <FullGroup invite={asked.invite} /> : (
      <Welcome invite={asked.invite} onSignIn={() => { keepInvite(code); void meng.account.signIn(); }} reportHref={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(t('web.group.report.subject', { name: asked.invite.name, id: asked.invite.id }))}`} />
    );
  }
}
export function Welcome({ invite: { name, lead }, onSignIn, reportHref }: { invite: GroupInvite; onSignIn: () => void; reportHref: string }) {
  const t = useT();
  return (
    <div className="flex w-full flex-col items-center gap-4 text-center wrap-anywhere" data-meng-invite="welcome">
      <Mascot pose="happy" size={112} />
      <div className="grid gap-1">
        <p className="text-[13px] leading-5 font-medium text-ink-muted">{t('web.invite.kicker')}</p>
        <h1 className="text-2xl leading-8 font-semibold text-balance">{t('web.invite.title', { lead, name })}</h1>
      </div>
      <p className="text-[15px] leading-[22px] text-ink-soft text-pretty">{t('web.invite.body', { lead })}</p>
      <Button size="lg" className="mt-2 px-5" onClick={onSignIn} data-meng-sign-in>{t('web.invite.signIn')}</Button>
      <p className="text-[13px] leading-5 text-ink-muted text-pretty">
        {t('web.invite.later')} <a className="font-medium whitespace-nowrap text-ink-soft underline underline-offset-4" href={reportHref} data-meng-group-report>{t('web.group.report')}</a>
      </p>
    </div>
  );
}

/** `onJoined`: this account is in the group now. */
export function InviteScreen({ code, email, onJoined }: { code: string; email: string | null; onJoined: () => void }) {
  const { meng } = useWeb();
  const t = useT();
  const fail = useFail();
  const [asked, setAsked] = useState<Asked>({ kind: 'loading' });
  const [group, setGroup] = useState<GroupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setAsked({ kind: 'loading' });
    void Promise.all([askInvite(meng, code), code === '' ? null : meng.group.status().catch((thrown: unknown) => fail(thrown))]).then(([invite, mine]) => {
      setGroup(typeof mine === 'string' ? null : mine);
      setAsked(typeof mine === 'string' && invite.kind === 'open' ? { kind: 'failed', code: mine } : invite);
    });
  }, [meng, code, fail]);
  useEffect(load, [load]);

  const join = async (name: string, leave: boolean) => {
    setError(null);
    try {
      await meng.group.join({ code, name, leave });
      onJoined();
    } catch (thrown) {
      const why = fail(thrown);
      if (why === 'invite_expired' || why === 'group_full') load();
      else setError(why);
    }
  };
  const toGroup = <Button variant="secondary" nativeButton={false} render={<a href={hrefOf({ screen: 'group' })} />} data-meng-invite-to-group>{t('web.invite.toGroup')}</Button>;
  const screen = () => {
    if (asked.kind === 'loading') return <Loading />;
    if (asked.kind === 'dead') return <DeadLink />;
    if (asked.kind === 'failed') return <Trouble code={asked.code} onRetry={load} />;
    const { invite } = asked;
    const { led = null, joined = null } = group ?? {};
    if (led?.id === invite.id) return <Said pose="normal" title={t('web.invite.yours.title')} data="invite-yours"><p>{t('web.invite.yours.body')}</p>{toGroup}</Said>;
    if (joined?.id === invite.id) return <Said pose="happy" title={t('web.invite.in.title', { name: invite.name })} data="invite-in">{toGroup}</Said>;
    if (led !== null) return <Said pose="think" title={t('web.invite.leads.title')} data="invite-leads"><p>{t('web.invite.leads.body', { name: invite.name, old: led.name })}</p>{toGroup}</Said>;
    if (invite.full) return <FullGroup invite={invite} />;
    return <JoinForm invite={invite} email={email} old={joined?.name ?? null} error={error} onJoin={(name) => join(name, joined !== null)} report={<ReportGroup id={invite.id} name={invite.name} />} />;
  };
  return <section data-meng-screen="invite" className="flex flex-col gap-6 wrap-anywhere">{screen()}</section>;
}

const POINTS: Array<{ icon: LucideIcon; title: MessageKey; body: MessageKey }> = [
  { icon: Gift, title: 'web.invite.get.title', body: 'web.invite.get.body' },
  { icon: Eye, title: 'web.invite.sees.title', body: 'web.invite.sees.body' },
  { icon: Globe, title: 'web.invite.goes.title', body: 'web.invite.goes.body' },
  { icon: LogOut, title: 'web.invite.out.title', body: 'web.invite.out.body' },
];

/** What joining means, before the button that joins. `old`: the group this person would leave. */
export function JoinForm({ invite, email, old, error, onJoin, report }: {
  invite: GroupInvite; email: string | null; old: string | null; error: string | null; onJoin: (name: string) => Promise<void>; report: ReactNode;
}) {
  const t = useT();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = cleanName(name) !== null;
  const words = { lead: invite.lead, n: numberText(t, invite.perDay), email: email === null ? '***' : maskEmail(email) };
  return (
    <form className="flex flex-col gap-6" data-meng-invite="join" onSubmit={(event) => {
      event.preventDefault();
      if (busy || !ready) return;
      setBusy(true);
      void onJoin(name).finally(() => setBusy(false));
    }}>
      <div className="grid gap-1">
        <p className="text-[13px] leading-5 font-medium text-ink-muted">{t('web.invite.from', { lead: invite.lead })}</p>
        <Lead title={t('web.invite.ask', { name: invite.name })} />
      </div>
      {old !== null && (
        <Notice tone="note" icon={Info} data="other-group">
          <div className="grid gap-0.5">
            <p className="font-medium">{t('web.invite.other.title')}</p>
            <p className="text-ink-soft text-pretty">{t('web.invite.other.body', { name: invite.name, old })}</p>
          </div>
        </Notice>
      )}
      <Sheet data="invite-points">
        {POINTS.map(({ icon: Icon, title, body }) => (
          <div key={title} className="grid grid-cols-[32px_1fr] gap-x-3 border-t border-hair-soft px-3.5 py-3.5 first:border-t-0">
            <span className="grid size-8 place-items-center rounded-lg border border-hair bg-well text-ink-soft"><Icon size={16} aria-hidden /></span>
            <div className="grid min-w-0 gap-0.5">
              <h2 className="text-sm leading-5 font-medium">{t(title, words)}</h2>
              <p className="text-[13px] leading-[19px] text-ink-soft text-pretty">{t(body, words)}</p>
            </div>
          </div>
        ))}
      </Sheet>
      <NameField label={t('web.invite.yourName', words)} example={t('web.invite.yourName.example')} value={name} name="member" onType={setName} />
      {error !== null && <ErrorNote code={error} />}
      <div className="flex flex-wrap items-center gap-2">
        {report}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="ghost" size="lg" nativeButton={false} render={<a href={hrefOf(old === null ? { screen: 'words', ...ALL_WORDS } : { screen: 'group' })} />} data-meng-invite-no>{t(old === null ? 'web.invite.no' : 'web.invite.other.stay')}</Button>
          <Button type="submit" size="lg" busy={busy} disabled={!ready} data-meng-invite-yes>{t(old === null ? 'web.invite.yes' : 'web.invite.other.move')}</Button>
        </div>
      </div>
    </form>
  );
}
