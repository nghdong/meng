import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { MouseEvent } from 'react';
import { ChartColumn, Database, KeyRound, LogOut, MessageSquareHeart, MonitorSmartphone, Sparkles } from 'lucide-react';
import type { MengLibrary } from '@meng/client';
import { GROUP_FEATURE, HELD_KEY_FEATURE } from '@meng/domain';
import { Button } from '@meng/ui/components/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@meng/ui/components/dropdown-menu';
import { Logo, Mascot } from '@meng/ui/components/mascot';
import type { Locale, MessageKey } from '@meng/ui/i18n';
import type { Route } from './route.ts';
import { ALL_WORDS, hrefOf, routeOf } from './route.ts';
import { AdminScreen } from './screens/admin.tsx';
import { DataScreen } from './screens/data.tsx';
import { HistoryScreen } from './screens/history.tsx';
import { AiScreen } from './screens/ai.tsx';
import { GroupScreen } from './screens/group.tsx';
import { HeldKeyScreen } from './screens/held-key.tsx';
import { InviteScreen, InviteWelcome, takeInvite } from './screens/invite.tsx';
import { SessionsScreen } from './screens/sessions.tsx';
import { WordScreen } from './screens/word.tsx';
import { WordsScreen } from './screens/words.tsx';
import { LocaleContext, LocaleSwitch, useLocale, useT } from './locale.tsx';
import { Loading, Trouble } from './show.tsx';
import type { Places, Web } from './use.ts';
import { SESSION_LOST, SUPPORT_URL, WebContext, codeOf, useWeb } from './use.ts';

type Session = { kind: 'loading' } | { kind: 'failed'; code: string } | { kind: 'signed_out'; code: string | null } | { kind: 'signed_in'; email: string | null; admin: boolean };

/** `popstate` comes before the browser moves the scroll of a Back, so a list can still note where the reader was. */
const subscribe = (onChange: () => void) => {
  window.addEventListener('popstate', onChange);
  window.addEventListener('hashchange', onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener('hashchange', onChange);
  };
};
const useRoute = (): Route => routeOf(useSyncExternalStore(subscribe, () => window.location.hash));

/** Every day: the words and the history. Once in a while: the rest, behind the account button. */
const TABS: Array<{ route: Route; label: MessageKey; screens: Route['screen'][] }> = [
  { route: { screen: 'words', ...ALL_WORDS }, label: 'web.nav.words', screens: ['words', 'word'] },
  { route: { screen: 'history', hidden: false }, label: 'nav.history', screens: ['history'] },
];
/** Shown only where the server serves groups (`GROUP_FEATURE`). */
const GROUP_TAB: (typeof TABS)[number] = { route: { screen: 'group' }, label: 'web.nav.group', screens: ['group', 'invite'] };
const MENU: Array<{ route: Route; label: MessageKey; icon: typeof Sparkles }> = [
  { route: { screen: 'ai' }, label: 'nav.ai', icon: Sparkles },
  { route: { screen: 'sessions' }, label: 'nav.sessions', icon: MonitorSmartphone },
  { route: { screen: 'data' }, label: 'web.nav.data', icon: Database },
];
/** Shown only where the server keeps keys (`HELD_KEY_FEATURE`). */
const HELD_MENU: (typeof MENU)[number] = { route: { screen: 'held' }, label: 'nav.held', icon: KeyRound };
/** Shown only to an account that /v1/me calls an admin. */
const ADMIN_MENU: (typeof MENU)[number] = { route: { screen: 'admin', tab: 'numbers' }, label: 'nav.admin', icon: ChartColumn };

const NEEDS: Partial<Record<Route['screen'], string[]>> = { held: [HELD_KEY_FEATURE], group: [GROUP_FEATURE] };

