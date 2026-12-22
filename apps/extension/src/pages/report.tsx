import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Bug, ChevronDown, ChevronRight, Copy, Flag, Image as ImageIcon, Lightbulb, Puzzle, RefreshCw, ShieldCheck, TriangleAlert, WifiOff, X } from 'lucide-react';
import type { ReportId, ReportKind } from '@meng/domain';
import { REPORT_LIMITS, reportImageTypeOf } from '@meng/domain';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from '@meng/ui/components/alert-dialog';
import { Button } from '@meng/ui/components/button';
import { ConfirmPopover } from '@meng/ui/components/confirm-popover';
import { IconButton } from '@meng/ui/components/icon-button';
import { IconProvider } from '@meng/ui/components/icon-provider';
import { Logo, Mascot } from '@meng/ui/components/mascot';
import { Switch } from '@meng/ui/components/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@meng/ui/components/tooltip';
import type { MessageKey, Translate } from '@meng/ui/i18n';
import { providerText } from '@meng/ui/i18n';
import { cn } from '@meng/ui/lib/utils';
import { SEGMENT } from '@meng/ui/lib/segment';
import type { ReportOpening } from '../protocol.ts';
import { readDevicePrefs, readErrorLog, takeReportOpening } from '../storage.ts';
import { call, codeOf, startPage, usePrefs, useTranslate } from './call.ts';
import type { Facts, ItemId, Picked, Shot } from './report-state.ts';
import { EMAIL, IMAGE_TYPES, PLAIN_OPENING, SUPPORT_EMAIL, SUPPORT_URL, detailsOf, draftOf, sayOf, hostOf, itemsOf, pageOf, picksOf, previewOf } from './report-state.ts';
import './styles.css';

type Phase = { kind: 'form' } | { kind: 'sending' } | { kind: 'failed'; code: string } | { kind: 'sent'; id: ReportId; replied: boolean } | { kind: 'deleted'; id: ReportId };
/** Failures that a retry now cannot fix: the page says what to do instead of "Try again". After `rate_limited` a retry works later, so its button stays. */
const STOPS = new Set(['server_too_old', 'rate_limited', 'session_expired', 'invalid_request', 'too_large']);
const NO_RETRY = new Set(['server_too_old', 'session_expired', 'invalid_request', 'too_large']);
const KINDS: Array<[ReportKind, ReactNode]> = [['bug', <Bug key="bug" />], ['answer', <Flag key="answer" />], ['idea', <Lightbulb key="idea" />]];

async function factsOf(locale: string): Promise<Facts> {
  const manifest = chrome.runtime.getManifest();
  const [pending, me, device, errors, browser] = await Promise.all([
    call('pending').catch(() => null), call('account.me').catch(() => null), readDevicePrefs(), readErrorLog(), browserOf(),
  ]);
  const fund = me?.funds[0];
  const syncedAt = pending?.syncedAt ?? null;
  return {
    version: manifest.version, channel: 'update_url' in manifest ? 'store' : 'unpacked', browser, locale, screen: `${screen.width}×${screen.height}`,
    account: me === null ? (pending === null ? null : pending.session === 'none' ? { kind: 'guest' } : { kind: 'user', email: null }) : me.principal,
    funds: fund === undefined ? null : { used: fund.used, limit: fund.limit, daily: fund.owner === 'personal' },
    keys: [...new Set(device.byok.map((one) => one.provider))],
    sync: pending === null || pending.session === 'none' ? null : { at: syncedAt, changes: pending.changes.queued, lookups: pending.drafts.ready + pending.drafts.open },
    errors,
  };
}
async function browserOf(): Promise<string> {
  const agent = (navigator as Navigator & { userAgentData?: { getHighEntropyValues(hints: string[]): Promise<Record<string, unknown>> } }).userAgentData;
  if (agent === undefined) return navigator.userAgent;
  const high = await agent.getHighEntropyValues(['fullVersionList', 'platform', 'platformVersion', 'architecture']).catch(() => null);
  if (high === null) return navigator.userAgent;
  const brands = (high.fullVersionList as Array<{ brand: string; version: string }> | undefined ?? []).filter((one) => !/Not.?A.?Brand/i.test(one.brand));
  const brand = brands.find((one) => one.brand === 'Google Chrome') ?? brands.find((one) => one.brand !== 'Chromium') ?? brands[0];
  const words = (...parts: unknown[]): string => parts.filter((part) => typeof part === 'string' && part !== '').join(' ');
  return [brand === undefined ? 'unknown' : `${brand.brand} ${brand.version}`, words(high.platform, high.platformVersion), words(high.architecture)]
    .filter((part) => part !== '').join(' · ');
}

