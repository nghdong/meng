import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, TriangleAlert } from 'lucide-react';
import { Button } from '@meng/ui/components/button';
import { Mascot } from '@meng/ui/components/mascot';
import type { Translate } from '@meng/ui/i18n';
import { errorText } from '@meng/ui/i18n';
import { KEYS } from '../storage.ts';
import { call, codeOf } from './call.ts';
import { BRING_MS, type SignIn, lostAtSignIn, pace, signingIn } from './sign-in-state.ts';

export { type SignIn, signingIn } from './sign-in-state.ts';

/** After this long in the Google step, say where the window may be hiding. */
export const SLOW_MS = 15_000;
const DONE_MS = 8_000;
const STORE_URL = 'https://chromewebstore.google.com/detail/akgeekfdaeghhjnjcdbfoggoomdbhnkh';

const extensionIdOf = (error: unknown): string | null => {
  const detail = typeof error === 'object' && error !== null && 'detail' in error ? (error as { detail?: unknown }).detail : null;
  const id = typeof detail === 'object' && detail !== null && 'extensionId' in detail ? (detail as { extensionId?: unknown }).extensionId : null;
  return typeof id === 'string' && id !== '' ? id : null;
};

/** The sign-in as the card shows it: `real` walked through step by step at the pace of `pace`. */
function usePaced(real: SignIn): SignIn {
  const [shown, setShown] = useState<{ state: SignIn; since: number }>(() => ({ state: real, since: Date.now() }));
  useEffect(() => {
    if (shown.state === real) return;
    const { next, wait } = pace(shown.state, shown.since, real, Date.now());
    const move = () => setShown((now) => (now === shown ? { state: next, since: next.kind === shown.state.kind ? shown.since : Date.now() } : now));
    if (wait === 0) return move();
    const timer = setTimeout(move, wait);
    return () => clearTimeout(timer);
  }, [real, shown]);
  return shown.state;
}

