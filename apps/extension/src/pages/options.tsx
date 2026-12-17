import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUp, Check, ChevronDown, ChevronRight, CircleAlert, Download, Eye, EyeOff, LifeBuoy, MessageSquare, MousePointer2, Plus, SlidersHorizontal, SquareArrowOutUpRight, User, X } from 'lucide-react';
import type { KeyCheck, PendingSummary } from '@meng/client';
import { exportFile } from '@meng/client';
import type { DevicePrefs } from '@meng/client/extension';
import type { Me, RemoteConfig } from '@meng/domain';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from '@meng/ui/components/alert-dialog';
import { Button } from '@meng/ui/components/button';
import { IconProvider } from '@meng/ui/components/icon-provider';
import { Input } from '@meng/ui/components/input';
import { Logo, Mascot } from '@meng/ui/components/mascot';
import { Spinner } from '@meng/ui/components/spinner';
import { Switch } from '@meng/ui/components/switch';
import type { Locale, Translate } from '@meng/ui/i18n';
import { LOCALES, LOCALE_NAMES, errorText, providerText } from '@meng/ui/i18n';
import { cn } from '@meng/ui/lib/utils';
import type { ContentRequest, ExtensionPrefs, OptionsSection } from '../protocol.ts';
import { QUICK_COMMAND } from '../protocol.ts';
import { readByokKeys, readDevicePrefs, writeByokKeys, writeDevicePrefs, writeExtensionPrefs } from '../storage.ts';
import { call, codeOf, logError, openReport, startPage, usePrefs, useTranslate } from './call.ts';
import { pasteShortcut } from './quick-state.ts';
import { SUPPORT_URL } from './report-state.ts';
import { SignInCard, useSignIn } from './sign-in.tsx';
import { lostAtSignIn } from './sign-in-state.ts';
import type { Hero, KeyProvider } from './options-state.ts';
import { KEY_PAGES, KEY_PROVIDERS, KEY_SHAPES, heroOf, isKeyProvider, maskOf, moveFirst, showsKeyTile, unsentOf } from './options-state.ts';
import './styles.css';

