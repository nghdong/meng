import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ChartColumn, Database, KeyRound, LogOut, MessageSquareHeart, MonitorSmartphone, Sparkles } from 'lucide-react';
import type { MengLibrary } from '@meng/client';
import { HELD_KEY_FEATURE } from '@meng/domain';
import { Button } from '@meng/ui/components/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@meng/ui/components/dropdown-menu';
import { Logo, Mascot } from '@meng/ui/components/mascot';
import type { Locale, MessageKey } from '@meng/ui/i18n';
import type { Route } from './route.ts';
import { hrefOf, routeOf } from './route.ts';
import { AdminScreen } from './screens/admin.tsx';
import { DataScreen } from './screens/data.tsx';
import { HistoryScreen } from './screens/history.tsx';
import { AiScreen } from './screens/ai.tsx';
import { HeldKeyScreen } from './screens/held-key.tsx';
import { SessionsScreen } from './screens/sessions.tsx';
import { WordScreen } from './screens/word.tsx';
import { WordsScreen } from './screens/words.tsx';
import { LocaleContext, LocaleSwitch, useLocale, useT } from './locale.tsx';
import { ErrorNote, Loading } from './show.tsx';
import type { Web } from './use.ts';
import { WebContext, codeOf } from './use.ts';

type Session = { kind: 'loading' } | { kind: 'signed_out'; code: string | null } | { kind: 'signed_in'; email: string | null; admin: boolean };

const SUPPORT_URL = 'https://meng.nguyenhuydong.com/support';

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
};
const useRoute = (): Route => routeOf(useSyncExternalStore(subscribe, () => window.location.hash));

/** Every day: the words and the history. Once in a while: the rest, behind the account button. */
const TABS: Array<{ route: Route; label: MessageKey; screens: Route['screen'][] }> = [
  { route: { screen: 'words' }, label: 'web.nav.words', screens: ['words', 'word'] },
  { route: { screen: 'history' }, label: 'nav.history', screens: ['history'] },
];
const MENU: Array<{ route: Route; label: MessageKey; icon: typeof Sparkles }> = [
  { route: { screen: 'ai' }, label: 'nav.ai', icon: Sparkles },
  { route: { screen: 'sessions' }, label: 'nav.sessions', icon: MonitorSmartphone },
  { route: { screen: 'data' }, label: 'web.nav.data', icon: Database },
];
/** Shown only where the server keeps keys (`HELD_KEY_FEATURE`). */
const HELD_MENU: (typeof MENU)[number] = { route: { screen: 'held' }, label: 'nav.held', icon: KeyRound };
/** Shown only to an account that /v1/me calls an admin. */
const ADMIN_MENU: (typeof MENU)[number] = { route: { screen: 'admin', tab: 'numbers' }, label: 'nav.admin', icon: ChartColumn };

