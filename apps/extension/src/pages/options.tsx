import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Download, Eye, EyeOff, LifeBuoy, MessageSquare, Plus, Settings2, SlidersHorizontal, SquareArrowOutUpRight, User, Video, X, Zap } from 'lucide-react';
import type { KeyCheck, PendingSummary } from '@meng/client';
import { exportFile } from '@meng/client';
import type { DevicePrefs } from '@meng/client/extension';
import type { Me, RemoteConfig } from '@meng/domain';
import { GROUP_FEATURE, HELD_KEY_FEATURE } from '@meng/domain';
import { ConfirmPopover } from '@meng/ui/components/confirm-popover';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from '@meng/ui/components/alert-dialog';
import { Badge } from '@meng/ui/components/badge';
import { Button } from '@meng/ui/components/button';
import { IconProvider } from '@meng/ui/components/icon-provider';
import { Input } from '@meng/ui/components/input';
import { Logo, Mascot } from '@meng/ui/components/mascot';
import { Slider } from '@meng/ui/components/slider';
import { Spinner } from '@meng/ui/components/spinner';
import { Switch } from '@meng/ui/components/switch';
import type { Locale, Translate } from '@meng/ui/i18n';
import { LOCALES, LOCALE_NAMES, errorText, providerText, timeText } from '@meng/ui/i18n';
import { cn } from '@meng/ui/lib/utils';
import type { ContentRequest, DotPrefs, ExtensionPrefs, OptionsSection, VideoPrefs } from '../protocol.ts';
import { DOT_RANGES, QUICK_COMMAND, VIDEO_SIZES, dotChangesOf, dotOf } from '../protocol.ts';
import type { CardSize } from '../storage.ts';
import { BYOK_MAX, KEYS, clearKeyRefused, forgetQuickPlaces, readByokKeys, readDevicePrefs, readOptionsCard, readQuickPlaces, readRefusedKeys, writeByokKeys, writeDevicePrefs, writeExtensionPrefs, writeOptionsCard, writeVideoPrefs } from '../storage.ts';
import { call, codeOf, logError, openReport, startPage, usePrefs, useTranslate } from './call.ts';
import { pasteShortcut } from './quick-state.ts';
import { SUPPORT_URL } from './report-state.ts';
import { SignInCard, useSignIn } from './sign-in.tsx';
import { lostAtSignIn } from './sign-in-state.ts';
import { Count, Left, ROW_BUTTON, RowIcon, RowText, numberOf } from './options-kit.tsx';
import type { Hero, KeyProvider, SavedKey } from './options-state.ts';
import { KEY_PAGES, KEY_PROVIDERS, KEY_SHAPES, duplicateRow, heroOf, maskOf, moveFirst, newKeyId, savedKeysOf, showsKeyTile, unsentOf } from './options-state.ts';
import type { Kept } from './payers.tsx';
import { GroupRow, NOTHING_KEPT, PayerLanes, storyOf } from './payers.tsx';
import { payersOf } from './payers-state.ts';
import './styles.css';

const SECTIONS: readonly OptionsSection[] = ['keys', 'account', 'lookup', 'advanced', 'help', 'video', 'quick', 'dot'];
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

/** Null where the server did not answer, or keeps no such thing: the page then says what it says to everyone. */
async function readKept(features: readonly string[]): Promise<Kept> {
  const [held, group] = await Promise.all([
    features.includes(HELD_KEY_FEATURE) ? call('heldKey.status').then((status) => status.key, () => null) : null,
    features.includes(GROUP_FEATURE) ? call('group.status').catch(() => null) : null,
  ]);
  return { held, group };
}

/** `me` is 'loading' until the first answer, null when it cannot be known. */
interface Loaded {
  device: DevicePrefs;
  /** The saved keys by the id of their `ByokChoice`. */
  saved: Partial<Record<string, string>>;
  pending: PendingSummary;
  config: RemoteConfig | null;
  card: CardSize | null;
}
/** `id` null: a new key. */
type Form = { id: string | null; provider: KeyProvider; draft: string; reveal: boolean; checking: boolean; error: 'empty' | 'rejected' | { duplicate: number } | null };
/** What a key button opens: a saved key to change, a provider to add a key of, or the list. */
type KeyTarget = SavedKey | KeyProvider | null;
const blankForm = (provider: KeyProvider, id: string | null = null): Form => ({ id, provider, draft: '', reveal: false, checking: false, error: null });
type Sticker = 'saved' | null;