const base64Of = (bytes: Uint8Array): string => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};

function Report() {
  const prefs = usePrefs();
  const t = useTranslate(prefs);
  const [opening, setOpening] = useState<ReportOpening | null>(null);
  const [facts, setFacts] = useState<Facts | null>(null);
  const [kind, setKind] = useState<ReportKind>('bug');
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  const [shots, setShots] = useState<Shot[]>([]);
  const [shotError, setShotError] = useState<string | null>(null);
  const [reply, setReply] = useState(true);
  const [email, setEmail] = useState('');
  const [share, setShare] = useState(true);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [dataOpen, setDataOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [spotOpen, setSpotOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });
  const [withdrawFailed, setWithdrawFailed] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const id = location.hash.replace(/^#/, '');
    void (id === '' ? Promise.resolve(null) : takeReportOpening(id)).catch(() => null).then((found) => {
      const used = found ?? PLAIN_OPENING;
      setOpening(used);
      setKind(used.kind);
      setPicked(picksOf(used));
      setDataOpen(used.lookup !== null);
    });
  }, []);
  useEffect(() => {
    if (prefs === null) return;
    document.title = t('report.title');
    void factsOf(prefs.locale).then(setFacts);
  }, [prefs, t]);

  const signedIn = facts?.account?.kind === 'user';
  const accountEmail = facts?.account?.kind === 'user' ? facts.account.email : null;
  /** The email is typed when the device has no account, or has one whose email it could not read (offline, expired session). */
  const typed = !signedIn || accountEmail === null;
  const replyTo = !typed ? (reply ? accountEmail : null) : (EMAIL.test(email.trim()) ? email.trim() : null);
  const details = useMemo(() => (opening === null || facts === null || picked === null ? [] : detailsOf(opening, facts, picked, share, sayOf(t))), [opening, facts, picked, share, t]);
  const draft = draftOf(kind, text, replyTo, details, shots);
  const fromError = opening?.error !== null && opening?.error !== undefined;
  const payload = previewOf(draft, shots, { label: (key) => t.maybe(`report.field.${key}`), kind: (one) => t(`report.kind.${one}`), empty: t('report.field.empty') });
  const needsText = !(fromError && kind === 'bug') && text.trim() === '';

  if (prefs === null || opening === null || picked === null) return null;

  const addFiles = async (files: Iterable<File>) => {
    setShotError(null);
    const added: Shot[] = [];
    for (const one of files) {
      if (shots.length + added.length >= REPORT_LIMITS.images) {
        setShotError(t('report.shotMax'));
        break;
      }
      const name = one.name === '' ? `anh-${shots.length + added.length + 1}.png` : one.name;
      if (one.size > REPORT_LIMITS.imageBytes) {
        setShotError(t('report.shotTooBig', { name }));
        continue;
      }
      const bytes = new Uint8Array(await one.arrayBuffer());
      const type = reportImageTypeOf(bytes);
      if (type === null) {
        setShotError(t('report.shotWrongType', { name }));
        continue;
      }
      added.push({ name, type, data: base64Of(bytes), bytes: one.size });
    }
    if (added.length > 0) setShots((held) => [...held, ...added].slice(0, REPORT_LIMITS.images));
  };
  const send = () => {
    setTried(true);
    if (needsText || (typed && email.trim() !== '' && replyTo === null)) return;
    setPreview(false);
    setPhase({ kind: 'sending' });
    call('report', draft).then(
      (receipt) => setPhase({ kind: 'sent', id: receipt.id, replied: replyTo !== null }),
      (error: unknown) => setPhase({ kind: 'failed', code: codeOf(error) }),
    );
  };
  const again = () => {
    setPhase({ kind: 'form' });
    setText('');
    setShots([]);
    setTried(false);
    setWithdrawFailed(false);
  };
  const withdraw = (id: ReportId) => {
    setWithdrawFailed(false);
    return call('withdrawReport', id).then(() => setPhase({ kind: 'deleted', id }), () => setWithdrawFailed(true));
  };
  const flip = (id: ItemId) => setPicked((held) => (held === null ? held : { ...held, [id]: !held[id], ...(id === 'host' && held.host ? { url: false } : {}) }));

  const page = pageOf(opening);
  const items = itemsOf(opening, picked);
  const subOf = (id: ItemId): string => {
    switch (id) {
      case 'app': return facts === null ? '…' : `Meng ${facts.version}, ${facts.browser.split(' · ').slice(0, 2).join(', ')}`;
      case 'account':
        if (facts === null) return '…';
        if (facts.keys.length > 0) return t('report.item.account.keys', { keys: facts.keys.map((key) => providerText(t, key)).join(', ') });
        return t(signedIn ? 'report.item.account.user' : 'report.item.account.guest');
      case 'errors': return facts === null ? '…' : facts.errors.length === 0 ? t('report.item.errors.none') : t('report.item.errors.count', { count: facts.errors.length });
      case 'spot': return t('report.item.spot.sub');
      case 'host': return picked.url ? t('report.item.host.full') : t('report.item.host.sub', { host: page === null ? '' : hostOf(page) ?? '' });
      case 'url': return t('report.item.url.sub');
      case 'lookup': return opening.lookup === null ? '' : t('report.item.lookup.sub', { word: opening.lookup.text, sentence: opening.lookup.sentence });
    }
  };
  const titleOf = (id: ItemId): MessageKey => `report.item.${id}` as MessageKey;
  const shortOf = (id: ItemId): MessageKey => `report.item.${id}.short` as MessageKey;
  const chosen = items.filter((id) => picked[id]).map((id) => t(shortOf(id)));
  const summary = !share ? t('report.data.noneSub')
    : chosen.length === 0 ? t('report.data.nothing')
    : t('report.data.summary', { list: chosen.join(', ').replace(/^./, (first) => first.toLocaleUpperCase()) });
  /** The log entry of the error the page was opened from. The background stamps its own time when it logs, so the two times differ by a few milliseconds. */
  const sameError = opening.error === null || facts === null ? null
    : facts.errors.findLast((one) => one.code === opening.error?.code && Math.abs(one.at - opening.error.at) < 10_000) ?? null;
  const errorTime = opening.error === null ? '' : new Date(opening.error.at).toLocaleTimeString(t.locale === 'vi' ? 'vi-VN' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  const greeting = kind === 'idea' ? t('report.ideaHello') : fromError ? t('report.oops') : t('report.hello');
  const placeholder = t(kind === 'bug' ? (fromError ? 'report.placeholder.bugError' : 'report.placeholder.bug') : kind === 'answer' ? 'report.placeholder.answer' : 'report.placeholder.idea');
  const emailInvalid = tried && typed && email.trim() !== '' && replyTo === null;
  const textInvalid = tried && needsText;

  const failedTitle = phase.kind !== 'failed' ? null
    : phase.code === 'server_too_old' ? t('report.failed.too_old')
    : phase.code === 'rate_limited' ? t('report.failed.rate_limited')
    : phase.code === 'session_expired' ? t('report.failed.session_expired')
    : phase.code === 'capacity_exhausted' ? t('report.failed.busy')
    : phase.code === 'invalid_request' || phase.code === 'too_large' ? t('report.failed.refused')
    : phase.code === 'offline' ? t('report.failed.offline') : t('report.failed.other');

  return (
    <main data-meng-report data-meng-report-phase={phase.kind} data-meng-report-from={opening.from}
      className="isolate mx-auto grid max-w-[668px] grid-cols-[minmax(0,1fr)] gap-4 px-6 pt-10 pb-12 max-sm:px-3.5 max-sm:pt-6"
      onPaste={(event) => { if (phase.kind === 'form' || phase.kind === 'failed') void addFiles([...event.clipboardData.files]); }}>
      {(phase.kind === 'form' || phase.kind === 'sending' || phase.kind === 'failed') && (
        <>
          <header className="mb-1 flex items-start gap-3.5">
            <Logo mark height={36} />
            <div>
              <h1 className="text-xl leading-7 font-semibold">{greeting}</h1>
              <p className="mt-0.5 text-sm leading-5 text-ink-soft">{fromError && kind !== 'idea' ? t('report.oopsSub', { time: errorTime }) : t('report.helloSub')}</p>
            </div>
          </header>

          {phase.kind === 'failed' && (
            <div role="alert" data-meng-report-failed={phase.code} className="flex items-start gap-2.5 rounded-xl bg-red-soft p-3.5 text-sm leading-5">
              {phase.code === 'offline' ? <WifiOff className="mt-0.5 shrink-0 text-red-press" /> : <TriangleAlert className="mt-0.5 shrink-0 text-red-press" />}
              <div className="grid gap-2">
                <p><b className="text-red-press">{failedTitle}</b> {STOPS.has(phase.code) ? '' : t(phase.code === 'offline' ? 'report.failed.offlineBody' : 'report.failed.body')}</p>
                <div className="flex flex-wrap gap-2">
                  {!NO_RETRY.has(phase.code) && <Button size="sm" variant="secondary" onClick={send}><RefreshCw />{t('report.retry')}</Button>}
                  <Button size="sm" variant="secondary" onClick={() => setPreview(true)}><Copy />{t('report.copyForEmail')}</Button>
                </div>
              </div>
            </div>
          )}

          <div role="group" aria-label={t('report.kinds')} className={cn(SEGMENT.group, 'w-fit max-w-full flex-wrap')}>
            {KINDS.map(([one, icon]) => (
              <button key={one} type="button" aria-pressed={kind === one} onClick={() => setKind(one)} data-meng-report-kind={one}
                className={cn(SEGMENT.item, 'inline-flex items-center gap-1.5 [&_svg]:size-[14px]')}>
                {icon}{t(`report.kind.${one}`)}
              </button>
            ))}
          </div>

          <div className={cn('rounded-lg border bg-surface transition-[border-color,box-shadow] focus-within:border-ink focus-within:ring-3 focus-within:ring-halo', textInvalid ? 'border-red-deep' : 'border-field-line')}
            onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void addFiles([...event.dataTransfer.files]); }}>
            <label className="sr-only" htmlFor="meng-report-text">{t(`report.ask.${kind}`)}</label>
            <textarea id="meng-report-text" value={text} onChange={(event) => setText(event.target.value)} placeholder={placeholder} maxLength={REPORT_LIMITS.message}
              aria-invalid={textInvalid} data-meng-report-text
              className="block min-h-[150px] w-full resize-y rounded-t-xl border-0 bg-transparent px-4 pt-3.5 pb-1.5 text-base leading-6 text-ink outline-none placeholder:text-ink-muted" />
            {shots.length > 0 && (
              <div className="flex flex-wrap gap-2.5 px-4 pt-1 pb-2">
                {shots.map((shot, index) => (
                  <div key={`${shot.name}-${index}`} className="relative grid w-24 gap-1" data-meng-report-shot={shot.name}>
                    <img src={`data:${shot.type};base64,${shot.data}`} alt={shot.name} className="h-15 w-24 rounded-lg border border-hair object-cover" />
                    <IconButton size="icon-sm" label={t('report.removeShot', { name: shot.name })} onClick={() => setShots((held) => held.filter((_, at) => at !== index))}
                      className="absolute -top-2.5 -right-2.5 rounded-full bg-ink text-surface hover:bg-ink-soft hover:text-surface [&_svg]:size-3"><X /></IconButton>
                  </div>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2 px-2 pt-1.5 pb-2">
              {shots.length < REPORT_LIMITS.images && (
                <Tooltip>
                  <TooltipTrigger render={<Button variant="ghost" size="sm" onClick={() => file.current?.click()} data-meng-report-add-shot />}><ImageIcon />{t('report.addShot')}</TooltipTrigger>
                  <TooltipContent>{t('report.addShotHint')}</TooltipContent>
                </Tooltip>
              )}
              <input ref={file} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden onChange={(event) => { void addFiles([...(event.target.files ?? [])]); event.target.value = ''; }} />
              {fromError && kind === 'bug' && <span className="ml-auto pr-2 text-xs text-ink-muted">{t('report.optional')}</span>}
            </div>
          </div>
          {textInvalid && <p className="-mt-2 text-[13px] leading-[18px] font-medium text-red-press" role="alert">{t('report.needText')}</p>}
          {shotError !== null && <p className="-mt-2 text-[13px] leading-[18px] font-medium text-red-press" role="alert">{shotError}</p>}

          {!typed && (
            <label className="flex cursor-pointer items-center gap-2.5 text-sm text-ink-soft">
              <input type="checkbox" checked={reply} onChange={() => setReply(!reply)} className="size-[18px] cursor-pointer accent-red-deep" data-meng-report-reply />
              <span>{t('report.replyVia')} <b className="font-medium text-ink">{accountEmail}</b></span>
            </label>
          )}
          {typed && facts !== null && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-soft">
              <label htmlFor="meng-report-email">{t('report.guestEmail')}</label>
              <input id="meng-report-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder={t('report.emailPlaceholder')}
                maxLength={REPORT_LIMITS.replyTo} aria-invalid={emailInvalid} data-meng-report-email
                className={cn('min-h-9 flex-[1_1_220px] rounded-lg border bg-surface px-2.5 text-sm text-ink outline-none focus-visible:border-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink', emailInvalid ? 'border-red-deep' : 'border-field-line')} />
              {emailInvalid && <p className="w-full text-[13px] leading-[18px] font-medium text-red-press" role="alert">{t('report.badEmail')}</p>}
            </div>
          )}

          <section className="overflow-hidden rounded-xl border border-hair bg-surface" data-meng-report-data={dataOpen ? 'open' : 'closed'}>
            <button type="button" aria-expanded={dataOpen} onClick={() => setDataOpen(!dataOpen)}
              className="flex w-full cursor-pointer items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-cream focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-hair bg-well text-ink-soft"><Puzzle /></span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{share ? t('report.data.title') : t('report.data.none')}</span>
                <span className="block text-[13px] leading-[18px] text-ink-muted">{summary}</span>
              </span>
              <ChevronDown className={cn('shrink-0 text-ink-muted transition-transform motion-reduce:transition-none', dataOpen && 'rotate-180')} />
            </button>
            {dataOpen && (
              <div className="grid gap-3 border-t border-hair-soft px-3.5 pt-1 pb-3.5">
                <div className="flex items-center justify-between gap-3 pt-2.5 font-medium">
                  <span>{t('report.data.switch')}</span>
                  <Switch checked={share} onCheckedChange={setShare} aria-label={t('report.data.switchLabel')} data-meng-report-share />
                </div>
                {share ? (
                  <div className="overflow-hidden rounded-xl border border-hair">
                    {items.map((id) => (
                      <div key={id} className="border-t border-hair-soft px-3 py-2.5 first:border-t-0" data-meng-report-item={id} data-on={picked[id]}>
                        <label className="flex cursor-pointer items-start gap-2.5">
                          <input type="checkbox" checked={picked[id]} onChange={() => flip(id)} className="mt-px size-[18px] shrink-0 cursor-pointer accent-red-deep" />
                          <span>
                            <span className="block font-medium">{t(titleOf(id))}</span>
                            <span className={cn('block text-[13px] leading-[18px]', picked[id] ? 'text-ink-soft' : 'text-ink-muted')}>{subOf(id)}</span>
                          </span>
                        </label>
                        {id === 'errors' && facts !== null && facts.errors.length > 0 && (
                          <More t={t} open={logOpen} onToggle={() => setLogOpen(!logOpen)}>
                            {[...facts.errors].reverse().map((one, index) => (
                              <div key={index} className={cn(one === sameError && '-mx-1.5 rounded bg-note px-1.5')}>
                                <b className="font-medium text-ink">{new Date(one.at).toLocaleTimeString(t.locale === 'vi' ? 'vi-VN' : 'en-GB', { hour: '2-digit', minute: '2-digit' })}</b>
                                {'  '}{t.maybe(`error.${one.code}`) ?? one.code}{'  '}<span className="text-ink-muted">{t(`report.surface.${one.surface}`)}</span>
                              </div>
                            ))}
                          </More>
                        )}
                        {id === 'spot' && opening.spot !== null && (
                          <More t={t} open={spotOpen} onToggle={() => setSpotOpen(!spotOpen)}>
                            <SpotLine label={t('report.spot.selected')} value={opening.spot.selected} />
                            <SpotLine label={t('report.spot.snapped')} value={opening.spot.snapped} />
                            <SpotLine label={t('report.spot.sentence')} value={opening.spot.sentence} />
                            {opening.spot.html !== '' && <SpotLine label={t('report.spot.html')} value={opening.spot.html} code />}
                          </More>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="rounded-lg border border-hair bg-well px-3 py-2.5 text-[13px] leading-[18px]">{replyTo === null ? t('report.data.off') : t('report.data.offReply')}</p>
                )}
                <p className="flex items-start gap-2 text-[13px] leading-[18px] text-ink-soft">
                  <ShieldCheck className="mt-0.5 size-3.5! shrink-0 text-jade" />
                  <span>{t('report.data.never')} <button type="button" onClick={() => setPreview(true)} data-meng-report-preview
                    className="cursor-pointer font-medium text-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">{t('report.data.seeAll')}</button></span>
                </p>
              </div>
            )}
          </section>

          <div className="mt-1 flex flex-wrap items-center gap-4">
            <Button size="lg" className="min-w-[150px] text-base" onClick={send} disabled={phase.kind === 'sending'} data-meng-report-send>
              {phase.kind === 'sending' ? <>{t('report.sending')}<span className="meng-dots" aria-hidden><i /><i /><i /></span></> : t('report.send')}
            </Button>
            <p className="text-[13px] leading-[18px] text-ink-muted">{t('report.sendNote1')}<br />{t('report.sendNote2')}</p>
          </div>
        </>
      )}

      {phase.kind === 'sent' && (
        <section aria-live="polite" className="grid justify-items-center gap-2.5 px-6 pt-12 pb-6 text-center" data-meng-report-sent={phase.id}>
          <Mascot pose="cheer" size={120} />
          <h2 className="text-xl leading-7 font-semibold">{t('report.sent.title')}</h2>
          <p className="max-w-[440px] text-sm leading-5 text-ink-soft">{phase.replied ? t('report.sent.reply') : t('report.sent.noReply')}</p>
          <p className="text-sm leading-5 text-ink-soft">{t('report.sent.code')} <b className="rounded-md border border-hair bg-well px-1.5 py-0.5 font-mono text-[13px] font-medium text-ink">{phase.id}</b></p>
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            <Button variant="secondary" onClick={() => void chrome.tabs.getCurrent().then((tab) => (tab?.id === undefined ? window.close() : chrome.tabs.remove(tab.id)))}>{t('report.closePage')}</Button>
            <Button variant="ghost" onClick={again}>{t('report.again')}</Button>
          </div>
          <p className="mt-1 flex items-center gap-1 text-[13px] text-ink-soft">
            {t('report.withdrawLead')}
            <ConfirmPopover side="bottom" align="center" confirm={t('report.withdraw')} cancel={t('erase.cancel')} onConfirm={() => withdraw(phase.id)}
              trigger={<Button variant="destructive-quiet" size="sm" data-meng-report-withdraw>{t('report.withdraw')}</Button>}>
              <p className="text-pretty text-ink-soft">{t('report.withdrawAsk')}</p>
            </ConfirmPopover>
          </p>
          {withdrawFailed && <p className="text-[13px] font-medium text-red-press" role="alert">{t('report.withdrawFailed')}</p>}
        </section>
      )}
      {phase.kind === 'deleted' && (
        <section className="grid justify-items-center gap-2.5 px-6 pt-12 pb-6 text-center" data-meng-report-deleted={phase.id}>
          <h2 className="text-xl leading-7 font-semibold">{t('report.deleted.title')}</h2>
          <p className="text-sm leading-5 text-ink-soft">{t('report.deleted.body', { code: phase.id })}</p>
          <Button variant="secondary" onClick={again}>{t('report.newMessage')}</Button>
        </section>
      )}

      <p className="mt-5 border-t border-hair pt-4 text-center text-[13px] leading-[18px] text-ink-muted">
        {withParts(t('report.foot', { support: '\u0000support\u0000', email: '\u0000email\u0000' }), {
          support: <a key="support" href={SUPPORT_URL} target="_blank" rel="noopener" className="font-medium text-ink-soft underline underline-offset-2">{t('report.supportLink')}</a>,
          email: <a key="email" href={`mailto:${SUPPORT_EMAIL}`} className="text-ink-soft">{SUPPORT_EMAIL}</a>,
        })}
      </p>

      <AlertDialog open={preview} onOpenChange={setPreview}>
        <AlertDialogContent className="max-h-[calc(100vh-48px)] grid-rows-[auto_minmax(0,1fr)_auto] p-0 data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[560px]" data-meng-report-preview-dialog>
          <AlertDialogHeader className="flex flex-row items-start gap-3 px-4.5 pt-4.5 text-left">
            <div className="grid flex-1 gap-0.5">
              <AlertDialogTitle>{t('report.preview.title')}</AlertDialogTitle>
              <AlertDialogDescription className="text-[13px] leading-[18px] text-ink-soft">{t('report.preview.sub')}</AlertDialogDescription>
            </div>
            <Button variant="ghost" size="icon-sm" aria-label={t('report.preview.close')} onClick={() => setPreview(false)}><X /></Button>
          </AlertDialogHeader>
          <pre className="mx-4.5 min-h-0 overflow-auto rounded-lg bg-paper px-3.5 py-3 font-mono text-xs leading-[19px] whitespace-pre-wrap text-ink" data-meng-report-payload>{payload}</pre>
          <Copied t={t} text={payload} onClose={() => setPreview(false)} />
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}

function Copied({ t, text, onClose }: { t: Translate; text: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 px-4.5 pt-3.5 pb-4.5">
      <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}><Copy />{copied ? t('report.preview.copied') : t('report.preview.copy')}</Button>
      <span className="flex-1" />
      <Button size="sm" variant="ghost" onClick={onClose}>{t('report.preview.close')}</Button>
    </div>
  );
}
function More({ t, open, onToggle, children }: { t: Translate; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <>
      <button type="button" aria-expanded={open} onClick={onToggle}
        className="mt-1.5 ml-7 inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-ink-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink [&_svg]:size-3">
        {open ? <ChevronDown /> : <ChevronRight />}{open ? t('report.hide') : t('report.show')}
      </button>
      {open && <div className="mt-2 ml-7 grid gap-1 rounded-lg bg-paper px-2.5 py-2 text-xs leading-[18px] text-ink-soft">{children}</div>}
    </>
  );
}
function SpotLine({ label, value, code = false }: { label: string; value: string; code?: boolean }) {
  return (
    <div className="flex items-baseline gap-2 text-[13px]">
      <span className="w-[104px] shrink-0 text-ink-muted">{label}</span>
      <span className={cn('min-w-0 font-mono text-xs break-all text-ink', !code && 'font-medium')}>{value}</span>
    </div>
  );
}
function withParts(text: string, parts: Record<string, ReactNode>): ReactNode {
  return text.split('\u0000').map((piece, index) => (index % 2 === 1 && Object.hasOwn(parts, piece) ? parts[piece] : piece));
}

void startPage(() => createRoot(document.getElementById('root')!).render(<IconProvider><Report /></IconProvider>));