export function App({ meng }: { meng: MengLibrary }) {
  const [session, setSession] = useState<Session>({ kind: 'loading' });
  const asked = useRoute();
  const [t, setLocale] = useLocale();
  const signedOut = useCallback((code: string | null) => setSession({ kind: 'signed_out', code }), []);
  const [holdsKeys, setHoldsKeys] = useState<boolean | null>(null);
  const web = useMemo<Web>(() => ({ meng, signedOut }), [meng, signedOut]);

  useEffect(() => {
    meng.account.me().then(
      ({ principal }) => setSession(principal.kind === 'user' ? { kind: 'signed_in', email: principal.email, admin: principal.admin === true } : { kind: 'signed_out', code: null }),
      (error: unknown) => setSession({ kind: 'signed_out', code: codeOf(error) }),
    );
  }, [meng]);
  const signedIn = session.kind === 'signed_in';
  useEffect(() => {
    if (!signedIn) return;
    meng.config().then(({ api }) => setHoldsKeys(api.features.includes(HELD_KEY_FEATURE)), () => setHoldsKeys(false));
  }, [meng, signedIn]);
  const admin = session.kind === 'signed_in' && session.admin;
  /** For anyone but the admin, `#/admin` is an unknown page like any other, so it opens the words and says nothing about an admin page. */
  const route: Route = (asked.screen === 'admin' && !admin) || (asked.screen === 'held' && holdsKeys === false) ? { screen: 'words' } : asked;
  useEffect(() => { window.scrollTo({ top: 0 }); }, [route.screen]);
  const menu = [...MENU.slice(0, 1), ...(holdsKeys === true ? [HELD_MENU] : []), ...MENU.slice(1), ...(admin ? [ADMIN_MENU] : [])];
  const wide = route.screen === 'admin';

  return (
    <LocaleContext value={t}>
      <div data-meng-web className="isolate flex min-h-svh flex-col">
        {session.kind === 'loading' && <Loading />}
        {session.kind === 'signed_out' && <SignIn meng={meng} code={session.code} onLocale={setLocale} />}
        {session.kind === 'signed_in' && (
          <WebContext value={web}>
            <Header route={route} email={session.email} menu={menu} wide={wide} onLocale={setLocale} onSignOut={() => void meng.account.signOut().then(() => signedOut(null), () => signedOut(null))} />
            <main className={`mx-auto w-full flex-1 px-4 pt-8 pb-20 sm:px-6 ${wide ? 'max-w-6xl' : 'max-w-[760px]'}`}>
              {route.screen === 'words' && <WordsScreen />}
              {route.screen === 'word' && <WordScreen key={route.lemma ?? ''} lemma={route.lemma} />}
              {route.screen === 'history' && <HistoryScreen />}
              {route.screen === 'ai' && <AiScreen />}
              {route.screen === 'held' && (holdsKeys === null ? <Loading /> : <HeldKeyScreen />)}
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

function Header({ route, email, menu, wide, onLocale, onSignOut }: {
  route: Route; email: string | null; menu: typeof MENU; wide: boolean; onLocale: (locale: Locale) => void; onSignOut: () => void;
}) {
  const t = useT();
  const initial = (email ?? '?').charAt(0).toLocaleUpperCase();
  const inMenu = menu.some((item) => item.route.screen === route.screen);
  return (
    <header className="sticky top-0 z-10 border-b border-hair bg-paper/92 backdrop-blur-sm">
      <div className={`mx-auto flex h-15 w-full items-center gap-2 px-4 sm:gap-5 sm:px-6 ${wide ? 'max-w-6xl' : 'max-w-[760px]'}`}>
        <a href={hrefOf({ screen: 'words' })} className="shrink-0 rounded-md max-[359px]:hidden" aria-label="Meng">
          <Logo height={24} className="max-sm:hidden" />
          <Logo mark height={28} className="sm:hidden" />
        </a>
        <nav className="flex gap-1" aria-label={t('web.nav.label')}>
          {TABS.map(({ route: target, label, screens }) => {
            const here = screens.includes(route.screen);
            return (
              <a key={label} href={hrefOf(target)} aria-current={here ? 'page' : undefined} data-meng-nav={target.screen}
                className="inline-flex h-8 items-center rounded-lg px-3 text-sm font-medium whitespace-nowrap pointer-coarse:h-11 text-ink-soft transition-colors max-[359px]:px-2 hover:bg-sunk hover:text-ink aria-[current=page]:bg-sunk aria-[current=page]:text-ink">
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

function SignIn({ meng, code, onLocale }: { meng: MengLibrary; code: string | null; onLocale: (locale: Locale) => void }) {
  const t = useT();
  const expired = code === 'session_expired';
  const shown = code === null || code === 'unauthenticated' || expired ? null : code;
  return (
    <section data-meng-screen="sign-in" className="flex min-h-svh flex-col">
      <div className="mx-auto flex h-15 w-full max-w-[760px] items-center justify-between px-4 sm:px-6">
        <Logo height={24} />
        <LocaleSwitch onChange={onLocale} />
      </div>
      <div className="mx-auto flex w-full max-w-[440px] flex-1 flex-col items-center justify-center gap-4 px-4 pb-24 text-center">
        <Mascot pose={expired ? 'think' : 'happy'} size={128} />
        <h1 className="text-2xl leading-8 font-semibold text-balance">{t(expired ? 'web.signIn.expiredTitle' : 'web.signIn.title')}</h1>
        <p className="text-[15px] leading-[22px] text-ink-soft text-pretty" data-meng-error={expired ? code : undefined}>{t(expired ? 'web.signIn.expired' : 'web.signIn.body')}</p>
        {shown !== null && <div className="w-full text-left"><ErrorNote code={shown} /></div>}
        <Button size="lg" className="mt-2 px-5" onClick={() => void meng.account.signIn()} data-meng-sign-in>{t('action.signInGoogle')}</Button>
        <p className="max-w-[340px] text-[13px] leading-5 text-ink-muted text-pretty">{t('web.signIn.privacy')}</p>
      </div>
    </section>
  );
}