function Options() {
  const prefs = usePrefs();
  const t = useTranslate(prefs);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [me, setMe] = useState<Me | null | 'loading'>('loading');
  /** The server refused to say, because too many devices behind this address asked for a guest token (`guest_grant`): it answered, so not "cannot reach". */
  const [meLimited, setMeLimited] = useState(false);
  const [kept, setKept] = useState<Kept>(NOTHING_KEPT);
  /** The ids of the saved keys the provider refused. */
  const [faults, setFaults] = useState<ReadonlySet<string>>(new Set());
  /** The ids of the keys a provider refused during a lookup, as the background noted them. */
  const [refused, setRefused] = useState<readonly string[]>([]);
  const [open, setOpen] = useState<OptionsSection | null>(() => sectionOf(location.hash));
  const [form, setForm] = useState<Form | null>(null);
  const [sticker, setSticker] = useState<Sticker>(null);
  const [unchecked, setUnchecked] = useState<string | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<number | null>(null);
  const checked = useRef(false);
  /** Reloads may overlap (a save, then the storage events it causes): only the latest one shows. */
  const turn = useRef(0);
  const shortcut = useQuickShortcut();
  useEffect(() => { if (trouble !== null) logError(trouble, 'options'); }, [trouble]);

  const reload = useCallback(async () => {
    const mine = ++turn.current;
    const [device, saved, pending, config, held, card] = await Promise.all([
      readDevicePrefs(), readByokKeys(), call('pending'), call('config').catch(() => null), readRefusedKeys(), readOptionsCard(),
    ]);
    if (mine !== turn.current) return;
    setLoaded({ device, saved, pending, config, card });
    setRefused(held);
    if (pending.session === 'expired') {
      setMe(null);
      setKept(NOTHING_KEPT);
    } else {
      // Both at once, so the status card is drawn once, with the one who really pays.
      Promise.all([call('account.me'), pending.session === 'active' ? readKept(config?.api.features ?? []) : NOTHING_KEPT]).then(([read, now]) => {
        if (mine !== turn.current) return;
        setMeLimited(false);
        setMe(read);
        setKept(now);
      }, (error: unknown) => {
        if (mine !== turn.current) return;
        setMeLimited(codeOf(error) === 'guest_grant_limited');
        setMe(null);
        setKept(NOTHING_KEPT);
      });
    }
    if (!checked.current) {
      checked.current = true;
      for (const one of savedKeysOf(device.byok, saved)) {
        void call('checkKey', one.provider, one.key).then((verdict) => {
          if (verdict === 'key_rejected') setFaults((held) => new Set([...held, one.id]));
        }, () => {});
      }
    }
  }, []);
  useEffect(() => { reload().catch((error: unknown) => setTrouble(codeOf(error))); }, [reload]);
  // Another options tab, or a lookup, changed the keys: show them, so a save here never writes over what this tab has not seen.
  useEffect(() => {
    // One save writes several keys of the storage: one reload for all of them.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !(KEYS.device in changes || KEYS.byokKeys in changes || KEYS.byok in changes || KEYS.byokRefused in changes)) return;
      clearTimeout(timer);
      timer = setTimeout(() => void reload().catch(() => {}), RELOAD_MS);
    };
    chrome.storage.onChanged.addListener(changed);
    return () => {
      clearTimeout(timer);
      chrome.storage.onChanged.removeListener(changed);
    };
  }, [reload]);
  // The key and the group are managed on the web: back from there, the page shows how they stand now.
  const signedIn = loaded?.pending.session === 'active';
  useEffect(() => {
    if (!signedIn) return;
    const back = () => { if (document.visibilityState === 'visible') void reload().catch(() => {}); };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [reload, signedIn]);
  useEffect(() => { document.title = t('options.title'); }, [t]);
  useEffect(() => {
    const follow = () => {
      const section = sectionOf(location.hash);
      // Back from the video page leaves no hash: the home page, as it was.
      setOpen((was) => (section === null ? (was === 'video' ? null : was) : section));
    };
    addEventListener('hashchange', follow);
    return () => removeEventListener('hashchange', follow);
  }, []);
  useEffect(() => {
    if (open === 'video') return void scrollTo({ top: 0 });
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
  const { device, saved, pending, config, card } = loaded;
  const keys = savedKeysOf(device.byok, saved);
  const failing: ReadonlySet<string> = new Set([...faults, ...refused]);
  const hero = heroOf({ session: pending.session, keys, faults: failing, me: me === 'loading' ? null : me });
  const email = me !== 'loading' && me?.principal.kind === 'user' ? me.principal.email : null;
  const quota = config?.quota ?? null;

  const openKeys = (target: KeyTarget) => () => {
    setOpen('keys');
    setSticker(null);
    setForm(target === null ? null : typeof target === 'string' ? blankForm(target) : blankForm(target.provider, target.id));
  };
  const fold = (section: OptionsSection) => (next: boolean) => { setOpen(next ? section : null); setForm(null); };
  const signIn = () => {
    setTrouble(null);
    signing.start();
  };
  const saveOrder = (order: readonly string[], held: Partial<Record<string, string>>, added?: SavedKey, choices = device.byok) =>
    writeDevicePrefs({
      byok: order.filter((id) => held[id] !== undefined).flatMap((id) => {
        const choice = choices.find((one) => one.id === id) ?? (added?.id === id ? { id, provider: added.provider, model: null } : undefined);
        return choice === undefined ? [] : [choice];
      }),
    });
  const saveKey = async (current: Form) => {
    const draft = current.draft.trim();
    if (draft === '') return setForm({ ...current, error: 'empty' });
    const same = duplicateRow(keys, draft, current.id);
    if (same !== null) return setForm({ ...current, error: { duplicate: same } });
    setForm({ ...current, checking: true, error: null });
    const verdict: KeyCheck = await call('checkKey', current.provider, draft).catch(() => 'unreachable' as const);
    if (verdict === 'key_rejected') return setForm({ ...current, checking: false, error: 'rejected' });
    // Read the keys again: another tab may have saved one since this page last read them, and its id must not be taken.
    const [fresh, freshDevice] = await Promise.all([readByokKeys(), readDevicePrefs()]);
    const id = current.id ?? newKeyId(current.provider, new Set([...freshDevice.byok.map((choice) => choice.id), ...Object.keys(fresh)]));
    const held = { ...fresh, [id]: draft };
    await writeByokKeys(held);
    const order = savedKeysOf(freshDevice.byok, fresh).map((one) => one.id);
    await saveOrder(order.includes(id) ? order : [...order, id], held, { id, provider: current.provider, key: draft }, freshDevice.byok);
    await clearKeyRefused(id);
    setFaults((was) => new Set([...was].filter((one) => one !== id)));
    setUnchecked(verdict === 'unreachable' ? id : null);
    setForm(null);
    setSticker('saved');
    await reload();
  };
  const removeKey = async (id: string) => {
    const [fresh, freshDevice] = await Promise.all([readByokKeys(), readDevicePrefs()]);
    const held = { ...fresh };
    delete held[id];
    await writeByokKeys(held);
    await saveOrder(savedKeysOf(freshDevice.byok, fresh).map((one) => one.id), held, undefined, freshDevice.byok);
    await clearKeyRefused(id);
    setFaults((was) => new Set([...was].filter((one) => one !== id)));
    if (unchecked === id) setUnchecked(null);
    setForm(null);
    setSticker(null);
    if (keys.length <= 1) setOpen(null);
    await reload();
  };
  const putAway = () => {
    // Leaving also leaves the group this person is in now, which they may have joined on the web since this page last read.
    call('group.status').then((now) => (now.removed !== null && now.joined === null ? call('group.leave') : now)).then((group) => setKept((now) => ({ ...now, group })), (error: unknown) => setTrouble(codeOf(error)));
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
  const onDevice = (patch: Partial<DevicePrefs>) => void writeDevicePrefs(patch).then(reload);

  return (
    <main data-meng-options data-meng-session={pending.session} data-meng-replica={pending.replica} data-meng-hero={me === 'loading' ? 'loading' : hero.kind}
      data-meng-page={open === 'video' ? 'video' : 'home'}
      className="isolate mx-auto grid max-w-[720px] grid-cols-[minmax(0,1fr)] gap-5 px-6 pt-7 pb-14 max-sm:px-3.5 max-sm:pt-5">
      <Header t={t} prefs={prefs} />
      {open === 'video' ? <VideoPage t={t} video={prefs.video} onBack={() => { history.replaceState(null, '', location.pathname); setOpen(null); }} /> : <>
        <HeroCard t={t} hero={hero} kept={pending.session === 'active' ? kept : NOTHING_KEPT} library={device.backendUrl} loading={me === 'loading'} card={card} limited={meLimited} keys={keys} faults={failing} quota={quota} sticker={sticker} trouble={trouble}
          open={open === 'keys'} form={form} unchecked={unchecked}
          onSignIn={signIn} onOpenKeys={openKeys} onClose={() => { setOpen(null); setForm(null); }} onForm={setForm} onSave={(current) => void saveKey(current)}
          onMoveFirst={(id) => void saveOrder(moveFirst(keys.map((one) => one.id), id), saved).then(reload)} onRemove={(id) => void removeKey(id)}
          onRetry={() => { setMe('loading'); void reload(); }}
          speaking={signing.state.kind === 'idle' ? null : (
            <SignInCard t={t} state={signing.state} hero library={device.backendUrl} onRetry={signIn} onProceed={signing.proceed} onDismiss={signing.dismiss}
              onExport={() => { signing.dismiss(); setOpen('advanced'); }}
              extra={t('signIn.doneDaily', { daily: numberOf(t, quota?.personalPerDay ?? 1000) })}
              onChangeServer={() => { signing.dismiss(); setOpen('advanced'); }} onOpenOptions={() => { signing.dismiss(); setOpen('account'); }} />
          )} />
        <Label id="meng-lookup">{t('options.zone.often')}</Label>
        <Group>
          <Setting id="meng-snap" hook="snap" title={t('options.lookup.snap')} body="" checked={prefs.snapToWord} onChange={(on) => void writeExtensionPrefs({ snapToWord: on })}>
            <span aria-hidden className="mt-1.5 inline-flex flex-wrap items-center gap-2.5 justify-self-start rounded-lg border border-hair bg-well px-3 py-1.5 font-serif text-[15px] text-ink">
              <span>re<span className="bg-sel">lentl</span>ess</span>
              <span className="font-sans">→</span>
              <span className="underline decoration-[rgba(224,53,35,0.35)] decoration-1 underline-offset-4 hover:decoration-red hover:decoration-wavy hover:decoration-2">relentless</span>
            </span>
          </Setting>
          <Setting id="meng-hover-lookup" hook="hover-lookup" title={t('options.lookup.hover')} body={t('options.lookup.hoverBody')} checked={prefs.hoverLookup} onChange={(on) => void writeExtensionPrefs({ hoverLookup: on })} />
          {prefs.hoverLookup && (
            <Fold id="dot" icon={<Settings2 />} title={t('options.dot')} sub={t('options.dot.sub')} open={open === 'dot'} onToggle={fold('dot')}>
              <DotBody t={t} prefs={prefs} />
            </Fold>
          )}
          <Setting id="meng-ai-words" hook="ai-words" title={t('options.lookup.ai')} body={t('options.lookup.aiBody')} checked={device.aiForWords} onChange={(on) => onDevice({ aiForWords: on })} />
          <Setting id="meng-video-on" hook="video-on" title={t('options.video.home')} body={t('options.video.homeBody')} checked={prefs.video.meng} onChange={(meng) => void writeVideoPrefs({ meng })} />
        </Group>
        <Label>{t('options.zone.lookup')}</Label>
        <Group>
          <button type="button" className={ROW_BUTTON} onClick={() => { location.hash = 'video'; }} data-meng-zone="video">
            <RowIcon>{<Video />}</RowIcon>
            <RowText title={t('options.video')} sub={t('options.video.sub')} />
            <ChevronRight className="size-5 shrink-0" aria-hidden />
          </button>
          <Fold id="quick" icon={<Zap />} title={t('options.quick')} open={open === 'quick'} onToggle={fold('quick')}
            sub={shortcut === '' ? t('options.quick.subNoKey') : <Keyed text={t('options.quick.sub')} shortcut={shortcut} />}>
            <QuickBody t={t} shortcut={shortcut} />
          </Fold>
        </Group>
        <Label>{t('options.zone.account')}</Label>
        <Group>
          <Fold id="account" icon={<User />} title={t('options.account')} open={open === 'account'} onToggle={fold('account')}
            sub={pending.session === 'none' ? t('options.account.guestShort') : email ?? t('options.account.you')}
            badge={pending.session === 'expired' ? <Badge variant="destructive">{t('options.account.needSignIn')}</Badge> : null}>
            <AccountBody t={t} pending={pending} email={email} quota={quota} kept={config?.lookupsKept ?? 0} offerSignIn={!heroSignsIn(hero)} onSignIn={signIn} onSignOut={() => signOut()} onSynced={reload}
              library={device.backendUrl} />
          </Fold>
          {pending.session === 'active' && <GroupRow t={t} kept={kept} ownDevice={keys.length > 0} library={device.backendUrl} onRead={putAway} />}
          <Fold id="advanced" icon={<SlidersHorizontal />} title={t('options.advanced')} sub={t('options.advanced.sub')} open={open === 'advanced'} onToggle={fold('advanced')}>
            <AdvancedBody t={t} pending={pending} device={device} onDevice={onDevice} onMoved={reload} />
          </Fold>
          <Fold id="help" icon={<LifeBuoy />} title={t('options.help')} sub={t('options.help.sub')} open={open === 'help'} onToggle={fold('help')}>
            <HelpBody t={t} />
          </Fold>
        </Group>
      </>}
      <footer className="flex flex-wrap justify-center gap-x-4 gap-y-1.5 pt-1 text-xs font-medium text-ink-muted">
        <span>Meng {chrome.runtime.getManifest().version}</span>
        <a className="underline underline-offset-2 hover:text-red-ink" href={`${device.backendUrl}/`} target="_blank" rel="noopener">{t('options.foot.library')}</a>
        <a className="underline underline-offset-2 hover:text-red-ink" href={`${device.backendUrl}/privacy.html`} target="_blank" rel="noopener">{t('options.foot.privacy')}</a>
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
        <Badge variant="outline" className="text-ink-soft">{t('options.badge')}</Badge>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
        {prefs.locale !== 'vi' && <span className="text-xs font-medium text-ink-muted">{t('options.aiStaysVi')}</span>}
        <Segmented label={t('options.localeLabel')} value={prefs.locale} hook="locale" onPick={(locale) => void writeExtensionPrefs({ locale })}
          options={LOCALES.map((locale) => [locale, LOCALE_NAMES[locale]])} />
      </div>
    </header>
  );
}

interface HeroProps {
  t: Translate; hero: Hero; kept: Kept; library: string; loading: boolean; limited: boolean; keys: SavedKey[]; faults: ReadonlySet<string>;
  quota: RemoteConfig['quota']; sticker: Sticker; trouble: string | null; open: boolean; form: Form | null; unchecked: string | null;
  onSignIn(): void; onOpenKeys(target: KeyTarget): () => void; onClose(): void; onForm(form: Form | null): void; onSave(form: Form): void;
  onMoveFirst(id: string): void; onRemove(id: string): void; onRetry(): void;
  /** While a sign-in speaks, it takes the place of the card's head: one bird, one voice, and no second invitation to sign in. */
  speaking: ReactNode;
  /** How tall this card was the last times the page opened. */
  card: CardSize | null;
}

function HeroCard(props: HeroProps) {
  const { t, hero, kept, library, loading, keys, quota, sticker, trouble, open } = props;
  const daily = numberOf(t, quota?.personalPerDay ?? 1000);
  const name = hero.fault === null ? '' : providerText(t, hero.fault);
  const n = numberOf(t, hero.left ?? 0);
  const limit = numberOf(t, hero.fund?.limit ?? 0);
  const time = hero.fund?.resetsAt == null ? '' : timeText(t, hero.fund.resetsAt);
  const payers = loading ? null : payersOf({ hero, keys, ...kept });
  /** An AI that pays before Meng's lookups once the keys of this device are gone. */
  const another = payers?.lanes.some((lane) => (lane.id === 'held' || lane.id === 'group') && lane.state === 'keep') === true;
  const text: Record<Hero['kind'], { h: string; p: string; cta?: [string, () => void] }> = {
    user: { h: t('options.hero.user', { n }), p: t('options.hero.userBody') },
    guest: { h: t('options.hero.guest', { n }), p: t('options.hero.guestBody', { daily }), cta: [t('action.signInGoogle'), props.onSignIn] },
    own: { h: t('options.hero.own'), p: t('options.hero.ownBody') },
    out: { h: t('options.hero.out'), p: t('options.hero.outBody', { time }), cta: [t('options.cta.ownKey'), props.onOpenKeys('google')] },
    trial_out: { h: t('options.hero.trialOut'), p: t('options.hero.trialOutBody', { daily }), cta: [t('action.signInGoogle'), props.onSignIn] },
    backup: { h: t('options.hero.backup', { n: hero.row ?? 1, name }), p: t('options.hero.backupBody'), cta: [t('options.cta.fix'), props.onOpenKeys(keys.find((one) => props.faults.has(one.id)) ?? null)] },
    fault: { h: t('options.hero.fault', { name }), p: t(another ? 'options.hero.faultBodyNext' : 'options.hero.faultBody', { name }), cta: [t('options.cta.fix'), props.onOpenKeys(keys.find((one) => props.faults.has(one.id)) ?? null)] },
    expired: { h: t('options.hero.expired'), p: t('options.hero.expiredBody'), cta: [t('options.cta.again'), props.onSignIn] },
    none: { h: t('options.hero.none'), p: t('options.hero.noneBody'), cta: [t('options.cta.addKey'), props.onOpenKeys('google')] },
    unknown: { h: t('options.hero.unknown'), p: t(props.limited ? 'options.hero.busyBody' : 'options.hero.unknownBody'), cta: [t('options.cta.retry'), props.onRetry] },
  };
  const story = payers === null ? null : storyOf({ t, payers, kept, hero, library });
  const said = story === null ? text[hero.kind] : { ...story, cta: story.ownKey ? text.out.cta : undefined };
  const shownSticker = hero.kind === 'fault' || hero.kind === 'expired' ? null : sticker;
  // The key editor carries its own primary button, so the card's red button steps aside while it is open.
  const cta = open ? undefined : said.cta;
  const above = useRef<HTMLDivElement>(null);
  const tall = useRef(props.card);
  const form = open ? 'open' : 'closed';
  const waiting = loading && tall.current?.width === innerWidth ? tall.current[form] : null;
  const settled = !loading && props.speaking === null && shownSticker === null && trouble === null;
  useLayoutEffect(() => {
    if (!settled || above.current === null) return;
    const before = tall.current?.width === innerWidth ? tall.current : { width: innerWidth, closed: null, open: null };
    const height = above.current.offsetHeight;
    if (before[form] === height) return;
    tall.current = { ...before, [form]: height };
    void writeOptionsCard(tall.current);
  });
  return (
    <section aria-label={t('options.heroLabel')} className="grid gap-5 overflow-hidden rounded-xl border border-hair bg-card p-5 shadow-xs max-sm:p-4">
      <div ref={above} style={waiting === null ? undefined : { minHeight: waiting }} className="grid content-start gap-5">
        {props.speaking !== null ? props.speaking : <div className="flex items-start gap-5 max-sm:flex-col max-sm:gap-2.5">
          <Mascot pose={shownSticker !== null ? 'cheer' : loading ? 'normal' : payers?.pose ?? hero.pose} size={88} className="max-sm:size-[64px]" />
          <div className={cn('grid min-w-0 flex-1 justify-items-start gap-2', loading && 'invisible')} data-meng-hero-text>
            {shownSticker !== null && (
              <span className="rounded-md bg-yellow px-1.5 py-0.5 text-xs font-medium text-on-yellow" data-meng-sticker={shownSticker}>
                {t('options.sticker.saved')}
              </span>
            )}
            <h2 className="text-[22px] leading-7 font-semibold tracking-[-0.01em] text-balance max-sm:text-xl">{said.h}</h2>
            <p className="text-sm leading-5 text-pretty text-ink-soft">{said.p}</p>
            {cta !== undefined && (
              <Button className="mt-1" onClick={cta[1]} data-meng-cta={hero.kind} {...(heroSignsIn(hero) ? { 'data-meng-sign-in': '' } : {})}>{cta[0]}</Button>
            )}
            {!open && story !== null && story.fix !== null && (
              <Button className="mt-1" nativeButton={false} render={<a href={story.fix.href} target="_blank" rel="noopener" />} data-meng-cta="held">{story.fix.label}<SquareArrowOutUpRight data-icon="inline-end" aria-hidden /></Button>
            )}
            {trouble !== null && <p className="text-sm text-red-press" data-meng-note={trouble}>{errorText(t, trouble)}</p>}
          </div>
        </div>}
        {/* While the one who pays is not known yet, the card keeps its last height and draws no number it may have to take back. */}
        {waiting !== null ? null : payers === null ? <Tiles {...props} />
          : <PayerLanes t={t} payers={payers} kept={kept} hero={hero} library={library} keys={keys} faults={props.faults} editing={open} onOpenKeys={props.onOpenKeys} />}
      </div>
      {open && <KeyEditor {...props} />}
    </section>
  );
}

function Tiles({ t, hero, loading, limited, keys, faults, open, onOpenKeys }: HeroProps) {
  const own = keys.length > 0;
  const fund = hero.fund;
  const left = hero.left ?? 0;
  const guest = fund?.owner === 'guest';
  const limit = fund?.limit ?? 0;
  const time = fund?.resetsAt == null ? '' : timeText(t, fund.resetsAt);
  const both = showsKeyTile(hero, keys);
  const expired = hero.kind === 'expired';
  const badge = own ? t('options.tile.standby') : expired ? t('options.tile.paused') : fund === null ? t('options.tile.none') : left === 0 ? t('options.tile.usedUp') : t('options.tile.inUse');
  const caption = own ? t('options.tile.capStandby') : expired ? t('options.tile.capExpired')
    : hero.kind === 'unknown' ? t(limited ? 'options.tile.capBusy' : 'options.tile.capUnknown') : fund === null ? t('options.tile.capNone')
    : guest ? (left === 0 ? t('options.tile.capGuestOut') : t('options.tile.capGuest', { limit: numberOf(t, limit) }))
    : left === 0 ? t('options.tile.capOut', { time }) : both ? t('options.tile.capUser', { time }) : t('options.tile.capDay', { limit: numberOf(t, limit), time });
  const tile = 'grid content-start gap-2.5 rounded-lg border p-4';
  const free = (
      <div className={both ? cn(tile, 'border-hair bg-card') : 'grid content-start gap-2.5 border-t border-hair pt-5'} data-meng-tile="free">
        {(both || (!loading && (fund === null || left === 0 || expired))) && <div className="flex min-h-6.5 items-center justify-between gap-2">
          <b className="text-[13px] font-medium text-ink-muted">{t('options.tile.free')}</b>
          {!loading && <TileBadge tone={own || expired || fund === null ? 'plain' : left === 0 ? 'red' : 'ink'}>{badge}</TileBadge>}
        </div>}
        {/* The number and the meter keep their place while the count is on its way, so the sections below do not jump when it lands. */}
        {loading && <div aria-hidden className="grid gap-2.5">{both && <div className="h-9" />}<div className="h-1.5 rounded-full bg-sunk" /></div>}
        {fund !== null && !loading && (
          <Left n={left} quiet={!both} value={numberOf(t, left)} of={t(guest ? 'options.tile.ofTrial' : 'options.tile.ofDay', { limit: numberOf(t, limit) })} max={limit}
            label={t('options.tile.meter', { n: numberOf(t, left), limit: numberOf(t, limit) })} />
        )}
        <p className={cn('text-[13px] leading-[18px] text-ink-soft', loading && 'invisible')}>{caption}</p>
      </div>
  );
  if (!both) {
    return (
      <div className="grid gap-3">
        {free}
        {!open && <div className="-mx-5 -mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-hair bg-well px-5 py-3 text-[13px] text-ink-soft max-sm:-mx-4 max-sm:-mb-4 max-sm:px-4" data-meng-tile="more">
          <span>{t('options.tile.more')}</span>
          <Button variant="link" size="sm" className="h-auto px-0" onClick={onOpenKeys('google')} data-meng-add-key>{t('options.tile.moreCta')}<ChevronRight /></Button>
        </div>}
      </div>
    );
  }
  return (
    <div className="relative grid grid-cols-2 gap-7 max-sm:grid-cols-1 max-sm:gap-3">
      {free}
      <div className={cn(tile, own ? 'border-hair bg-card' : 'border border-dashed border-line bg-transparent')} data-meng-tile="key">
        <div className="flex min-h-6.5 items-center justify-between gap-2">
          <b className="text-[13px] font-medium text-ink-muted">{t('options.tile.key')}</b>
          {own && <TileBadge tone={hero.kind === 'fault' ? 'red' : 'ink'}>{hero.kind === 'fault' ? t('options.tile.needFix') : t('options.tile.inUse')}</TileBadge>}
        </div>
        {own ? (
          <>
            <div className="grid gap-1.5">
              {keys.map((one, index) => (
                <div key={one.id} className="flex items-center gap-2 text-sm leading-5 font-medium">
                  <Count n={index + 1} />
                  <span>{providerText(t, one.provider)}</span>
                  <span className="font-mono text-[13px] text-ink-soft">{maskOf(one.key)}</span>
                  {faults.has(one.id) && <CircleAlert className="text-red-press" aria-hidden />}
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
      <span aria-hidden className="absolute top-1/2 left-1/2 grid h-5 -translate-1/2 place-items-center rounded-md border border-hair bg-surface px-1.5 text-xs font-medium text-ink-muted max-sm:hidden">
        {t('options.tile.or')}
      </span>
    </div>
  );
}

function TileBadge({ tone, children }: { tone: 'plain' | 'ink' | 'red'; children: ReactNode }) {
  const variants = { plain: 'default', ink: 'live', red: 'destructive' } as const;
  return <Badge variant={variants[tone]}>{children}</Badge>;
}

function KeyEditor({ t, keys, faults, form, unchecked, onClose, onForm, onSave, onMoveFirst, onRemove, onOpenKeys }: HeroProps) {
  const own = keys.length > 0;
  // With no key yet, the section is the add form: opened from the popup's "Dùng key riêng" it must not stop at the heading.
  const shown = form ?? (own ? null : blankForm('google'));
  const adding = shown !== null && shown.id === null;
  const full = keys.length >= BYOK_MAX;
  // A second key is most often of the other provider: offer it first.
  const next = keys.at(-1)?.provider === 'google' ? 'anthropic' : 'google';
  return (
    <div id="meng-keys" className="grid gap-4 border-t border-hair pt-5" data-meng-keys>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base leading-6 font-semibold">{own ? t('options.keys.manage') : t('options.keys.addTitle')}</h3>
        <Button variant="ghost" size="icon-sm" aria-label={t('options.close')} onClick={onClose}><X /></Button>
      </div>
      {!own && <p className="text-sm text-ink-soft">{t('options.keys.intro')}</p>}
      {own && (
        <div className="grid gap-2.5">
          {keys.map((one, index) => {
            const bad = faults.has(one.id);
            const role = bad ? t('options.tile.needFix') : keys.length === 1 ? t('options.keys.roleOnly') : index === 0 ? t('options.keys.roleFirst') : t('options.keys.roleBackup');
            return (
              <div key={one.id} className={cn('flex flex-wrap items-center gap-2.5 rounded-lg border px-3 py-2', bad ? 'border-red-line bg-red-soft' : 'border-hair bg-surface')} data-meng-key-row={one.id} data-meng-bad={bad}>
                <Count n={index + 1} />
                <span className="grid leading-tight"><b className="text-sm font-medium">{providerText(t, one.provider)}</b><span className="text-xs text-ink-soft">{t(`provider.${one.provider}.by`)}</span></span>
                <span className="font-mono text-[13px] text-ink-soft">{maskOf(one.key)}</span>
                <TileBadge tone={bad ? 'red' : index === 0 ? 'ink' : 'plain'}>{role}</TileBadge>
                <span className="min-w-0 flex-1" />
                {index > 0 && <Button variant="ghost" size="sm" onClick={() => onMoveFirst(one.id)} data-meng-key-first={one.id}><ArrowUp />{t('options.keys.moveUp')}</Button>}
                <Button variant="secondary" size="sm" onClick={onOpenKeys(one)} data-meng-key-edit={one.id}>{t('options.keys.edit')}</Button>
                <ConfirmPopover side="bottom" align="end" confirm={t('options.keys.removeConfirm')} cancel={t('erase.cancel')} onConfirm={() => onRemove(one.id)}
                  data-meng-key-remove-ask={one.id}
                  trigger={<Button variant="destructive-quiet" size="sm" data-meng-key-remove={one.id}>{t('options.keys.remove')}</Button>}>
                  <p className="text-pretty text-ink-soft">{t('options.keys.removeAsk', { name: providerText(t, one.provider), mask: maskOf(one.key) })}</p>
                </ConfirmPopover>
                {bad && (
                  <div className="flex basis-full items-start gap-2 text-sm text-red-press">
                    <CircleAlert className="mt-0.5" aria-hidden /><span className="font-medium">{t('options.keys.badRow', { name: providerText(t, one.provider) })}</span>
                  </div>
                )}
                {!bad && unchecked === one.id && <p className="basis-full text-sm text-ink-soft" data-meng-unchecked>{t('options.keys.unchecked', { name: providerText(t, one.provider) })}</p>}
              </div>
            );
          })}
          <p className="text-sm text-ink-soft">{keys.length > 1 ? t('options.keys.noteMany') : t('options.keys.noteOne')}{full ? ` ${t('options.keys.full', { max: BYOK_MAX })}` : ''}</p>
        </div>
      )}
      {own && !full && form === null && (
        <Button variant="secondary" size="sm" className="justify-self-start" onClick={onOpenKeys(next)} data-meng-add-backup><Plus />{t('options.keys.addBackup')}</Button>
      )}
      {shown !== null && <KeyForm t={t} form={shown} adding={adding} onForm={onForm} onSave={onSave} onCancel={() => (own ? onForm(null) : onClose())} />}
    </div>
  );
}

function KeyForm({ t, form, adding, onForm, onSave, onCancel }: {
  t: Translate; form: Form; adding: boolean; onForm(form: Form): void; onSave(form: Form): void; onCancel(): void;
}) {
  const name = providerText(t, form.provider);
  return (
    <form className="grid gap-3.5" onSubmit={(event) => { event.preventDefault(); onSave(form); }}>
      {adding && <KeyShape t={t} provider={form.provider} />}
      {adding && (
        <div className="grid gap-1.5">
          <span className="text-sm font-medium">{t('options.keys.pick')}</span>
          <div role="radiogroup" aria-label={t('options.keys.pick')} className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
            {KEY_PROVIDERS.map((provider) => (
              <button key={provider} type="button" role="radio" aria-checked={form.provider === provider} data-meng-pick={provider}
                onClick={() => onForm({ ...form, provider, error: null })}
                className="grid content-start gap-1 rounded-lg border border-hair bg-surface px-3.5 py-3 text-left text-sm shadow-xs outline-none hover:bg-well focus-visible:ring-2 focus-visible:ring-ring aria-checked:border-amber aria-checked:bg-cream aria-checked:outline aria-checked:outline-1 aria-checked:-outline-offset-2 aria-checked:outline-amber">
                <span className="flex flex-wrap items-center gap-2">
                  <b className="text-sm font-medium">{providerText(t, provider)}</b>
                  {provider === 'google' && <span className="rounded-md bg-yellow px-1.5 py-0.5 text-xs font-medium text-on-yellow">{t('options.keys.freeTier')}</span>}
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
        <label className="text-sm font-medium" htmlFor="meng-key-input">{t(form.provider === 'google' ? 'options.keys.labelGoogle' : 'options.keys.labelAnthropic')}</label>
        <div className="relative">
          <Input id="meng-key-input" type={form.reveal ? 'text' : 'password'} value={form.draft} autoComplete="off" spellCheck={false} autoFocus
            placeholder={adding ? t('options.keys.placeholderNew') : t('options.keys.placeholderEdit')} aria-invalid={form.error !== null}
            onChange={(event) => onForm({ ...form, draft: event.target.value, error: null })} className="bg-surface pr-10 font-mono placeholder:font-sans" data-meng-key-input={form.provider} />
          <Button type="button" variant="ghost" size="icon-sm" className="absolute top-1 right-1 size-7" aria-label={form.reveal ? t('options.keys.hide') : t('options.keys.show')} aria-pressed={form.reveal}
            onClick={() => onForm({ ...form, reveal: !form.reveal })}>{form.reveal ? <EyeOff /> : <Eye />}</Button>
        </div>
        {form.error !== null && (
          <span className="flex items-start gap-1.5 text-sm text-red-press" data-meng-key-error={typeof form.error === 'string' ? form.error : 'duplicate'}>
            <CircleAlert className="mt-0.5 shrink-0" aria-hidden />
            {form.error === 'empty' ? t('options.keys.errEmpty') : form.error === 'rejected' ? t('options.keys.errRejected', { name }) : t('options.keys.errDuplicate', { n: form.error.duplicate })}
          </span>
        )}
        {form.provider === 'google' && <span className="text-xs text-ink-soft">{t('options.keys.googleFree')}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={form.checking} data-meng-key-save>{form.checking ? <><Spinner />{t('options.keys.checking')}</> : t('options.keys.save')}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>{t('options.keys.cancel')}</Button>
        <span className="min-w-0 flex-1" />
        {adding ? <span className="text-sm text-ink-soft">{t('options.keys.stays')}</span> : (
          <>
            <a className="inline-flex items-center gap-1 text-sm font-medium text-ink underline underline-offset-3 hover:text-red-ink" href={KEY_PAGES[form.provider]} target="_blank" rel="noopener" data-meng-key-page={form.provider}>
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
  <p className="flex flex-wrap items-center gap-2 rounded-lg border border-hair bg-well px-3 py-2 text-sm text-ink-soft" data-meng-key-shape={provider}>
    {t('options.keys.looks')}<code className="rounded-md border border-hair bg-surface px-1.5 py-0.5 font-mono text-[13px] font-medium text-ink">{KEY_SHAPES[provider]}</code>
  </p>
);

/** The three steps to get a key of this vendor, for someone adding a first one. */
function KeySteps({ t, provider }: { t: Translate; provider: KeyProvider }) {
  const [before, after = ''] = t(`options.keys.step1.${provider}`).split('{site}');
  const steps: ReactNode[] = [
    <>{before}<a className="inline-flex items-center gap-1 font-medium text-ink underline underline-offset-3 hover:text-red-ink" href={KEY_PAGES[provider]} target="_blank" rel="noopener" data-meng-key-page={provider}>
      {t(`options.keys.site.${provider}`)}<SquareArrowOutUpRight className="size-3.5" aria-hidden /></a>{after}</>,
    t(`options.keys.step2.${provider}`),
    t('options.keys.step3'),
  ];
  return (
    <ol className="grid gap-2" data-meng-key-steps={provider}>
      {steps.map((step, index) => (
        <li key={index} className="flex items-start gap-2.5 text-sm"><span className="mt-px grid size-5.5 shrink-0 place-items-center rounded-full bg-on-yellow text-[11px] font-semibold text-yellow">{index + 1}</span><span>{step}</span></li>
      ))}
    </ol>
  );
}

/** Matches the transition of `.meng-reveal` in the shared stylesheet of `@meng/ui`. */
const REVEAL_MS = 240;
/** How long Options waits after a change to the storage before it reads again, so the keys one save writes cost one read. */
const RELOAD_MS = 120;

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

/** The name of a zone of settings, above its group. */
const Label = ({ id, muted = false, children }: { id?: string; muted?: boolean; children: ReactNode }) => (
  <h2 id={id} className={cn('-mb-2.5 mt-1 ml-1 scroll-mt-4 text-[13px] leading-[18px] font-medium', muted ? 'text-ink-muted/70' : 'text-ink-muted')}>{children}</h2>
);
/** One card that holds the rows of a zone, with a hairline between rows. */
const Group = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col overflow-hidden rounded-xl border border-hair bg-card shadow-xs [&>*+*]:border-t [&>*+*]:border-hair-soft">{children}</div>
);
const KBD = 'inline-block rounded-[5px] border border-line bg-well px-1.5 font-sans text-xs leading-[18px] font-medium whitespace-nowrap text-ink-soft';
/** A sentence with the quick lookup key in it, where the text says `{key}`. */
function Keyed({ text, shortcut }: { text: string; shortcut: string | null }) {
  const [before, after = ''] = text.split('{key}');
  return <>{before}<kbd className={KBD}>{shortcut ?? '…'}</kbd>{after}</>;
}

/** A row of a zone that opens in place, one at a time: its content sits under it, in the same card. */
function Fold({ id, icon, title, sub, badge = null, open, onToggle, children }: {
  id: OptionsSection; icon: ReactNode; title: string; sub: ReactNode; badge?: ReactNode; open: boolean; onToggle(open: boolean): void; children: ReactNode;
}) {
  const mounted = useLinger(open);
  return (
    <section id={`meng-${id}`} className="scroll-mt-4">
      <button type="button" aria-expanded={open} aria-controls={`meng-${id}-body`} onClick={() => onToggle(!open)} data-meng-fold={id} className={cn(ROW_BUTTON, open && 'bg-cream')}>
        <RowIcon open={open}>{icon}</RowIcon>
        <RowText title={title} sub={sub} />
        {badge}
        <ChevronDown className={cn('size-4 shrink-0 text-ink-muted transition-transform duration-200 ease-out motion-reduce:transition-none', open && 'rotate-180')} aria-hidden />
      </button>
      {mounted && (
        <div className="meng-reveal" data-open={open} inert={!open}>
          <div className="meng-reveal-inner">
            <div id={`meng-${id}-body`} className="grid gap-4 border-t border-hair-soft bg-well px-3.5 py-3.5 text-sm leading-5">{children}</div>
          </div>
        </div>
      )}
    </section>
  );
}

/** The kit's segmented control: one choice of a few, each a short word. */
function Segmented<T extends string>({ label, value, options, onPick, hook, disabled = false }: {
  label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onPick(value: T): void; hook: string; disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} aria-disabled={disabled} className="flex shrink-0 gap-0.5 rounded-lg bg-sunk p-[3px]">
      {options.map(([one, name]) => (
        <button key={one} type="button" role="radio" aria-checked={value === one} disabled={disabled} onClick={() => onPick(one)} {...{ [`data-meng-${hook}`]: one }}
          className="min-h-[26px] rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap text-ink-soft outline-none pointer-coarse:min-h-11 hover:text-ink focus-visible:ring-2 focus-visible:ring-ring aria-checked:bg-raised aria-checked:text-ink aria-checked:shadow-xs disabled:cursor-not-allowed disabled:text-ink-muted disabled:hover:text-ink-muted disabled:aria-checked:bg-sunk-press disabled:aria-checked:text-ink-muted disabled:aria-checked:shadow-none">
          {name}
        </button>
      ))}
    </div>
  );
}

const DOT_ROWS = [
  ['aside', 'options.dot.aside', 'options.dot.asideBody'], ['rest', 'options.dot.rest', 'options.dot.restBody'],
  ['size', 'options.dot.size', 'options.dot.sizeBody'], ['fade', 'options.dot.fade', 'options.dot.fadeBody'],
] as const;
/** The values of the M dot (`DotPrefs`), each with its number, over a line of text that shows where the dot stands. A value is saved when the slider is let go. */
function DotBody({ t, prefs }: { t: Translate; prefs: ExtensionPrefs }) {
  const saved = dotOf(prefs);
  /** What the reader set and the storage has not answered yet: held arrow keys save faster than it answers. */
  const [moving, setMoving] = useState<Partial<DotPrefs>>({});
  useEffect(() => setMoving((was) => Object.fromEntries(Object.entries(was).filter(([key, value]) => dotOf(prefs)[key as keyof DotPrefs] !== value))), [prefs]);
  const dot = { ...saved, ...moving };
  const save = (key: keyof DotPrefs, value: number): void => {
    // The storage answers only a change: a value back where it was saved has nothing to wait for, and would outlive a reset.
    setMoving(({ [key]: _old, ...others }) => (value === saved[key] ? others : { ...others, [key]: value }));
    void writeExtensionPrefs({ dot: dotChangesOf({ ...prefs.dot, ...moving, [key]: value }) });
  };
  const reset = (): void => {
    setMoving({});
    void writeExtensionPrefs({ dot: {} });
  };
  const text = (key: keyof DotPrefs): string => (key === 'aside' || key === 'size' ? t('options.dot.px', { n: numberOf(t, dot[key]) }) : t('options.dot.seconds', { n: numberOf(t, dot[key] / 1000) }));
  return (
    <>
      <p aria-hidden className="overflow-hidden rounded-lg border border-hair bg-surface px-3.5 pt-2.5 pb-5 font-serif text-[15px] whitespace-nowrap text-ink" data-meng-dot-sample>
        A seasoned <span className="relative bg-sel">navigator
          <span key={dot.fade} className="absolute rounded-full bg-red-deep transition-opacity ease-out motion-reduce:transition-none starting:opacity-0"
            style={{ left: `calc(100% + ${dot.aside - dot.size / 2}px)`, top: 'calc(100% + 3px)', width: dot.size, height: dot.size, transitionDuration: `${dot.fade}ms` }} />
        </span> weighed them together.
      </p>
      {DOT_ROWS.map(([key, title, body]) => (
        <Row key={key} bare title={t(title)} body={t(body)} control={(
          <span className="flex w-60 max-w-full items-center gap-3" data-meng-dot={key}>
            <Slider label={t(title)} valueText={text(key)} value={dot[key]} {...DOT_RANGES[key]} onValueChange={(value) => setMoving({ ...moving, [key]: value })}
              onValueCommitted={(value) => save(key, value)} />
            <span className="w-16 shrink-0 text-right text-[13px] font-medium whitespace-nowrap tabular-nums" data-meng-dot-value>{text(key)}</span>
          </span>
        )} />
      ))}
      <Button variant="secondary" size="sm" className="justify-self-start" disabled={Object.keys(prefs.dot).length === 0} onClick={reset} data-meng-dot-reset>{t('options.dot.reset')}</Button>
    </>
  );
}

function HelpBody({ t }: { t: Translate }) {
  const row = 'flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg bg-surface px-3.5 text-left font-medium shadow-xs outline-none hover:bg-well focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0';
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
        <p className="font-medium">{t('options.account.guestLead')}</p>
        <ul className="grid gap-2">
          {perks.map((perk) => <li key={perk} className="flex items-start gap-2.5"><Check className="mt-0.5 size-[18px] shrink-0 text-jade" aria-hidden />{perk}</li>)}
        </ul>
        {lost > 0 && (
          <div className="flex items-start gap-2.5 rounded-lg border border-note-line bg-note px-3 py-2.5 text-sm" data-meng-cap-note>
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
        <div className="flex items-start gap-2.5 rounded-lg border border-note-line bg-note px-3 py-2.5 text-sm">
          <CircleAlert className="mt-0.5 shrink-0" aria-hidden />
          <span><b className="font-medium">{t('options.account.expiredTitle')}</b> {waiting > 0 ? t('options.account.expiredBody', { n: numberOf(t, waiting) }) : t('options.account.expiredEmpty')}</span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-1" />
          <Button variant="ghost" size="sm" onClick={onSignOut} data-meng-sign-out>{t('action.signOut')}</Button>
        </div>
      </>
    );
  }
  const status = sync === 'busy' ? t('options.account.syncing') : sync === 'done' ? t('options.account.syncedNow') : sync === 'offline' ? t('options.account.syncOffline')
    : pending.syncedAt === null ? t('options.account.notSynced') : t('options.account.syncedAt', { time: timeText(t, pending.syncedAt) });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <b className="font-medium">{email ?? t('options.account.you')}</b>
        <Badge variant={sync === 'offline' ? 'destructive' : 'success'} data-meng-sync-state={sync}>
          {sync === 'busy' && <Spinner className="size-3" />}{status}
        </Badge>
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

/** A row of a group: its name and one line about it on the left, `control` on the right. `children` go under the line. */
/** `bare`: inside the opened content of a fold, which has its own padding. `muted`: the row cannot be changed now, in the kit's disabled colours.
 *  On a narrow window a wide control goes under the text rather than squeeze it into a column. */
function Row({ title, body, control, labelFor, bare = false, muted = false, children }: {
  title: string; body?: string; control: ReactNode; labelFor?: string; bare?: boolean; muted?: boolean; children?: ReactNode;
}) {
  return (
    <div className={cn('flex flex-wrap items-center justify-end gap-x-4 gap-y-2.5', !bare && 'min-h-12 px-3.5 py-2.5', muted && 'text-ink-muted')} data-meng-muted={muted || undefined}>
      <div className="grid min-w-[min(100%,15rem)] flex-1 basis-0 justify-items-start gap-0.5">
        {labelFor === undefined ? <span className="font-medium">{title}</span> : <label id={`${labelFor}-title`} htmlFor={labelFor} className="font-medium">{title}</label>}
        {body !== undefined && body !== '' && <span className={cn('text-[13px] leading-[18px]', muted ? 'text-ink-muted' : 'text-ink-soft')}>{body}</span>}
        {children}
      </div>
      {control}
    </div>
  );
}

function Setting({ id, title, body, checked, onChange, hook, bare, disabled = false, children }: {
  id: string; title: string; body: string; checked: boolean; onChange(on: boolean): void; hook: string; bare?: boolean; disabled?: boolean; children?: ReactNode;
}) {
  return (
    <Row title={title} body={body} labelFor={id} bare={bare} muted={disabled}
      control={<Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} aria-labelledby={`${id}-title`} {...{ [`data-meng-${hook}`]: '' }} />}>
      {children}
    </Row>
  );
}

const CLIPBOARD: chrome.permissions.Permissions = { permissions: ['clipboardRead'] };
/** Chrome's own page of extension shortcuts, the only place where a key can be changed. */
const SHORTCUTS_URL = 'chrome://extensions/shortcuts';
/** The key that opens the quick lookup window, as Chrome holds it: '' when none is set, null until Chrome answers. */
function useQuickShortcut(): string | null {
  const [shortcut, setShortcut] = useState<string | null>(null);
  useEffect(() => {
    const read = (): void => { void chrome.commands.getAll().then((all) => setShortcut(all.find((one) => one.name === QUICK_COMMAND)?.shortcut ?? ''), () => {}); };
    read();
    // The key is changed on Chrome's page, in another tab: read again when the person comes back.
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, []);
  return shortcut;
}

/** The quick lookup window: open it, change its key, and the one switch that lets Meng read the clipboard by itself when that key is pressed.
 *  The switch is the optional `clipboardRead` permission itself, so Chrome's answer is the only state: nothing is kept in the prefs. */
function QuickBody({ t, shortcut }: { t: Translate; shortcut: string | null }) {
  const [auto, setAuto] = useState(false);
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    const read = (): void => { void chrome.permissions.contains(CLIPBOARD).then(setAuto, () => {}); };
    read();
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
  // Whether the quick window keeps a place for some screen layout, read again when the person comes back from moving it.
  const [kept, setKept] = useState(false);
  useEffect(() => {
    const read = (): void => { void readQuickPlaces().then((places) => setKept(Object.keys(places).length > 0), () => {}); };
    read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, []);
  return (
    <>
      <div className="grid gap-1.5" data-meng-quick-setting data-meng-quick-key={shortcut ?? ''}>
        {shortcut === '' && <p className="text-sm text-ink-soft">{t('options.quick.noKey')}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => void chrome.runtime.sendMessage({ type: 'open_quick' } satisfies ContentRequest).catch(() => {})} data-meng-quick-open>{t('options.quick.open')}</Button>
          <Button variant="ghost" size="sm" onClick={() => void chrome.tabs.create({ url: SHORTCUTS_URL })} data-meng-quick-keys>
            {t('options.quick.change')}<SquareArrowOutUpRight aria-hidden />
          </Button>
        </div>
      </div>
      <hr className="border-hair-soft" />
      <Setting id="meng-auto-paste" hook="auto-paste" bare title={t('options.quick.auto')} body={t('options.quick.autoBody', { paste })} checked={auto} onChange={toggle}>
        {denied && <span className="text-sm font-medium text-red-press" role="status" data-meng-auto-denied>{t('options.quick.autoDenied', { paste })}</span>}
      </Setting>
      <hr className="border-hair-soft" />
      <Row bare title={t('options.quick.place')} body={kept ? t('options.quick.placeKept') : t('options.quick.placeNone')}
        control={<Button variant="secondary" size="sm" disabled={!kept} onClick={() => void forgetQuickPlaces().then(() => setKept(false), () => {})} data-meng-quick-place-reset>{t('options.quick.placeReset')}</Button>} />
    </>
  );
}

const VIDEO_KEYS = ['A', 'S', 'D'] as const;
const SIZE_NAMES = ['videoPanel.size.0', 'videoPanel.size.1', 'videoPanel.size.2', 'videoPanel.size.3'] as const satisfies { length: typeof VIDEO_SIZES.length };
/** The settings of Meng's subtitles on YouTube, the same ones as the M panel on the video: a page of its own, as the panel's zones. */
function VideoPage({ t, video, onBack }: { t: Translate; video: VideoPrefs; onBack(): void }) {
  const set = (patch: Partial<VideoPrefs>) => void writeVideoPrefs(patch);
  const sizes = VIDEO_SIZES.length - 1;
  // Meng's subtitles off: the settings below stay readable in the kit's disabled colours, and cannot be changed.
  const off = !video.meng;
  const stepper = (step: -1 | 1) => (
    <Button variant="secondary" size="icon-sm" aria-label={t(step < 0 ? 'videoPanel.size.down' : 'videoPanel.size.up')} disabled={off || (step < 0 ? video.size <= 0 : video.size >= sizes)}
      onClick={() => set({ size: video.size + step })} className={cn('font-semibold', step < 0 ? 'text-xs' : 'text-lg')} data-meng-video-size={step < 0 ? 'down' : 'up'}>A</Button>
  );
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5" data-meng-video-page>
      <div className="grid justify-items-start gap-2.5">
        <Button variant="ghost" size="sm" className="-ml-2 pr-3 pl-1.5" onClick={onBack} data-meng-back><ChevronLeft className="size-[18px]!" />{t('options.badge')}</Button>
        <div className="flex items-center gap-3.5">
          <RowIcon open><Video /></RowIcon>
          <h2 className="text-xl leading-7 font-semibold tracking-[-0.01em]">{t('options.video')}</h2>
        </div>
      </div>
      <Group>
        <Setting id="meng-video-switch" hook="video-switch" title={t('video.button')} body={t('options.video.switchBody')} checked={video.meng} onChange={(meng) => set({ meng })} />
      </Group>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5" inert={off} data-meng-video-settings data-meng-off={off || undefined}>
        <Label muted={off}>{t('options.zone.often')}</Label>
        <Group>
          <Row muted={off} title={t('videoPanel.size')} body={t(SIZE_NAMES[video.size] ?? 'videoPanel.size.1')} control={(
            <span className="flex shrink-0 items-center gap-2.5">
              {stepper(-1)}
              <span aria-hidden className="flex items-center gap-1">{VIDEO_SIZES.map((_, index) => <span key={index} className={cn('size-1.5 rounded-full', index <= video.size ? (off ? 'bg-ink-muted' : 'bg-ink') : 'bg-line')} />)}</span>
              {stepper(1)}
            </span>
          )} />
          <Row muted={off} title={t('video.menu.vietnamese')} body={t('options.video.vietnameseBody')} control={(
            <Segmented disabled={off} label={t('video.menu.vietnamese')} value={video.vietnamese} hook="video-vietnamese" onPick={(vietnamese) => set({ vietnamese })}
              options={[['paused', t('video.vietnamese.paused')], ['always', t('video.vietnamese.always')], ['off', t('video.vietnamese.off')]]} />
          )} />
          <Setting disabled={off} id="meng-video-hover" hook="video-hover" title={t('videoPanel.hover')} body={t(video.hoverPause ? 'videoPanel.hover.on' : 'videoPanel.hover.off')} checked={video.hoverPause} onChange={(hoverPause) => set({ hoverPause })} />
        </Group>
        <Label muted={off}>{t('videoPanel.zone.display')}</Label>
        <Group>
          <Row muted={off} title={t('video.menu.view')} body={t(`videoPanel.view.${video.view}.note`)} control={(
            <Segmented disabled={off} label={t('video.menu.view')} value={video.view} hook="video-view" onPick={(view) => set({ view })}
              options={[['sentence', t('video.view.sentence')], ['short', t('video.view.short')]]} />
          )} />
          <Row muted={off} title={t('videoPanel.background')} control={(
            <Segmented disabled={off} label={t('videoPanel.background')} value={video.background} hook="video-background" onPick={(background) => set({ background })}
              options={[['dark', t('videoPanel.background.dark')], ['soft', t('videoPanel.background.soft')], ['none', t('videoPanel.background.none')]]} />
          )} />
        </Group>
        <Label muted={off}>{t('videoPanel.zone.controls')}</Label>
        <Group>
          <Setting disabled={off} id="meng-video-replay" hook="video-replay" title={t('videoPanel.replay.title')} body={t('videoPanel.replay.note')} checked={video.replay} onChange={(replay) => set({ replay })} />
          <Row muted={off} title={t('options.video.keys')} body={t('options.video.keysBody')} control={<span className="flex shrink-0 gap-1.5">{VIDEO_KEYS.map((key) => <kbd key={key} className={cn(KBD, off && 'text-ink-muted')}>{key}</kbd>)}</span>} />
        </Group>
      </div>
      <p className="-mt-2 mx-1 text-sm text-ink-soft">{t('options.video.shared')}</p>
    </div>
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
        <span className="font-medium">{t('options.export')}</span>
        <p className="text-sm text-ink-soft">{t('options.export.body')}</p>
        {pending.session === 'active' && pending.replica === 'partial' && exported === null && (
          <div className="flex items-start gap-2.5 rounded-lg border border-note-line bg-note px-3 py-2.5 text-sm"><CircleAlert className="mt-0.5 shrink-0" aria-hidden />{t('options.export.partial')}</div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" size="sm" disabled={exported === 'busy'} onClick={() => {
            setExported('busy');
            setExportTrouble(null);
            exportDevice().then(setExported, (error: unknown) => { setExported(null); setExportTrouble(codeOf(error)); });
          }} data-meng-export>{exported === 'busy' ? <Spinner /> : <Download />}{t('action.export')}</Button>
          {exported !== null && exported !== 'busy' && (
            <Badge variant="success" data-meng-export-done={exported.name}>{t('export.done', { name: exported.name })}</Badge>
          )}
        </div>
        {exported !== null && exported !== 'busy' && !exported.complete && (
          <div className="flex items-start gap-2.5 rounded-lg border border-note-line bg-note px-3 py-2.5 text-sm" data-meng-export-incomplete><CircleAlert className="mt-0.5 shrink-0" aria-hidden />{t('options.export.partial')}</div>
        )}
        {exportTrouble !== null && <p className="text-sm text-red-press" data-meng-note={exportTrouble}>{errorText(t, exportTrouble)}</p>}
      </div>
      <hr className="border-hair-soft" />
      <div className="grid gap-2">
        <label className="font-medium" htmlFor="meng-backend">{t('options.server')}</label>
        <p className="text-sm text-ink-soft">{signedIn ? t('options.server.locked') : t('options.server.body')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Input id="meng-backend" className="h-9 min-w-[220px] flex-1 bg-surface" value={backend} disabled={signedIn} data-meng-backend
            onChange={(event) => { setBackend(event.target.value); setServer('idle'); }} />
          {!signedIn && backend !== device.backendUrl && <Button variant="secondary" size="sm" onClick={() => void saveBackend().catch((error: unknown) => setServer(codeOf(error)))}>{t('options.server.save')}</Button>}
          {server === 'saved' && <Badge variant="success">{t('options.server.saved')}</Badge>}
        </div>
        {server !== 'idle' && server !== 'saved' && <p className="flex items-start gap-1.5 text-sm text-red-press" data-meng-note={server}><CircleAlert className="mt-0.5 shrink-0" aria-hidden />{errorText(t, server)}</p>}
      </div>
      <hr className="border-hair-soft" />
      <Setting id="meng-report" hook="report" bare title={t('options.report')} body={t('options.report.body')} checked={device.reportUsage} onChange={(on) => onDevice({ reportUsage: on })} />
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
          <AlertDialogTitle>{t('options.signOut.title', { n })}</AlertDialogTitle>
          <AlertDialogDescription className="text-pretty">{t('options.signOut.body')}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="mt-2 grid gap-3">
          <div className="grid gap-1.5">
            <Button size="lg" onClick={onKeep} data-meng-sign-out-keep>{t('options.signOut.keep')}</Button>
            <span className="text-center text-xs font-medium text-ink-muted">{t('options.signOut.keepHelp')}</span>
          </div>
          <Button variant="secondary" size="lg" onClick={onDiscard} data-meng-sign-out-discard>{t('options.signOut.discard', { n })}</Button>
          <Button variant="ghost" size="lg" onClick={onCancel}>{t('options.signOut.cancel')}</Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

void startPage(() => createRoot(document.getElementById('root')!).render(<IconProvider><Options /></IconProvider>));
