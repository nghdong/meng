import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { MengLibrary } from '@meng/client';
import { Button, buttonVariants } from '@meng/ui/components/button';
import { Spinner } from '@meng/ui/components/spinner';
import type { Locale, MessageKey } from '@meng/ui/i18n';
import type { Route } from './route.ts';
import { hrefOf, routeOf } from './route.ts';
import { AdminScreen } from './screens/admin.tsx';
import { DataScreen } from './screens/data.tsx';
import { HistoryScreen } from './screens/history.tsx';
import { AiScreen } from './screens/ai.tsx';
import { SessionsScreen } from './screens/sessions.tsx';
import { WordScreen } from './screens/word.tsx';
import { WordsScreen } from './screens/words.tsx';
import { LocaleContext, LocaleSwitch, useLocale, useT } from './locale.tsx';
import { ErrorNote } from './show.tsx';
import type { Web } from './use.ts';
import { WebContext, codeOf } from './use.ts';

type Session = { kind: 'loading' } | { kind: 'signed_out'; code: string | null } | { kind: 'signed_in'; email: string | null };

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
};
const useRoute = (): Route => routeOf(useSyncExternalStore(subscribe, () => window.location.hash));

const NAV: Array<{ route: Route; label: MessageKey; screens: Route['screen'][] }> = [
  { route: { screen: 'words' }, label: 'nav.words', screens: ['words', 'word'] },
  { route: { screen: 'history' }, label: 'nav.history', screens: ['history'] },
  { route: { screen: 'ai' }, label: 'nav.ai', screens: ['ai'] },
  { route: { screen: 'sessions' }, label: 'nav.sessions', screens: ['sessions'] },
  { route: { screen: 'data' }, label: 'nav.data', screens: ['data'] },
];
/** Shown only to an account the server answers on the admin routes. */
const ADMIN_NAV: (typeof NAV)[number] = { route: { screen: 'admin' }, label: 'nav.admin', screens: ['admin'] };

export function App({ meng }: { meng: MengLibrary }) {
  const [session, setSession] = useState<Session>({ kind: 'loading' });
  const route = useRoute();
  const [t, setLocale] = useLocale();
  const signedOut = useCallback((code: string | null) => setSession({ kind: 'signed_out', code }), []);
  const web = useMemo<Web>(() => ({ meng, signedOut }), [meng, signedOut]);
  const [admin, setAdmin] = useState(false);

  useEffect(() => {
    meng.account.me().then(
      ({ principal }) => setSession(principal.kind === 'user' ? { kind: 'signed_in', email: principal.email } : { kind: 'signed_out', code: null }),
      (error: unknown) => setSession({ kind: 'signed_out', code: codeOf(error) }),
    );
  }, [meng]);
  useEffect(() => {
    if (session.kind !== 'signed_in') return;
    let current = true;
    meng.admin.overview('day').then(() => { if (current) setAdmin(true); }, () => { if (current) setAdmin(false); });
    return () => { current = false; };
  }, [meng, session.kind]);
  const nav = admin || route.screen === 'admin' ? [...NAV, ADMIN_NAV] : NAV;

  return (
    <LocaleContext value={t}>
      <div data-meng-web className={`isolate mx-auto flex min-h-svh flex-col gap-6 p-4 sm:p-8 ${route.screen === 'admin' && session.kind === 'signed_in' ? 'max-w-6xl' : 'max-w-3xl'}`}>
        {session.kind === 'loading' && <div className="flex justify-center p-8"><Spinner /></div>}
        {session.kind === 'signed_out' && <SignIn meng={meng} code={session.code} onLocale={setLocale} />}
        {session.kind === 'signed_in' && (
          <WebContext value={web}>
            <header className="flex flex-wrap items-center justify-between gap-3">
              <nav className="flex flex-wrap gap-1">
                {nav.map(({ route: target, label, screens }) => (
                  <a key={label} className={buttonVariants({ variant: screens.includes(route.screen) ? 'secondary' : 'ghost' })} href={hrefOf(target)} data-meng-nav={target.screen}>
                    {t(label)}
                  </a>
                ))}
              </nav>
              <div className="flex min-w-0 items-center gap-3">
                {session.email !== null && <span className="truncate text-sm text-muted-foreground">{session.email}</span>}
                <LocaleSwitch onChange={setLocale} />
              </div>
            </header>
            <main>
              {route.screen === 'words' && <WordsScreen />}
              {route.screen === 'word' && <WordScreen key={route.lemma ?? ''} lemma={route.lemma} />}
              {route.screen === 'history' && <HistoryScreen />}
              {route.screen === 'ai' && <AiScreen />}
              {route.screen === 'sessions' && <SessionsScreen />}
              {route.screen === 'data' && <DataScreen />}
              {route.screen === 'admin' && <AdminScreen />}
            </main>
          </WebContext>
        )}
      </div>
    </LocaleContext>
  );
}

function SignIn({ meng, code, onLocale }: { meng: MengLibrary; code: string | null; onLocale: (locale: Locale) => void }) {
  const t = useT();
  const shown = code === null || code === 'unauthenticated' ? null : code;
  return (
    <section data-meng-screen="sign-in" className="flex flex-col items-start gap-4 py-16">
      <div className="flex w-full items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">Meng</h1>
        <LocaleSwitch onChange={onLocale} />
      </div>
      <p className="text-muted-foreground">{t('signIn.intro')}</p>
      {shown !== null && <ErrorNote code={shown} />}
      <Button size="lg" onClick={() => void meng.account.signIn()} data-meng-sign-in>{t('action.signInGoogle')}</Button>
    </section>
  );
}