const SECTIONS: readonly OptionsSection[] = ['keys', 'account', 'lookup', 'advanced', 'help'];
const sectionOf = (hash: string): OptionsSection | null => {
  const name = hash.replace(/^#/, '');
  return (SECTIONS as readonly string[]).includes(name) ? name as OptionsSection : null;
};

const exportName = (now: Date): string =>
  `meng-export-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}.ndjson`;

async function exportDevice(): Promise<{ name: string; complete: boolean }> {
  let complete = true;
  const blob = await exportFile({
    exportPage: async (cursor) => {
      const page = await call('exportPage', cursor);
      complete &&= page.complete;
      return page;
    },
  });
  const name = exportName(new Date());
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { name, complete };
}

const NUMBER_LOCALES: Record<Locale, string> = { vi: 'vi-VN', en: 'en-US' };
const numberOf = (t: Translate, n: number): string => n.toLocaleString(NUMBER_LOCALES[t.locale]);
const timeOf = (t: Translate, at: number): string => new Date(at).toLocaleTimeString(t.locale === 'vi' ? 'vi-VN' : 'en-GB', { hour: '2-digit', minute: '2-digit' });

/** `me` is 'loading' until the first answer, null when it cannot be known. */
interface Loaded {
  device: DevicePrefs;
  saved: Partial<Record<KeyProvider, string>>;
  pending: PendingSummary;
  config: RemoteConfig | null;
}
type Form = { provider: KeyProvider; draft: string; reveal: boolean; checking: boolean; error: 'empty' | 'rejected' | null };
type Sticker = 'saved' | null;

function Options() {
  const prefs = usePrefs();
  const t = useTranslate(prefs);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [me, setMe] = useState<Me | null | 'loading'>('loading');
  /** The server refused to say, because too many devices behind this address asked for a guest token (`guest_grant`): it answered, so not "cannot reach". */
  const [meLimited, setMeLimited] = useState(false);
  const [faults, setFaults] = useState<ReadonlySet<KeyProvider>>(new Set());
  const [open, setOpen] = useState<OptionsSection | null>(() => sectionOf(location.hash));
  const [form, setForm] = useState<Form | null>(null);
  const [sticker, setSticker] = useState<Sticker>(null);
  const [unchecked, setUnchecked] = useState<KeyProvider | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<number | null>(null);
  const checked = useRef(false);
  useEffect(() => { if (trouble !== null) logError(trouble, 'options'); }, [trouble]);

  const reload = useCallback(async () => {
    const [device, saved, pending, config] = await Promise.all([
      readDevicePrefs(), readByokKeys(), call('pending'), call('config').catch(() => null),
    ]);
    setLoaded({ device, saved, pending, config });
    if (pending.session === 'expired') setMe(null);
    else {
      call('account.me').then((read) => {
        setMeLimited(false);
        setMe(read);
      }, (error: unknown) => {
        setMeLimited(codeOf(error) === 'guest_grant_limited');
        setMe(null);
      });
    }
    if (!checked.current) {
      checked.current = true;
      for (const provider of KEY_PROVIDERS) {
        const key = saved[provider];
        if (key === undefined) continue;
        void call('checkKey', provider, key).then((verdict) => {
          if (verdict === 'key_rejected') setFaults((held) => new Set([...held, provider]));
        }, () => {});
      }
    }
  }, []);
  useEffect(() => { reload().catch((error: unknown) => setTrouble(codeOf(error))); }, [reload]);
  useEffect(() => { document.title = t('options.title'); }, [t]);
  useEffect(() => {
    const follow = () => {
      const section = sectionOf(location.hash);
      if (section !== null) setOpen(section);
    };
    addEventListener('hashchange', follow);
    return () => removeEventListener('hashchange', follow);
  }, []);
  useEffect(() => {
    if (open === null) return;
    // The section is still folding open: scroll once it has its full height.
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = setTimeout(() => document.getElementById(`meng-${open}`)?.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' }), still ? 0 : REVEAL_MS);
    return () => clearTimeout(timer);
  }, [open]);

  const signing = useSignIn(() => { setOpen(null); void reload(); });

  if (prefs === null || loaded === null) {
    return trouble === null ? null : <main className="mx-auto max-w-[720px] p-6 text-sm text-ink-soft" data-meng-options data-meng-note={trouble}>{errorText(t, trouble)}</main>;
  }
  const { device, saved, pending, config } = loaded;
  const keys = device.byok.map((choice) => choice.provider).filter((provider): provider is KeyProvider => isKeyProvider(provider) && saved[provider] !== undefined);
  const hero = heroOf({ session: pending.session, keys, faults, me: me === 'loading' ? null : me });
  const email = me !== 'loading' && me?.principal.kind === 'user' ? me.principal.email : null;
  const quota = config?.quota ?? null;

  const openKeys = (provider: KeyProvider | null) => () => {
    setOpen('keys');
    setSticker(null);
    setForm(provider === null ? null : { provider, draft: '', reveal: false, checking: false, error: null });
  };
  const signIn = () => {
    setTrouble(null);
    signing.start();
  };
  const saveOrder = (order: readonly KeyProvider[], held: Partial<Record<KeyProvider, string>>) =>
    writeDevicePrefs({
      byok: order.filter((provider) => held[provider] !== undefined).map((provider) => ({ provider, model: device.byok.find((choice) => choice.provider === provider)?.model ?? null })),
    });
  const saveKey = async (current: Form) => {
    const draft = current.draft.trim();
    if (draft === '') return setForm({ ...current, error: 'empty' });
    setForm({ ...current, checking: true, error: null });
    const verdict: KeyCheck = await call('checkKey', current.provider, draft).catch(() => 'unreachable' as const);
    if (verdict === 'key_rejected') return setForm({ ...current, checking: false, error: 'rejected' });
    const held = { ...saved, [current.provider]: draft };
    await writeByokKeys(held);
    await saveOrder(keys.includes(current.provider) ? keys : [...keys, current.provider], held);
    setFaults((was) => new Set([...was].filter((one) => one !== current.provider)));
    setUnchecked(verdict === 'unreachable' ? current.provider : null);
    setForm(null);
    setSticker('saved');
    await reload();
  };
  const removeKey = async (provider: KeyProvider) => {
    const held = { ...saved };
    delete held[provider];
    await writeByokKeys(held);
    await saveOrder(keys, held);
    setFaults((was) => new Set([...was].filter((one) => one !== provider)));
    if (unchecked === provider) setUnchecked(null);
    setForm(null);
    setSticker(null);
    if (keys.length <= 1) setOpen(null);
    await reload();
  };
  const signOut = (leftover?: 'keep' | 'discard') => {
    call('account.signOut', ...(leftover === undefined ? [] : [{ leftover }] as const)).then(async (result) => {
      if (result.status === 'leftovers') return setLeaving(result.drafts + result.changes);
      setLeaving(null);
      setSticker(null);
      await reload();
    }, (error: unknown) => {
      setLeaving(null);
      setTrouble(codeOf(error));
    });
  };

  return (
    <main data-meng-options data-meng-session={pending.session} data-meng-replica={pending.replica} data-meng-hero={me === 'loading' ? 'loading' : hero.kind}
      className="isolate mx-auto grid max-w-[720px] grid-cols-[minmax(0,1fr)] gap-5 px-6 pt-7 pb-14 max-sm:px-3.5 max-sm:pt-5">
      <Header t={t} prefs={prefs} />
      <HeroCard t={t} hero={hero} loading={me === 'loading'} limited={meLimited} keys={keys} saved={saved} faults={faults} quota={quota} sticker={sticker} trouble={trouble}
        open={open === 'keys'} form={form} unchecked={unchecked}
        onSignIn={signIn} onOpenKeys={openKeys} onClose={() => { setOpen(null); setForm(null); }} onForm={setForm} onSave={(current) => void saveKey(current)}
        onMoveFirst={(provider) => void saveOrder(moveFirst(keys, provider), saved).then(reload)} onRemove={(provider) => void removeKey(provider)}
        onRetry={() => { setMe('loading'); void reload(); }}
        speaking={signing.state.kind === 'idle' ? null : (
          <SignInCard t={t} state={signing.state} hero library={device.backendUrl} onRetry={signIn} onProceed={signing.proceed} onDismiss={signing.dismiss}
            onExport={() => { signing.dismiss(); setOpen('advanced'); }}
            extra={t('signIn.doneDaily', { daily: numberOf(t, quota?.personalPerDay ?? 1000) })}
            onChangeServer={() => { signing.dismiss(); setOpen('advanced'); }} onOpenOptions={() => { signing.dismiss(); setOpen('account'); }} />
        )} />
      <Fold id="account" icon={<User />} title={t('options.account')} open={open === 'account'} onToggle={(next) => { setOpen(next ? 'account' : null); setForm(null); }}
        sub={pending.session === 'none' ? t('options.account.guestSub')
          : pending.session === 'expired' ? t('options.account.expiredSub', { email: email ?? t('options.account.you') })
          : pending.syncedAt === null ? t('options.account.userSubNever', { email: email ?? t('options.account.you') })
          : t('options.account.userSub', { email: email ?? t('options.account.you'), time: timeOf(t, pending.syncedAt) })}
        badge={pending.session === 'expired' ? <span className="rounded-full bg-red-deep px-2 py-0.5 text-xs font-bold text-white">{t('options.account.needSignIn')}</span> : null}>
        <AccountBody t={t} pending={pending} email={email} quota={quota} kept={config?.lookupsKept ?? 0} offerSignIn={!heroSignsIn(hero)} onSignIn={signIn} onSignOut={() => signOut()} onSynced={reload}
          library={device.backendUrl} />
      </Fold>
      <Fold id="lookup" icon={<MousePointer2 />} title={t('options.lookup')} open={open === 'lookup'} onToggle={(next) => { setOpen(next ? 'lookup' : null); setForm(null); }}
        sub={`${t('options.lookup.snapShort')}: ${prefs.snapToWord ? t('options.lookup.on') : t('options.lookup.off')} · ${t('options.lookup.aiShort')}: ${device.aiForWords ? t('options.lookup.on') : t('options.lookup.off')}`}>
        <LookupBody t={t} prefs={prefs} device={device} onDevice={(patch) => void writeDevicePrefs(patch).then(reload)} />
      </Fold>
      <Fold id="advanced" icon={<SlidersHorizontal />} title={t('options.advanced')} sub={t('options.advanced.sub')} open={open === 'advanced'} onToggle={(next) => { setOpen(next ? 'advanced' : null); setForm(null); }}>
        <AdvancedBody t={t} pending={pending} device={device} onDevice={(patch) => void writeDevicePrefs(patch).then(reload)} onMoved={reload} />
      </Fold>
      <Fold id="help" icon={<LifeBuoy />} title={t('options.help')} sub={t('options.help.sub')} open={open === 'help'} onToggle={(next) => { setOpen(next ? 'help' : null); setForm(null); }}
        badge={<span className="text-xs font-bold text-[#9a5b12]">{t('options.help.new')}</span>}>
        <HelpBody t={t} />
      </Fold>
      <footer className="flex flex-wrap justify-center gap-x-4 gap-y-1.5 pt-1 text-xs font-semibold text-ink-muted">
        <span>Meng {chrome.runtime.getManifest().version}</span>
        <a className="underline underline-offset-2 hover:text-red-deep" href={`${device.backendUrl}/`} target="_blank" rel="noopener">{t('options.foot.library')}</a>
        <a className="underline underline-offset-2 hover:text-red-deep" href={`${device.backendUrl}/privacy.html`} target="_blank" rel="noopener">{t('options.foot.privacy')}</a>
      </footer>
      <SignOutDialog t={t} count={leaving} onKeep={() => signOut('keep')} onDiscard={() => signOut('discard')} onCancel={() => setLeaving(null)} />
    </main>
  );
}

const heroSignsIn = (hero: Hero): boolean => hero.kind === 'guest' || hero.kind === 'trial_out' || hero.kind === 'expired';

function Header({ t, prefs }: { t: Translate; prefs: ExtensionPrefs }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <h1><Logo height={34} label="Meng" /></h1>
        <span className="rounded-full border border-hair bg-surface px-2.5 py-0.5 text-xs font-bold text-ink-soft">{t('options.badge')}</span>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
        {prefs.locale !== 'vi' && <span className="text-xs font-semibold text-ink-muted">{t('options.aiStaysVi')}</span>}
        <div role="radiogroup" aria-label={t('options.localeLabel')} className="flex rounded-lg bg-sunk p-0.5">
          {LOCALES.map((locale) => (
            <button key={locale} type="button" role="radio" aria-checked={prefs.locale === locale} data-meng-locale={locale}
              onClick={() => void writeExtensionPrefs({ locale })}
              className="h-8 rounded-md px-3 text-sm font-bold text-ink-soft transition-colors outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring aria-checked:bg-surface aria-checked:text-ink">
              {LOCALE_NAMES[locale]}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
}

interface HeroProps {
  t: Translate; hero: Hero; loading: boolean; limited: boolean; keys: KeyProvider[]; saved: Partial<Record<KeyProvider, string>>; faults: ReadonlySet<KeyProvider>;
  quota: RemoteConfig['quota']; sticker: Sticker; trouble: string | null; open: boolean; form: Form | null; unchecked: KeyProvider | null;
  onSignIn(): void; onOpenKeys(provider: KeyProvider | null): () => void; onClose(): void; onForm(form: Form | null): void; onSave(form: Form): void;
  onMoveFirst(provider: KeyProvider): void; onRemove(provider: KeyProvider): void; onRetry(): void;
  /** While a sign-in speaks, it takes the place of the card's head: one bird, one voice, and no second invitation to sign in. */
  speaking: ReactNode;
}

function HeroCard(props: HeroProps) {
  const { t, hero, loading, keys, quota, sticker, trouble, open } = props;
  const daily = numberOf(t, quota?.personalPerDay ?? 1000);
  const name = hero.fault === null ? '' : providerText(t, hero.fault);
  const n = numberOf(t, hero.left ?? 0);
  const limit = numberOf(t, hero.fund?.limit ?? 0);
  const time = hero.fund?.resetsAt == null ? '' : timeOf(t, hero.fund.resetsAt);
  const text: Record<Hero['kind'], { h: string; p: string; cta?: [string, () => void] }> = {
    user: { h: t('options.hero.user', { n }), p: t('options.hero.userBody', { limit }) },
    guest: { h: t('options.hero.guest', { n }), p: t('options.hero.guestBody', { daily }), cta: [t('action.signInGoogle'), props.onSignIn] },
    own: { h: t('options.hero.own'), p: t('options.hero.ownBody') },
    out: { h: t('options.hero.out'), p: t('options.hero.outBody', { time }), cta: [t('options.cta.ownKey'), props.onOpenKeys('google')] },
    trial_out: { h: t('options.hero.trialOut'), p: t('options.hero.trialOutBody', { daily }), cta: [t('action.signInGoogle'), props.onSignIn] },
    fault: { h: t('options.hero.fault', { name }), p: t('options.hero.faultBody', { name }), cta: [t('options.cta.fix'), props.onOpenKeys(hero.fault)] },
    expired: { h: t('options.hero.expired'), p: t('options.hero.expiredBody'), cta: [t('options.cta.again'), props.onSignIn] },
    none: { h: t('options.hero.none'), p: t('options.hero.noneBody'), cta: [t('options.cta.addKey'), props.onOpenKeys('google')] },
    unknown: { h: t('options.hero.unknown'), p: t(props.limited ? 'options.hero.busyBody' : 'options.hero.unknownBody'), cta: [t('options.cta.retry'), props.onRetry] },
  };
  const said = text[hero.kind];
  const shownSticker = hero.kind === 'fault' || hero.kind === 'expired' ? null : sticker;
  // The key editor carries its own primary button, so the card's red button steps aside while it is open.
  const cta = open ? undefined : said.cta;
  return (
    <section aria-label={t('options.heroLabel')} className="grid gap-5 rounded-2xl border border-hair bg-card p-6 max-sm:p-4.5">
      {props.speaking !== null ? props.speaking : <div className="flex items-start gap-5 max-sm:flex-col max-sm:gap-2.5">
        <Mascot pose={shownSticker !== null ? 'cheer' : hero.pose} size={104} className="max-sm:size-[72px]" />
        <div className={cn('grid min-w-0 flex-1 justify-items-start gap-2', loading && 'invisible')} data-meng-hero-text>
          {shownSticker !== null && (
            <span className="rounded-full bg-yellow px-2.5 py-0.5 text-xs font-extrabold text-ink" data-meng-sticker={shownSticker}>
              {t('options.sticker.saved')}
            </span>
          )}
          <h2 className="text-[28px] leading-9 font-extrabold tracking-[-0.01em] text-balance max-sm:text-[24px] max-sm:leading-8">{said.h}</h2>
          <p className="text-base leading-6 text-pretty text-ink-soft">{said.p}</p>
          {cta !== undefined && (
            <Button className="mt-1.5" size="lg" onClick={cta[1]} data-meng-cta={hero.kind} {...(heroSignsIn(hero) ? { 'data-meng-sign-in': '' } : {})}>{cta[0]}</Button>
          )}
          {trouble !== null && <p className="text-sm text-red-press" data-meng-note={trouble}>{errorText(t, trouble)}</p>}
        </div>
      </div>}
      <Tiles {...props} />
      {open && <KeyEditor {...props} />}
    </section>
  );
}

function Tiles({ t, hero, loading, limited, keys, saved, faults, open, onOpenKeys }: HeroProps) {
  const own = keys.length > 0;
  const fund = hero.fund;
  const left = hero.left ?? 0;
  const guest = fund?.owner === 'guest';
  const limit = fund?.limit ?? 0;
  const time = fund?.resetsAt == null ? '' : timeOf(t, fund.resetsAt);
  const expired = hero.kind === 'expired';
  const badge = own ? t('options.tile.standby') : expired ? t('options.tile.paused') : fund === null ? t('options.tile.none') : left === 0 ? t('options.tile.usedUp') : t('options.tile.inUse');
  const caption = own ? t('options.tile.capStandby') : expired ? t('options.tile.capExpired')
    : hero.kind === 'unknown' ? t(limited ? 'options.tile.capBusy' : 'options.tile.capUnknown') : fund === null ? t('options.tile.capNone')
    : guest ? (left === 0 ? t('options.tile.capGuestOut') : t('options.tile.capGuest'))
    : left === 0 ? t('options.tile.capOut', { time }) : t('options.tile.capUser', { time });
  const tile = 'grid content-start gap-2.5 rounded-2xl border p-4';
  const both = showsKeyTile(hero, keys);
  const free = (
      <div className={cn(tile, own || fund === null || expired ? 'border-hair bg-card' : 'border-cream-line bg-cream')} data-meng-tile="free">
        <div className="flex min-h-6.5 items-center justify-between gap-2">
          <b className="text-xs font-extrabold tracking-[0.06em] text-ink-soft uppercase">{t('options.tile.free')}</b>
          <TileBadge tone={own || expired || fund === null ? 'plain' : left === 0 ? 'red' : 'ink'}>{badge}</TileBadge>
        </div>
        {/* The number and the meter keep their place while the count is on its way, so the sections below do not jump when it lands. */}
        {loading && <div aria-hidden className="grid gap-2.5"><div className="h-11" /><div className="h-2.5 rounded-full bg-sunk" /></div>}
        {fund !== null && !loading && (
          <>
            <div className="flex flex-wrap items-baseline gap-2" data-meng-left={left}>
              <span className="text-[44px] leading-11 font-extrabold tracking-[-0.01em]">{numberOf(t, left)}</span>
              <span className="text-sm font-bold text-ink-soft">{t(guest ? 'options.tile.ofTrial' : 'options.tile.ofDay', { limit: numberOf(t, limit) })}</span>
            </div>
            <div role="img" aria-label={t('options.tile.meter', { n: numberOf(t, left), limit: numberOf(t, limit) })} className="h-2.5 overflow-hidden rounded-full bg-sunk">
              <span className={cn('block h-full rounded-full', limit > 0 && left / limit < 0.05 ? 'bg-red' : 'bg-amber')} style={{ width: `${limit === 0 ? 0 : Math.round((left / limit) * 100)}%` }} />
            </div>
          </>
        )}
        <p className="text-sm text-ink-soft">{caption}</p>
      </div>
  );
  if (!both) {
    return (
      <div className="grid gap-3">
        {free}
        {!open && <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-xl bg-paper px-4 py-2.5 text-sm text-ink-soft" data-meng-tile="more">
          <span>{t('options.tile.more')}</span>
          <Button variant="link" size="sm" className="h-auto px-0 font-bold text-ink underline underline-offset-3 hover:text-red-deep" onClick={onOpenKeys('google')} data-meng-add-key>{t('options.tile.moreCta')}<ChevronRight /></Button>
        </div>}
      </div>
    );
  }
  return (
    <div className="relative grid grid-cols-2 gap-7 max-sm:grid-cols-1 max-sm:gap-3">
      {free}
      <div className={cn(tile, own ? 'border-cream-line bg-cream' : 'border-[1.5px] border-dashed border-[#c4b190] bg-transparent')} data-meng-tile="key">
        <div className="flex min-h-6.5 items-center justify-between gap-2">
          <b className="text-xs font-extrabold tracking-[0.06em] text-ink-soft uppercase">{t('options.tile.key')}</b>
          {own && <TileBadge tone={hero.kind === 'fault' ? 'red' : 'ink'}>{hero.kind === 'fault' ? t('options.tile.needFix') : t('options.tile.inUse')}</TileBadge>}
        </div>
        {own ? (
          <>
            <div className="grid gap-1.5">
              {keys.map((provider, index) => (
                <div key={provider} className="flex items-center gap-2 text-[15px] leading-5 font-bold">
                  <Count n={index + 1} />
                  <span>{providerText(t, provider)}</span>
                  <span className="font-mono text-[13px] font-semibold text-ink-soft">{maskOf(saved[provider] ?? '')}</span>
                  {faults.has(provider) && <CircleAlert className="text-red-press" aria-hidden />}
                </div>
              ))}
            </div>
            <Button variant="secondary" size="sm" className="justify-self-start" onClick={onOpenKeys(null)} data-meng-manage-keys>{t('options.keys.manage')}</Button>
          </>
        ) : (
          <>
            <p className="text-sm text-ink-soft">{t('options.tile.keyNone')}</p>
            <Button variant="secondary" size="sm" className="justify-self-start" onClick={onOpenKeys('google')} data-meng-add-key>{t('options.tile.howTo')}</Button>
          </>
        )}
      </div>
      <span aria-hidden className="absolute top-1/2 left-1/2 grid h-6.5 -translate-1/2 place-items-center rounded-full border border-hair bg-surface px-2.5 text-[11px] font-extrabold tracking-[0.06em] uppercase max-sm:hidden">
        {t('options.tile.or')}
      </span>
    </div>
  );
}

function TileBadge({ tone, children }: { tone: 'plain' | 'ink' | 'red'; children: ReactNode }) {
  const tones = { plain: 'bg-sunk text-ink-soft', ink: 'bg-ink text-yellow', red: 'bg-red-deep text-white' };
  return <span className={cn('rounded-full px-2 py-0.5 text-xs font-bold whitespace-nowrap', tones[tone])}>{children}</span>;
}
const Count = ({ n }: { n: number }) => <span className="grid size-5 shrink-0 place-items-center rounded-full bg-sunk text-[11px] font-extrabold">{n}</span>;

function KeyEditor({ t, keys, saved, faults, form, unchecked, onClose, onForm, onSave, onMoveFirst, onRemove, onOpenKeys }: HeroProps) {
  const own = keys.length > 0;
  const adding = form !== null && !keys.includes(form.provider);
  const other = KEY_PROVIDERS.find((provider) => !keys.includes(provider)) ?? null;
  return (
    <div id="meng-keys" className="grid gap-4 border-t border-hair pt-5" data-meng-keys>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-xl leading-6.5 font-extrabold">{own ? t('options.keys.manage') : t('options.keys.addTitle')}</h3>
        <Button variant="ghost" size="icon-sm" aria-label={t('options.close')} onClick={onClose}><X /></Button>
      </div>
      {!own && <p className="text-sm text-ink-soft">{t('options.keys.intro')}</p>}
      {own && (
        <div className="grid gap-2.5">
          {keys.map((provider, index) => {
            const bad = faults.has(provider);
            const role = bad ? t('options.tile.needFix') : keys.length === 1 ? t('options.keys.roleOnly') : index === 0 ? t('options.keys.roleFirst') : t('options.keys.roleBackup');
            return (
              <div key={provider} className={cn('flex flex-wrap items-center gap-2.5 rounded-xl border px-3 py-2.5', bad ? 'border-[#efb7a8] bg-red-soft' : 'border-hair bg-surface')} data-meng-key-row={provider} data-meng-bad={bad}>
                <Count n={index + 1} />
                <span className="grid leading-tight"><b className="font-extrabold">{providerText(t, provider)}</b><span className="text-xs text-ink-soft">{t(`provider.${provider}.by`)}</span></span>
                <span className="font-mono text-[13px] font-semibold text-ink-soft">{maskOf(saved[provider] ?? '')}</span>
                <TileBadge tone={bad ? 'red' : index === 0 ? 'ink' : 'plain'}>{role}</TileBadge>
                <span className="min-w-0 flex-1" />
                {index > 0 && <Button variant="ghost" size="sm" onClick={() => onMoveFirst(provider)} data-meng-key-first={provider}><ArrowUp />{t('options.keys.moveUp')}</Button>}
                <Button variant="secondary" size="sm" onClick={onOpenKeys(provider)} data-meng-key-edit={provider}>{t('options.keys.edit')}</Button>
                <Button variant="ghost" size="sm" onClick={() => onRemove(provider)} data-meng-key-remove={provider}>{t('options.keys.remove')}</Button>
                {bad && (
                  <div className="flex basis-full items-start gap-2 text-sm text-red-press">
                    <CircleAlert className="mt-0.5" aria-hidden /><span className="font-bold">{t('options.keys.badRow', { name: providerText(t, provider) })}</span>
                  </div>
                )}
                {!bad && unchecked === provider && <p className="basis-full text-sm text-ink-soft" data-meng-unchecked>{t('options.keys.unchecked', { name: providerText(t, provider) })}</p>}
              </div>
            );
          })}
          <p className="text-sm text-ink-soft">{keys.length > 1 ? t('options.keys.noteTwo') : t('options.keys.noteOne')}</p>
        </div>
      )}
      {keys.length === 1 && form === null && other !== null && (
        <Button variant="secondary" size="sm" className="justify-self-start" onClick={onOpenKeys(other)} data-meng-add-backup><Plus />{t('options.keys.addBackup')}</Button>
      )}
      {form !== null && <KeyForm t={t} form={form} adding={adding} pick={!own} onForm={onForm} onSave={onSave} onCancel={() => (own ? onForm(null) : onClose())} />}
    </div>
  );
}

function KeyForm({ t, form, adding, pick, onForm, onSave, onCancel }: {
  t: Translate; form: Form; adding: boolean; pick: boolean; onForm(form: Form): void; onSave(form: Form): void; onCancel(): void;
}) {
  const name = providerText(t, form.provider);
  return (
    <form className="grid gap-3.5" onSubmit={(event) => { event.preventDefault(); onSave(form); }}>
      {adding && <KeyShape t={t} provider={form.provider} />}
      {pick && (
        <div className="grid gap-1.5">
          <span className="text-sm font-bold">{t('options.keys.pick')}</span>
          <div role="radiogroup" aria-label={t('options.keys.pick')} className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
            {KEY_PROVIDERS.map((provider) => (
              <button key={provider} type="button" role="radio" aria-checked={form.provider === provider} data-meng-pick={provider}
                onClick={() => onForm({ ...form, provider, error: null })}
                className="grid content-start gap-1 rounded-xl border border-hair bg-surface px-3.5 py-3 text-left text-sm outline-none hover:bg-paper focus-visible:ring-2 focus-visible:ring-ring aria-checked:border-amber aria-checked:bg-cream aria-checked:outline aria-checked:outline-1 aria-checked:-outline-offset-2 aria-checked:outline-amber">
                <span className="flex flex-wrap items-center gap-2">
                  <b className="text-[15px] font-extrabold">{providerText(t, provider)}</b>
                  {provider === 'google' && <span className="rounded-full bg-yellow px-2 py-0.5 text-xs font-bold text-ink">{t('options.keys.freeTier')}</span>}
                </span>
                <span className="-mt-1 text-xs text-ink-soft">{t(`provider.${provider}.by`)}</span>
                <span className="text-ink-soft">{t(provider === 'google' ? 'options.keys.optGoogle' : 'options.keys.optAnthropic')}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {adding && <KeySteps t={t} provider={form.provider} />}
      <div className="grid gap-1.5">
        <label className="text-sm font-bold" htmlFor="meng-key-input">{t(form.provider === 'google' ? 'options.keys.labelGoogle' : 'options.keys.labelAnthropic')}</label>
        <div className="relative">
          <Input id="meng-key-input" type={form.reveal ? 'text' : 'password'} value={form.draft} autoComplete="off" spellCheck={false} autoFocus
            placeholder={adding ? t('options.keys.placeholderNew') : t('options.keys.placeholderEdit')} aria-invalid={form.error !== null}
            onChange={(event) => onForm({ ...form, draft: event.target.value, error: null })} className="h-10 bg-surface pr-11 font-mono placeholder:font-sans" data-meng-key-input={form.provider} />
          <Button type="button" variant="ghost" size="icon-sm" className="absolute top-1 right-1" aria-label={form.reveal ? t('options.keys.hide') : t('options.keys.show')} aria-pressed={form.reveal}
            onClick={() => onForm({ ...form, reveal: !form.reveal })}>{form.reveal ? <EyeOff /> : <Eye />}</Button>
        </div>
        {form.error !== null && (
          <span className="flex items-start gap-1.5 text-sm text-red-press" data-meng-key-error={form.error}>
            <CircleAlert className="mt-0.5 shrink-0" aria-hidden />{form.error === 'empty' ? t('options.keys.errEmpty') : t('options.keys.errRejected', { name })}
          </span>
        )}
        {form.provider === 'google' && <span className="text-xs text-ink-soft">{t('options.keys.googleFree')}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={form.checking} className="bg-yellow text-ink hover:bg-[#f5c52a] active:bg-[#f5c52a]" data-meng-key-save>{form.checking ? <><Spinner />{t('options.keys.checking')}</> : t('options.keys.save')}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>{t('options.keys.cancel')}</Button>
        <span className="min-w-0 flex-1" />
        {adding ? <span className="text-sm text-ink-soft">{t('options.keys.stays')}</span> : (
          <>
            <a className="inline-flex items-center gap-1 text-sm font-bold text-ink underline underline-offset-3 hover:text-red-deep" href={KEY_PAGES[form.provider]} target="_blank" rel="noopener" data-meng-key-page={form.provider}>
              {t(form.provider === 'google' ? 'options.keys.whereGoogle' : 'options.keys.whereAnthropic')}<SquareArrowOutUpRight className="size-3.5" aria-hidden />
            </a>
          </>
        )}
      </div>
    </form>
  );
}

/** What a key of this vendor starts with, so a newcomer can tell they copied the right string. */
const KeyShape = ({ t, provider }: { t: Translate; provider: KeyProvider }) => (
  <p className="flex flex-wrap items-center gap-2 rounded-lg bg-paper px-3 py-2 text-sm text-ink-soft" data-meng-key-shape={provider}>
    {t('options.keys.looks')}<code className="rounded-md border border-hair bg-surface px-1.5 py-0.5 font-mono text-[13px] font-semibold text-ink">{KEY_SHAPES[provider]}</code>
  </p>
);

/** The three steps to get a key of this vendor, for someone adding a first one. */
function KeySteps({ t, provider }: { t: Translate; provider: KeyProvider }) {
  const [before, after = ''] = t(`options.keys.step1.${provider}`).split('{site}');
  const steps: ReactNode[] = [
    <>{before}<a className="inline-flex items-center gap-1 font-bold text-ink underline underline-offset-3 hover:text-red-deep" href={KEY_PAGES[provider]} target="_blank" rel="noopener" data-meng-key-page={provider}>
      {t(`options.keys.site.${provider}`)}<SquareArrowOutUpRight className="size-3.5" aria-hidden /></a>{after}</>,
    t(`options.keys.step2.${provider}`),
    t('options.keys.step3'),
  ];
  return (
    <ol className="grid gap-2" data-meng-key-steps={provider}>
      {steps.map((step, index) => (
        <li key={index} className="flex items-start gap-2.5 text-sm"><span className="mt-px grid size-5.5 shrink-0 place-items-center rounded-full bg-ink text-[11px] font-extrabold text-yellow">{index + 1}</span><span>{step}</span></li>
      ))}
    </ol>
  );
}

/** Matches the transition of `.meng-reveal` in the shared stylesheet of `@meng/ui`. */
const REVEAL_MS = 240;

/** True while `open`, and for one closing transition after it: the body of a fold stays mounted until it has folded shut. */
function useLinger(open: boolean): boolean {
  const [held, setHeld] = useState(open);
  useEffect(() => {
    if (open) {
      setHeld(true);
      return;
    }
    const timer = setTimeout(() => setHeld(false), REVEAL_MS);
    return () => clearTimeout(timer);
  }, [open]);
  return open || held;
}

function Fold({ id, icon, title, sub, badge = null, open, onToggle, children }: {
  id: OptionsSection; icon: ReactNode; title: string; sub: string; badge?: ReactNode; open: boolean; onToggle(open: boolean): void; children: ReactNode;
}) {
  const mounted = useLinger(open);
  return (
    <section id={`meng-${id}`} className={cn('rounded-2xl border border-hair bg-card', !open && 'hover:bg-[#fffdf9]')}>
      <button type="button" aria-expanded={open} aria-controls={`meng-${id}-body`} onClick={() => onToggle(!open)} data-meng-fold={id}
        className="flex w-full items-center gap-4 rounded-2xl px-4 py-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className={cn('grid size-10 shrink-0 place-items-center rounded-full [&_svg]:size-5', open ? 'bg-yellow' : 'bg-cream')}>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-base leading-5.5 font-extrabold">{title}</span>
          <span className="block truncate text-sm text-ink-soft">{sub}</span>
        </span>
        {badge}
        <ChevronDown className={cn('size-5 shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none', open && 'rotate-180')} aria-hidden />
      </button>
      {mounted && (
        <div className="meng-reveal" data-open={open} inert={!open}>
          <div className="meng-reveal-inner">
            <div id={`meng-${id}-body`} className="mx-4 grid gap-4 border-t border-hair pt-4 pb-4.5 text-base leading-5.5">{children}</div>
          </div>
        </div>
      )}
    </section>
  );
}

function HelpBody({ t }: { t: Translate }) {
  const row = 'flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-xl bg-surface px-3.5 text-left font-bold outline-none hover:bg-sunk focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0';
  return (
    <div className="grid gap-2">
      <button type="button" className={cn(row, 'border border-hair')} data-meng-help-report
        onClick={() => openReport({ from: 'options', kind: 'bug', error: null, spot: null, url: null, lookup: null })}>
        <MessageSquare />{t('options.help.report')}
      </button>
      <a className={cn(row, 'border border-hair')} href={SUPPORT_URL} target="_blank" rel="noopener" data-meng-help-support>
        <LifeBuoy /><span className="flex-1">{t('options.help.support')}</span><SquareArrowOutUpRight className="text-ink-muted" />
      </a>
    </div>
  );
}

function AccountBody({ t, pending, email, quota, kept, offerSignIn, library, onSignIn, onSignOut, onSynced }: {
  t: Translate; pending: PendingSummary; email: string | null; quota: RemoteConfig['quota']; kept: number; offerSignIn: boolean; library: string;
  onSignIn(): void; onSignOut(): void; onSynced(): Promise<void>;
}) {
  const [sync, setSync] = useState<'idle' | 'busy' | 'done' | 'offline'>('idle');
  const run = () => {
    setSync('busy');
    call('sync').then(async ({ reachable }) => {
      setSync(reachable ? 'done' : 'offline');
      await onSynced();
    }, () => setSync('offline'));
  };
  const drafts = pending.drafts.open + pending.drafts.ready;
  const lost = lostAtSignIn(pending.session, drafts, kept);
  if (pending.session === 'none') {
    const perks = [
      t('options.account.perk1', { daily: numberOf(t, quota?.personalPerDay ?? 1000), trial: numberOf(t, quota?.guestLifetime ?? 30) }),
      t('options.account.perk2'), t('options.account.perk3'),
    ];
    return (
      <>
        <p className="font-extrabold">{t('options.account.guestLead')}</p>
        <ul className="grid gap-2">
          {perks.map((perk) => <li key={perk} className="flex items-start gap-2.5 text-[15px] leading-5.5"><Check className="mt-0.5 size-[18px] shrink-0 text-jade" aria-hidden />{perk}</li>)}
        </ul>
        {lost > 0 && (
          <div className="flex items-start gap-2.5 rounded-xl border border-[#f2d77a] bg-[#fff3c4] px-3.5 py-3 text-sm" data-meng-cap-note>
            <CircleAlert className="mt-0.5 shrink-0" aria-hidden />{t('signIn.capNote', { kept, n: drafts, lost })}
          </div>
        )}
        <Button variant="secondary" className="justify-self-start" onClick={onSignIn} {...(offerSignIn ? { 'data-meng-sign-in': '' } : {})}>{t('action.signInGoogle')}</Button>
      </>
    );
  }
  if (pending.session === 'expired') {
    const waiting = unsentOf(pending);
    return (
      <>
        <div className="flex items-start gap-2.5 rounded-xl border border-[#f2d77a] bg-[#fff3c4] px-3.5 py-3 text-sm">
          <CircleAlert className="mt-0.5 shrink-0" aria-hidden />
          <span><b className="font-extrabold">{t('options.account.expiredTitle')}</b> {waiting > 0 ? t('options.account.expiredBody', { n: numberOf(t, waiting) }) : t('options.account.expiredEmpty')}</span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-1" />
          <Button variant="ghost" size="sm" onClick={onSignOut} data-meng-sign-out>{t('action.signOut')}</Button>
        </div>
      </>
    );
  }
  const status = sync === 'busy' ? t('options.account.syncing') : sync === 'done' ? t('options.account.syncedNow') : sync === 'offline' ? t('options.account.syncOffline')
    : pending.syncedAt === null ? t('options.account.notSynced') : t('options.account.syncedAt', { time: timeOf(t, pending.syncedAt) });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <b className="font-extrabold">{email ?? t('options.account.you')}</b>
        <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold', sync === 'offline' ? 'bg-red-soft text-red-press' : 'bg-jade-soft text-jade')} data-meng-sync-state={sync}>
          {sync === 'busy' && <Spinner className="size-3" />}{status}
        </span>
      </div>
      <p className="text-sm text-ink-soft">{t('options.account.userBody')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" size="sm" disabled={sync === 'busy'} onClick={run} data-meng-sync>{t('options.account.syncNow')}</Button>
        <Button variant="secondary" size="sm" render={<a href={`${library}/`} target="_blank" rel="noopener" />} nativeButton={false}>
          {t('options.account.openLibrary')}<SquareArrowOutUpRight aria-hidden />
        </Button>
        <span className="min-w-0 flex-1" />
        <Button variant="ghost" size="sm" onClick={onSignOut} data-meng-sign-out>{t('action.signOut')}</Button>
      </div>
    </>
  );
}

function Setting({ id, title, body, checked, onChange, hook, children }: {
  id: string; title: string; body: string; checked: boolean; onChange(on: boolean): void; hook: string; children?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3.5">
      <Switch id={id} className="mt-0.5 data-checked:bg-ink [&>[data-checked]]:bg-yellow!" checked={checked} onCheckedChange={onChange} aria-labelledby={`${id}-title`} {...{ [`data-meng-${hook}`]: '' }} />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <label id={`${id}-title`} htmlFor={id} className="font-extrabold">{title}</label>
        <span className="text-sm text-ink-soft">{body}</span>
        {children}
      </div>
    </div>
  );
}

function LookupBody({ t, prefs, device, onDevice }: { t: Translate; prefs: ExtensionPrefs; device: DevicePrefs; onDevice(patch: Partial<DevicePrefs>): void }) {
  return (
    <>
      <Setting id="meng-snap" hook="snap" title={t('options.lookup.snap')} body={t('options.lookup.snapBody')} checked={prefs.snapToWord} onChange={(on) => void writeExtensionPrefs({ snapToWord: on })}>
        <span aria-hidden className="mt-1.5 inline-flex flex-wrap items-center gap-2.5 justify-self-start rounded-xl bg-sunk px-3 py-2 font-serif text-base text-[#222]">
          <span>re<span className="bg-[#c9ddf7]">lentl</span>ess</span>
          <span className="font-sans">→</span>
          <span className="underline decoration-[rgba(224,53,35,0.35)] decoration-1 underline-offset-4 hover:decoration-red hover:decoration-wavy hover:decoration-2">relentless</span>
        </span>
      </Setting>
      <hr className="border-hair" />
      <Setting id="meng-ai-words" hook="ai-words" title={t('options.lookup.ai')} body={t('options.lookup.aiBody')} checked={device.aiForWords} onChange={(on) => onDevice({ aiForWords: on })} />
      <hr className="border-hair" />
      <QuickSetting t={t} />
    </>
  );
}

const CLIPBOARD: chrome.permissions.Permissions = { permissions: ['clipboardRead'] };
/** Chrome's own page of extension shortcuts, the only place where a key can be changed. */
const SHORTCUTS_URL = 'chrome://extensions/shortcuts';
/** The quick lookup window: the key that opens it, and the one switch that lets Meng read the clipboard by itself when that key is pressed.
 *  The switch is the optional `clipboardRead` permission itself, so Chrome's answer is the only state: nothing is kept in the prefs. */
function QuickSetting({ t }: { t: Translate }) {
  const [shortcut, setShortcut] = useState<string | null>(null);
  const [auto, setAuto] = useState(false);
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    const read = (): void => {
      void chrome.commands.getAll().then((all) => setShortcut(all.find((one) => one.name === QUICK_COMMAND)?.shortcut ?? ''), () => {});
      void chrome.permissions.contains(CLIPBOARD).then(setAuto, () => {});
    };
    read();
    // The key is changed on Chrome's page, in another tab: read again when the person comes back.
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, []);
  const toggle = (on: boolean): void => {
    setDenied(false);
    // Chrome asks only inside the click, so nothing is awaited before `request`.
    const asked = on ? chrome.permissions.request(CLIPBOARD) : chrome.permissions.remove(CLIPBOARD).then((removed) => !removed);
    asked.then((granted) => { setAuto(granted); setDenied(on && !granted); }, () => setDenied(on));
  };
  const paste = pasteShortcut();
  return (
    <>
      <div className="grid gap-1.5" data-meng-quick-setting data-meng-quick-key={shortcut ?? ''}>
        <span className="font-extrabold">{t('options.quick')}</span>
        <p className="text-sm text-ink-soft">
          {shortcut === '' ? t('options.quick.noKey') : (() => {
            const [before, after = ''] = t('options.quick.body').split('{key}');
            return <>{before}<kbd className="inline-block rounded-md border border-b-2 border-[#d8c9b0] bg-surface px-1.5 font-sans text-xs leading-[18px] font-bold whitespace-nowrap text-ink">{shortcut ?? '…'}</kbd>{after}</>;
          })()}
        </p>
        <div className="flex flex-wrap gap-2 pt-0.5">
          <Button variant="secondary" size="sm" onClick={() => void chrome.runtime.sendMessage({ type: 'open_quick' } satisfies ContentRequest).catch(() => {})} data-meng-quick-open>{t('options.quick.open')}</Button>
          <Button variant="ghost" size="sm" onClick={() => void chrome.tabs.create({ url: SHORTCUTS_URL })} data-meng-quick-keys>
            {t('options.quick.change')}<SquareArrowOutUpRight aria-hidden />
          </Button>
        </div>
      </div>
      <Setting id="meng-auto-paste" hook="auto-paste" title={t('options.quick.auto')} body={t('options.quick.autoBody', { paste })} checked={auto} onChange={toggle}>
        {denied && <span className="text-sm font-semibold text-red-press" role="status" data-meng-auto-denied>{t('options.quick.autoDenied', { paste })}</span>}
      </Setting>
    </>
  );
}

function AdvancedBody({ t, pending, device, onDevice, onMoved }: {
  t: Translate; pending: PendingSummary; device: DevicePrefs; onDevice(patch: Partial<DevicePrefs>): void; onMoved(): Promise<void>;
}) {
  const [exported, setExported] = useState<{ name: string; complete: boolean } | 'busy' | null>(null);
  const [exportTrouble, setExportTrouble] = useState<string | null>(null);
  const [backend, setBackend] = useState(device.backendUrl);
  const [server, setServer] = useState<'idle' | 'saved' | string>('idle');
  const signedIn = pending.session !== 'none';
  const saveBackend = async () => {
    let origin: string;
    try {
      origin = new URL(backend).origin;
    } catch {
      return setServer('invalid_request');
    }
    if (!(await chrome.permissions.request({ origins: [`${origin}/*`] }))) return setServer('permission_denied');
    const config = await fetch(`${origin}/v1/config`).catch(() => null);
    if (config === null || !config.ok) return setServer('backend_unreachable');
    await writeDevicePrefs({ backendUrl: origin });
    await call('switchBackend');
    setServer('saved');
    await onMoved();
  };
  return (
    <>
      <div className="grid gap-2">
        <span className="font-extrabold">{t('options.export')}</span>
        <p className="text-sm text-ink-soft">{t('options.export.body')}</p>
        {pending.session === 'active' && pending.replica === 'partial' && exported === null && (
          <div className="flex items-start gap-2.5 rounded-xl border border-[#f2d77a] bg-[#fff3c4] px-3.5 py-3 text-sm"><CircleAlert className="mt-0.5 shrink-0" aria-hidden />{t('options.export.partial')}</div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" size="sm" disabled={exported === 'busy'} onClick={() => {
            setExported('busy');
            setExportTrouble(null);
            exportDevice().then(setExported, (error: unknown) => { setExported(null); setExportTrouble(codeOf(error)); });
          }} data-meng-export>{exported === 'busy' ? <Spinner /> : <Download />}{t('action.export')}</Button>
          {exported !== null && exported !== 'busy' && (
            <span className="rounded-full bg-jade-soft px-2 py-0.5 text-xs font-bold text-jade" data-meng-export-done={exported.name}>{t('export.done', { name: exported.name })}</span>
          )}
        </div>
        {exported !== null && exported !== 'busy' && !exported.complete && (
          <div className="flex items-start gap-2.5 rounded-xl border border-[#f2d77a] bg-[#fff3c4] px-3.5 py-3 text-sm" data-meng-export-incomplete><CircleAlert className="mt-0.5 shrink-0" aria-hidden />{t('options.export.partial')}</div>
        )}
        {exportTrouble !== null && <p className="text-sm text-red-press" data-meng-note={exportTrouble}>{errorText(t, exportTrouble)}</p>}
      </div>
      <hr className="border-hair" />
      <div className="grid gap-2">
        <label className="font-extrabold" htmlFor="meng-backend">{t('options.server')}</label>
        <p className="text-sm text-ink-soft">{signedIn ? t('options.server.locked') : t('options.server.body')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Input id="meng-backend" className="h-9 min-w-[220px] flex-1 bg-surface" value={backend} disabled={signedIn} data-meng-backend
            onChange={(event) => { setBackend(event.target.value); setServer('idle'); }} />
          {!signedIn && backend !== device.backendUrl && <Button variant="secondary" size="sm" onClick={() => void saveBackend().catch((error: unknown) => setServer(codeOf(error)))}>{t('options.server.save')}</Button>}
          {server === 'saved' && <span className="rounded-full bg-jade-soft px-2 py-0.5 text-xs font-bold text-jade">{t('options.server.saved')}</span>}
        </div>
        {server !== 'idle' && server !== 'saved' && <p className="flex items-start gap-1.5 text-sm text-red-press" data-meng-note={server}><CircleAlert className="mt-0.5 shrink-0" aria-hidden />{errorText(t, server)}</p>}
      </div>
      <hr className="border-hair" />
      <Setting id="meng-report" hook="report" title={t('options.report')} body={t('options.report.body')} checked={device.reportUsage} onChange={(on) => onDevice({ reportUsage: on })} />
    </>
  );
}

function SignOutDialog({ t, count, onKeep, onDiscard, onCancel }: { t: Translate; count: number | null; onKeep(): void; onDiscard(): void; onCancel(): void }) {
  const shown = useRef(0);
  if (count !== null) shown.current = count;
  const n = numberOf(t, shown.current);
  return (
    <AlertDialog open={count !== null} onOpenChange={(next) => { if (!next) onCancel(); }}>
      <AlertDialogContent className="p-5" data-meng-sign-out-dialog={shown.current}>
        <AlertDialogHeader className="place-items-start text-left">
          <AlertDialogTitle className="text-[22px] leading-7 font-extrabold">{t('options.signOut.title', { n })}</AlertDialogTitle>
          <AlertDialogDescription className="text-[15px] leading-5.5 text-pretty">{t('options.signOut.body')}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="mt-2 grid gap-3">
          <div className="grid gap-1.5">
            <Button size="lg" onClick={onKeep} data-meng-sign-out-keep>{t('options.signOut.keep')}</Button>
            <span className="text-center text-xs font-semibold text-ink-muted">{t('options.signOut.keepHelp')}</span>
          </div>
          <Button variant="secondary" size="lg" onClick={onDiscard} data-meng-sign-out-discard>{t('options.signOut.discard', { n })}</Button>
          <Button variant="ghost" size="lg" onClick={onCancel}>{t('options.signOut.cancel')}</Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

void startPage(() => createRoot(document.getElementById('root')!).render(<IconProvider><Options /></IconProvider>));