export function App({ meng }: { meng: MengLibrary }) {
  const [session, setSession] = useState<Session>({ kind: 'loading' });
  const asked = useRoute();
  const [t, setLocale] = useLocale();
  const signedOut = useCallback((code: string | null) => setSession({ kind: 'signed_out', code }), []);
  const [features, setFeatures] = useState<string[] | null>(null);
  const [welcome, setWelcome] = useState(false);
  const [places] = useState<Places>(() => new Map());
  const web = useMemo<Web>(() => ({ meng, signedOut, places }), [meng, signedOut, places]);

  const openSession = useCallback(() => {
    setSession({ kind: 'loading' });
    meng.account.me().then(
      ({ principal }) => setSession(principal.kind === 'user' ? { kind: 'signed_in', email: principal.email, admin: principal.admin === true } : { kind: 'signed_out', code: null }),
      // Only a lost session asks to sign in again. Any other failure says nothing about the session, so the way out is to try again.
      (error: unknown) => setSession({ kind: SESSION_LOST.has(codeOf(error)) ? 'signed_out' : 'failed', code: codeOf(error) }),
    );
  }, [meng]);
  useEffect(openSession, [openSession]);
  const signedIn = session.kind === 'signed_in';
  useEffect(() => {
    if (!signedIn) return;
    meng.config().then(({ api }) => setFeatures(api.features), () => setFeatures([]));
    const invited = takeInvite();
    if (invited !== null) window.location.replace(hrefOf({ screen: 'invite', code: invited }));
  }, [meng, signedIn]);
  const admin = session.kind === 'signed_in' && session.admin;
  /** For anyone but the admin, `#/admin` is an unknown page like any other, so it opens the words and says nothing about an admin page. */
  const route: Route = (asked.screen === 'admin' && !admin) || (features !== null && NEEDS[asked.screen]?.some((one) => !features.includes(one))) ? { screen: 'words', ...ALL_WORDS } : asked;
  useEffect(() => { if (route.screen !== 'group') setWelcome(false); }, [route.screen]);
  useLayoutEffect(() => {
    const place = route.screen === 'words' || route.screen === 'history' ? places.get(route.screen) : undefined;
    window.scrollTo({ top: place?.href === hrefOf(route) ? place.scroll : 0 });
  }, [route.screen]);
  const menu = [...MENU.slice(0, 1), ...(features?.includes(HELD_KEY_FEATURE) === true ? [HELD_MENU] : []), ...MENU.slice(1), ...(admin ? [ADMIN_MENU] : [])];
  const tabs = features?.includes(GROUP_FEATURE) === true ? [...TABS, GROUP_TAB] : TABS;
  const wide = route.screen === 'admin';

  return (
    <LocaleContext value={t}>
      <div data-meng-web className="isolate flex min-h-svh flex-col">
        {session.kind === 'loading' && <Loading />}
        {session.kind === 'failed' && <><TopBar onLocale={setLocale} /><main className="flex flex-1 flex-col justify-center pb-24"><Trouble code={session.code} onRetry={openSession} /></main></>}
        {session.kind === 'signed_out' && <SignIn meng={meng} code={session.code} invite={asked.screen === 'invite' ? asked.code : null} onLocale={setLocale} />}
        {session.kind === 'signed_in' && (
          <WebContext value={web}>
            <Header route={route} email={session.email} tabs={tabs} menu={menu} wide={wide} onLocale={setLocale} onSignOut={() => void meng.account.signOut().then(() => signedOut(null), () => signedOut(null))} />
            <main className={`mx-auto w-full flex-1 px-4 pt-8 pb-20 sm:px-6 ${wide ? 'max-w-6xl' : 'max-w-[760px]'}`}>
              {route.screen === 'words' && <WordsScreen view={route} />}
              {route.screen === 'word' && <WordScreen key={route.lemma ?? ''} lemma={route.lemma} />}
              {route.screen === 'history' && <HistoryScreen hidden={route.hidden} />}
              {route.screen === 'ai' && <AiScreen />}
              {route.screen === 'held' && (features === null ? <Loading /> : <HeldKeyScreen />)}
              {route.screen === 'group' && (features === null ? <Loading /> : <GroupScreen welcome={welcome} />)}
              {route.screen === 'invite' && (
                <InviteScreen key={route.code} code={route.code} email={session.email} onJoined={() => { setWelcome(true); window.location.hash = hrefOf({ screen: 'group' }); }} />
              )}
              {route.screen === 'sessions' && <SessionsScreen />}
              {route.screen === 'data' && <DataScreen />}
              {route.screen === 'admin' && <AdminScreen view={route} />}
            </main>
          </WebContext>
        )}
      </div>
    </LocaleContext>
  );
}

/** A click that opens the link in another tab or window leaves this one as it is. */
const elsewhere = (event: MouseEvent): boolean => event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