/** Runs one sign-in and follows its steps. The background writes the step to `chrome.storage.session` as the window moves on. */
export function useSignIn(onSignedIn: () => void): { state: SignIn; start: () => void; proceed: () => void; dismiss: () => void } {
  const [state, setState] = useState<SignIn>({ kind: 'idle' });
  const started = useRef(0);
  /** What the account keeps, once the user agreed to sign in past it, so the card counts only the lookups that stay. */
  const kept = useRef(0);
  const after = useRef(onSignedIn);
  after.current = onSignedIn;

  useEffect(() => {
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const changed = changes[KEYS.signInStep]?.newValue as { step?: unknown; at?: unknown } | undefined;
      if (area !== 'session' || changed === undefined || typeof changed.at !== 'number' || changed.at < started.current) return;
      const kind = changed.step === 'google' ? 'google' : changed.step === 'connecting' ? 'connecting' : null;
      if (kind !== null) setState((now) => (now.kind === 'opening' || now.kind === 'google' ? { kind, since: Date.now(), brought: now.brought } : now));
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);
  const shown = usePaced(state);
  useEffect(() => {
    if (shown.kind !== 'done') return;
    const timer = setTimeout(() => setState({ kind: 'idle' }), DONE_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  const proceed = useCallback(() => {
    started.current = Date.now();
    setState({ kind: 'opening', since: started.current, brought: 0 });
    // The guest's lookups are drafts until the first sync after sign-in sends them, so their count is what goes up to the library.
    const stays = (count: number): number => (kept.current > 0 ? Math.min(count, kept.current) : count);
    void call('pending').then(({ drafts }) => setState((now) => (signingIn(now) ? { ...now, brought: stays(drafts.open + drafts.ready) } : now)), () => {});
    const emailOf = async (): Promise<string | null> => {
      const me = await call('account.me').catch(() => null);
      return me?.principal.kind === 'user' ? me.principal.email : null;
    };
    call('account.signIn').then(async (result) => {
      if (result.status === 'refused') return setState({ kind: 'refused', email: await emailOf() });
      const email = await emailOf();
      setState((now) => ({ kind: 'done', email, brought: signingIn(now) ? now.brought : 0, ...(kept.current > 0 ? { kept: kept.current } : {}) }));
      after.current();
    }, (error: unknown) => setState({ kind: 'failed', code: codeOf(error), extensionId: extensionIdOf(error) }));
  }, []);
  /** Asks first when the account keeps fewer lookups than this device holds; otherwise opens the Google window at once. */
  const start = useCallback(() => {
    void Promise.all([call('pending'), call('config').catch(() => null)]).then(([pending, config]) => {
      const brought = pending.drafts.open + pending.drafts.ready;
      const cap = config?.lookupsKept ?? 0;
      kept.current = lostAtSignIn(pending.session, brought, cap) > 0 ? cap : 0;
      if (kept.current > 0) return setState({ kind: 'confirm', brought, kept: cap });
      proceed();
    }, () => proceed());
  }, [proceed]);
  const dismiss = useCallback(() => setState({ kind: 'idle' }), []);
  return { state: shown, start, proceed, dismiss };
}

/** The sign-in in words: what is happening, what the user does next, and how it ended. `hero`: the top card of the options page, which this
 *  card replaces while it speaks, so it has no frame of its own while it waits. `extra`: one more sentence when it is done. */
export function SignInCard({ t, state, hero = false, extra = null, library, onRetry, onProceed, onExport, onDismiss, onChangeServer, onOpenOptions }: {
  t: Translate; state: SignIn; hero?: boolean; extra?: string | null; library: string | null;
  onRetry: () => void; onProceed: () => void; onExport: () => void; onDismiss: () => void; onChangeServer: () => void; onOpenOptions: (() => void) | null;
}) {
  const [now, setNow] = useState(() => Date.now());
  const since = state.kind === 'google' ? state.since : null;
  useEffect(() => {
    if (since === null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, since + SLOW_MS - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [since]);
  if (state.kind === 'idle') return null;

  const bird = hero ? 96 : 64;
  const title = hero ? 'text-lg leading-6' : 'text-[15px] leading-[22px]';
  const frame = `meng-sign-in flex gap-3 rounded-xl px-4 py-4 ${hero ? 'gap-[18px] px-5 py-5' : ''}`;
  const beside = hero ? 'items-center' : 'items-start';
  const white = 'bg-surface hover:bg-surface-hover';

  if (state.kind === 'confirm') {
    return (
      <section role="alert" className={`${frame} ${beside} border border-note-line bg-note`} data-meng-sign-in-state="confirm">
        <Mascot pose="think" size={hero ? 80 : 56} />
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] leading-5 font-semibold">{t('signIn.capTitle', { kept: state.kept })}</h2>
          <p className="mt-0.5 text-ink-soft">{t('signIn.capBody', { n: state.brought, kept: state.kept, lost: state.brought - state.kept })}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" className={white} onClick={onExport} data-meng-sign-in-export>{t('signIn.capExport')}</Button>
            <Button size="sm" variant="ghost" onClick={onProceed} data-meng-sign-in-proceed>{t('signIn.capProceed', { kept: state.kept })}</Button>
            <Button size="sm" variant="ghost" onClick={onDismiss}>{t('action.cancel')}</Button>
          </div>
        </div>
      </section>
    );
  }
  if (signingIn(state)) {
    const at = state.kind === 'opening' ? 0 : state.kind === 'google' ? 1 : 2;
    const slow = since !== null && now - since >= SLOW_MS;
    return (
      <section role="status" aria-live="polite" className={hero ? `meng-sign-in flex items-center gap-5 max-sm:flex-col max-sm:items-start` : `${frame} ${beside} border border-hair bg-surface`} data-meng-sign-in-state={state.kind}>
        <Mascot pose={at === 2 ? 'normal' : 'think'} size={hero ? 104 : bird} className="meng-bob max-sm:size-[72px]" />
        <div className="min-w-0 flex-1">
          <h2 className={`font-semibold ${title}`}>{t(at === 2 ? 'signIn.connectTitle' : 'signIn.waitTitle')}</h2>
          <p className="mt-1 text-ink-soft">{at === 2 ? (state.brought > 0 ? t('signIn.connectBodyCount', { n: state.brought }) : t('signIn.connectBody')) : t('signIn.waitBody')}</p>
          <ol className={`mt-3 flex text-[13px] leading-[18px] font-medium ${hero ? 'flex-wrap gap-x-5 gap-y-1.5' : 'flex-col gap-1.5'}`}>
            {(['signIn.stepOpen', 'signIn.stepPick', 'signIn.stepBring'] as const).map((key, index) => (
              <li key={key} className={`flex items-center gap-2.5 ${index < at ? 'text-jade' : index > at ? 'text-ink-muted' : ''}`} data-meng-sign-in-step={index < at ? 'done' : index === at ? 'now' : 'later'}>
                {index < at ? <span className="meng-pop grid size-5 place-items-center rounded-full bg-jade-soft"><Check className="size-3" aria-hidden /></span>
                  : index === at ? <span className="grid size-5 place-items-center rounded-full bg-yellow [&_i]:bg-on-yellow"><span className="meng-dots scale-[.6]" aria-hidden><i /><i /><i /></span></span>
                  : <span className="size-5 rounded-full border border-line" />}
                {t(key)}
                {index === 2 && at === 2 && state.brought > 0 && <BringCount t={t} total={state.brought} />}
              </li>
            ))}
          </ol>
          {at === 2 && <div className={`mt-2 h-1.5 overflow-hidden rounded-full bg-hair ${hero ? 'max-w-[360px]' : 'ml-[30px]'}`} aria-hidden><div className="meng-fill h-full rounded-full bg-jade" /></div>}
          {slow && <p className="mt-3 rounded-lg border border-note-line bg-note px-3 py-2 text-[13px] leading-[18px] text-ink-soft" data-meng-sign-in-slow>{t('signIn.slow')}</p>}
        </div>
        {hero && <Button size="lg" variant="secondary" disabled className="self-center max-sm:self-start">{t('signIn.waiting')} <span className="meng-dots" aria-hidden><i /><i /><i /></span></Button>}
      </section>
    );
  }
  if (state.kind === 'done') {
    // In the options card the welcome is one row of the card, under it the line above the free lookups: no box of its own inside the card (Đông, 20/12/2026).
    return (
      <section role="status" className={hero ? 'meng-sign-in meng-rise flex items-center gap-5 max-sm:flex-col max-sm:items-start'
        : `${frame} meng-rise flex-col items-center border border-cream-line bg-cream text-center`} data-meng-sign-in-state="done">
        <Mascot pose="cheer" size={hero ? 96 : 88} />
        <div className="min-w-0 flex-1">
          <h2 className={`font-semibold ${title}`}>{t('signIn.doneTitle')}</h2>
          <p className="mt-1 text-ink-soft">{[
            state.email === null ? null : t('signIn.doneAs', { email: state.email }),
            state.kept !== undefined ? t('signIn.doneKept', { kept: state.kept }) : state.brought > 0 ? t('signIn.doneBrought', { n: state.brought }) : t('signIn.doneBroughtNone'),
            extra,
          ].filter((part) => part !== null).join(' ')}</p>
          <div className={`mt-2.5 flex gap-2 ${hero ? 'justify-start' : 'justify-center'}`}>
            {library !== null && <Button size="sm" variant="secondary" className={hero ? undefined : white} render={<a href={`${library}/`} target="_blank" rel="noopener" />} nativeButton={false}>{t('signIn.openLibrary')}</Button>}
            <Button size="sm" variant="ghost" onClick={onDismiss}>{t('signIn.close')}</Button>
          </div>
        </div>
      </section>
    );
  }
  if (state.kind === 'refused') {
    return (
      <section role="alert" className={`${frame} border border-note-line bg-note`} data-meng-sign-in-state="refused">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] leading-5 font-semibold">{t('signIn.refusedTitle')}</h2>
          <p className="mt-0.5 text-ink-soft">{state.email === null ? t('signIn.refusedBody') : t('signIn.refusedBodyEmail', { email: state.email })}</p>
          {onOpenOptions !== null && <Button size="sm" variant="secondary" className={`mt-2.5 ${white}`} onClick={onOpenOptions}>{t('signIn.openOptions')}</Button>}
        </div>
      </section>
    );
  }
  if (state.code === 'extension_not_allowed') {
    return (
      <section role="alert" className={`${frame} items-start bg-red-soft`} data-meng-sign-in-state="not_allowed">
        <TriangleAlert className="mt-0.5 shrink-0 text-red-press" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] leading-5 font-semibold text-red-press">{errorText(t, state.code)}</h2>
          <p className="mt-0.5">{t('signIn.notAllowedBody')}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" className={white} render={<a href={STORE_URL} target="_blank" rel="noopener" />} nativeButton={false}>{t('signIn.store')}</Button>
            <Button size="sm" variant="ghost" onClick={onChangeServer}>{t('signIn.changeServer')}</Button>
          </div>
          {state.extensionId !== null && <p className="mt-2 text-xs text-ink-muted select-all" data-meng-extension-id>{t('signIn.extensionId', { id: state.extensionId })}</p>}
        </div>
      </section>
    );
  }
  const offline = state.code === 'offline';
  const cancelled = state.code === 'sign_in_cancelled';
  return (
    <section role={cancelled ? 'status' : 'alert'} className={`${frame} ${beside} ${offline ? 'border border-hair bg-surface' : 'border border-note-line bg-note'}`} data-meng-sign-in-state={cancelled ? 'cancelled' : offline ? 'offline' : 'failed'} data-meng-error={state.code}>
      <Mascot pose={offline ? 'sleep' : 'normal'} size={hero ? 80 : 56} />
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] leading-5 font-semibold">{t(cancelled ? 'signIn.cancelledTitle' : offline ? 'signIn.offlineTitle' : 'signIn.failedTitle')}</h2>
        <p className="mt-0.5 text-ink-soft">{cancelled ? t('signIn.cancelledBody') : offline ? t('signIn.offlineBody') : errorText(t, state.code)}</p>
        <Button size="sm" variant="secondary" className={`mt-2.5 ${offline ? '' : white}`} onClick={onRetry} data-meng-sign-in-retry>{t(cancelled ? 'signIn.again' : 'action.retry')}</Button>
      </div>
    </section>
  );
}

/** Counts the lookups that go up to the library from none to all over the time the card shows that step. */
function BringCount({ t, total }: { t: Translate; total: number }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return setCount(total);
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const part = Math.min(1, (now - start) / (BRING_MS * 0.85));
      setCount(Math.round(total * part));
      if (part < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [total]);
  return <span className="ml-auto pl-2 tabular-nums" data-meng-sign-in-count>{t('signIn.bringCount', { n: count, total })}</span>;
}