function Header({ route, email, tabs, menu, wide, onLocale, onSignOut }: {
  route: Route; email: string | null; tabs: typeof TABS; menu: typeof MENU; wide: boolean; onLocale: (locale: Locale) => void; onSignOut: () => void;
}) {
  const t = useT();
  const { places } = useWeb();
  const initial = (email ?? '?').charAt(0).toLocaleUpperCase();
  const inMenu = menu.some((item) => item.route.screen === route.screen);
  return (
    <header className="sticky top-0 z-10 border-b border-hair bg-paper/92 backdrop-blur-sm">
      <div className={`mx-auto flex h-15 w-full items-center gap-2 px-4 sm:gap-5 sm:px-6 ${wide ? 'max-w-6xl' : 'max-w-[760px]'}`}>
        <a href={hrefOf({ screen: 'words', ...ALL_WORDS })} onClick={(event) => { if (!elsewhere(event)) places.delete('words'); }} className="shrink-0 rounded-md max-[374px]:hidden" aria-label="Meng">
          <Logo height={24} className="max-sm:hidden" />
          <Logo mark height={28} className="sm:hidden" />
        </a>
        <nav className="flex gap-1" aria-label={t('web.nav.label')}>
          {tabs.map(({ route: target, label, screens }) => {
            const here = screens.includes(route.screen);
            return (
              <a key={label} href={hrefOf(target)} aria-current={here ? 'page' : undefined} data-meng-nav={target.screen}
                onClick={(event) => {
                  if (elsewhere(event)) return;
                  if (target.screen === 'words' || target.screen === 'history') places.delete(target.screen);
                  if (target.screen === route.screen) window.scrollTo({ top: 0 });
                }}
                className="inline-flex h-8 items-center rounded-lg px-3 text-sm font-medium whitespace-nowrap pointer-coarse:h-11 text-ink-soft transition-colors max-[419px]:px-2 max-[339px]:px-1.5 hover:bg-sunk hover:text-ink aria-[current=page]:bg-sunk aria-[current=page]:text-ink">
                {t(label)}
              </a>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <LocaleSwitch onChange={onLocale} />
          <DropdownMenu>
            <DropdownMenuTrigger render={<button type="button" />} aria-label={t('web.account')} data-meng-account
              className={`grid size-8 cursor-pointer place-items-center rounded-full text-[13px] font-medium pointer-coarse:size-11 transition-colors outline-none hover:bg-sunk-hover aria-expanded:bg-sunk-hover ${inMenu ? 'bg-ink text-paper hover:bg-ink aria-expanded:bg-ink' : 'bg-sunk text-ink'}`}>
              {initial}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="w-64 rounded-xl p-1" data-meng-account-menu>
              <DropdownMenuGroup>
                <DropdownMenuLabel className="grid gap-0 px-2.5 pt-2 pb-1.5">
                  <span className="text-xs font-medium text-ink-muted">{t('web.signedInAs')}</span>
                  <span className="truncate text-sm font-semibold text-ink" data-meng-email>{email ?? t('web.account')}</span>
                </DropdownMenuLabel>
              </DropdownMenuGroup>
              <DropdownMenuSeparator className="mx-[7px] bg-hair-soft" />
              {menu.map(({ route: target, label, icon: Icon }) => (
                <DropdownMenuItem key={label} className="min-h-9 gap-2.5 px-2.5 font-medium" data-meng-nav={target.screen}
                  render={<a href={hrefOf(target)} aria-current={route.screen === target.screen ? 'page' : undefined} />}>
                  <Icon className="text-ink-soft" />{t(label)}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator className="mx-[7px] bg-hair-soft" />
              <DropdownMenuItem className="min-h-9 gap-2.5 px-2.5 font-medium" render={<a href={SUPPORT_URL} target="_blank" rel="noopener noreferrer" />} data-meng-feedback>
                <MessageSquareHeart className="text-ink-soft" />{t('web.feedback')}
              </DropdownMenuItem>
              <DropdownMenuItem className="min-h-9 gap-2.5 px-2.5 font-medium" onClick={onSignOut} data-meng-menu-sign-out>
                <LogOut className="text-ink-soft" />{t('action.signOut')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}

/** The top of a page with nobody signed in. */
function TopBar({ onLocale }: { onLocale: (locale: Locale) => void }) {
  return (
    <div className="mx-auto flex h-15 w-full max-w-[760px] items-center justify-between px-4 sm:px-6">
      <Logo height={24} />
      <LocaleSwitch onChange={onLocale} />
    </div>
  );
}

/** `invite`: the code of the invite link that brought the visitor here. */
function SignIn({ meng, code, invite, onLocale }: { meng: MengLibrary; code: string | null; invite: string | null; onLocale: (locale: Locale) => void }) {
  const t = useT();
  const expired = code === 'session_expired';
  return (
    <section data-meng-screen="sign-in" className="flex min-h-svh flex-col">
      <TopBar onLocale={onLocale} />
      <div className="mx-auto flex w-full max-w-[440px] flex-1 flex-col items-center justify-center gap-4 px-4 pb-24 text-center">
        {invite !== null ? <InviteWelcome meng={meng} code={invite} /> : (
          <>
            <Mascot pose={expired ? 'think' : 'happy'} size={128} />
            <h1 className="text-2xl leading-8 font-semibold text-balance">{t(expired ? 'web.signIn.expiredTitle' : 'web.signIn.title')}</h1>
            <p className="text-[15px] leading-[22px] text-ink-soft text-pretty" data-meng-error={expired ? code : undefined}>{t(expired ? 'web.signIn.expired' : 'web.signIn.body')}</p>
            <Button size="lg" className="mt-2 px-5" onClick={() => void meng.account.signIn()} data-meng-sign-in>{t('action.signInGoogle')}</Button>
            <p className="max-w-[340px] text-[13px] leading-5 text-ink-muted text-pretty">{t('web.signIn.privacy')}</p>
          </>
        )}
      </div>
    </section>
  );
}
