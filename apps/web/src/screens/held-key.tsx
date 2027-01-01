import { useCallback, useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, EyeOff, Info, LockKeyhole, Pause, Play, Send, Server, ShieldCheck, Trash2, Users, Wallet } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { GroupStatus, HeldKeyChange, HeldKeyStatus, HeldKeyView, Open, ProviderId, Timestamp } from '@meng/domain';
import { HELD_KEY, heldSecretProblem, nextDay } from '@meng/domain';
import { Badge } from '@meng/ui/components/badge';
import { Button } from '@meng/ui/components/button';
import { CardFooter } from '@meng/ui/components/card';
import { ConfirmPopover } from '@meng/ui/components/confirm-popover';
import { Input } from '@meng/ui/components/input';
import { Mascot } from '@meng/ui/components/mascot';
import { ToggleGroup, ToggleGroupItem } from '@meng/ui/components/toggle-group';
import type { MessageKey, Translate } from '@meng/ui/i18n';
import { dayText, numberText, providerText, timeText } from '@meng/ui/i18n';
import { ErrorNote, Lead, Loading, Notice, Said, Sheet, Trouble, withParts } from '../show.tsx';
import { useT } from '../locale.tsx';
import { hrefOf } from '../route.ts';
import { useFail, useWeb } from '../use.ts';

const CONSOLE_URL = 'https://platform.claude.com/settings/workspaces';
const PROVIDER: ProviderId = 'anthropic';

type Step = 'intro' | 'key' | 'model';
interface Draft { secret: string; capMicroUsd: number; mine: boolean; model: string | null; share: boolean }
const EMPTY: Draft = { secret: '', capMicroUsd: HELD_KEY.defaultCap, mine: false, model: null, share: false };

const modelText = (t: Translate, model: string): string => t.maybe(`model.${model}`) ?? model;
export const usdNumber = (t: Translate, micro: number, digits: number): string => (micro / 1_000_000).toLocaleString(t.locale === 'vi' ? 'vi-VN' : 'en-GB', { maximumFractionDigits: digits });
const CENT = 10_000;
export const usdText = (t: Translate, micro: number): string => t('web.held.cap.usd', { amount: usdNumber(t, micro, 2) });
/** Rounded down to a thousand, as an estimate reads. */
const lookupsFor = (micro: number): number => Math.floor(micro / HELD_KEY.lookupMicroUsd / 1000) * 1000;

/** The key an account keeps at Meng: what Meng does with it, the two steps that send it, then how it is doing. */
export function HeldKeyScreen() {
  const { meng } = useWeb();
  const t = useT();
  const fail = useFail();
  const [status, setStatus] = useState<HeldKeyStatus | null>(null);
  const [group, setGroup] = useState<GroupStatus | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<MessageKey | null>(null);
  const [step, setStep] = useState<Step>('intro');
  const [replacing, setReplacing] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY);

  const load = useCallback(() => {
    setFailed(null);
    Promise.all([meng.heldKey.status(), meng.group.status()]).then(([held, mine]) => {
      setGroup(mine);
      setStatus(held);
    }, (thrown: unknown) => setFailed(fail(thrown)));
  }, [meng, fail]);
  useEffect(load, [load]);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [step]);

  const act = async (run: () => Promise<HeldKeyStatus>, said: MessageKey | null): Promise<boolean> => {
    setError(null);
    setDone(null);
    try {
      setStatus(await run());
      setDone(said);
      return true;
    } catch (thrown) {
      setError(fail(thrown));
      return false;
    }
  };
  const go = (next: Step) => { setError(null); setDone(null); setStep(next); };
  const leaveForm = () => { setDraft(EMPTY); setReplacing(false); go('intro'); };

  /** A new group can start only from an account that is in none. */
  const shares = !replacing && group !== null && group.led === null && group.joined === null;
  const models = status?.offers.find((offer) => offer.provider === PROVIDER)?.models ?? [];
  const model = draft.model ?? models[0] ?? null;
  const send = async () => {
    if (model === null) return;
    const sent = await act(() => meng.heldKey.send({ provider: PROVIDER, model, secret: draft.secret, capMicroUsd: draft.capMicroUsd, mine: true }), 'web.held.sent');
    if (!sent) return;
    if (draft.share && shares) window.location.hash = hrefOf({ screen: 'group' });
    setDraft(EMPTY);
    setReplacing(false);
    setStep('intro');
  };

  if (failed !== null) return <section data-meng-screen="held"><Trouble code={failed} onRetry={load} /></section>;
  if (status === null) return <section data-meng-screen="held"><Loading /></section>;
  const { key } = status;
  const note = done === null ? null : <Notice tone="good" icon={CircleCheck} data="done">{t(done)}</Notice>;
  if (key !== null && !replacing) {
    return (
      <section data-meng-screen="held" className="flex flex-col gap-6">
        <Lead title={t('web.held.own.title')}>{t('web.held.own.lead')}</Lead>
        {note}
        {error !== null && <ErrorNote code={error} />}
        <HeldKeyCard key={key.createdAt} held={key} group={group} canSend={status.accepting === 'open'}
          onChange={(change) => act(() => meng.heldKey.change(change), null)}
          onDelete={() => act(() => meng.heldKey.delete(), 'web.held.deleted')}
          onReplace={() => { setReplacing(true); go('key'); }} />
      </section>
    );
  }
  if (status.accepting !== 'open' || model === null) {
    const full = status.accepting === 'full';
    return (
      <section data-meng-screen="held" className="flex flex-col gap-6">
        {note}
        <Said pose="sleep" title={t(full ? 'web.held.full.title' : 'web.held.closed.title')} data={full ? 'full' : 'closed'}><p>{t(full ? 'web.held.full.body' : 'web.held.closed.body')}</p></Said>
      </section>
    );
  }
  return (
    <section data-meng-screen="held" data-meng-step={step} className="flex flex-col gap-6">
      {note}
      {step === 'intro' && <Intro backupDays={status.backupDays} onStart={() => go('key')} />}
      {step === 'key' && <KeyStep draft={draft} model={model} onDraft={setDraft} onBack={leaveForm} onNext={() => go('model')} />}
      {step === 'model' && <ModelStep models={models} model={model} share={shares ? draft.share : null} error={error} onModel={(picked) => setDraft({ ...draft, model: picked })} onShare={(share) => setDraft({ ...draft, share })} onBack={() => go('key')} onSend={send} />}
    </section>
  );
}

const PROMISES: Array<{ icon: LucideIcon; title: MessageKey; body: MessageKey }> = [
  { icon: LockKeyhole, title: 'web.held.lock.title', body: 'web.held.lock.body' },
  { icon: EyeOff, title: 'web.held.oneWay.title', body: 'web.held.oneWay.body' },
  { icon: ShieldCheck, title: 'web.held.only.title', body: 'web.held.only.body' },
  { icon: Wallet, title: 'web.held.limits.title', body: 'web.held.limits.body' },
  { icon: Trash2, title: 'web.held.stop.title', body: 'web.held.stop.body' },
];

export function Intro({ backupDays, onStart }: { backupDays: number | null; onStart: () => void }) {
  const t = useT();
  const bodyOf = (body: MessageKey): string => {
    if (body !== 'web.held.stop.body') return t(body);
    return backupDays === null ? t('web.held.stop.bodyNoDays') : t(body, { days: numberText(t, backupDays) });
  };
  return (
    <>
      <div className="flex items-center gap-4">
        <Mascot pose="normal" size={72} />
        <Lead title={t('web.held.title')}>{t('web.held.lead')}</Lead>
      </div>
      <div className="grid gap-2">
        <h2 className="px-1 text-[13px] leading-5 font-medium text-ink-muted">{t('web.held.how')}</h2>
        <Sheet data="held-promises">
          {PROMISES.map(({ icon: Icon, title, body }) => (
            <div key={title} className="grid grid-cols-[32px_1fr] gap-x-3 border-t border-hair-soft px-3.5 py-3.5 first:border-t-0">
              <span className="grid size-8 place-items-center rounded-lg border border-hair bg-well text-ink-soft"><Icon size={16} aria-hidden /></span>
              <div className="grid gap-0.5">
                <h3 className="text-sm leading-5 font-medium">{t(title)}</h3>
                <p className="text-[13px] leading-[19px] text-ink-soft text-pretty">{bodyOf(body)}</p>
              </div>
            </div>
          ))}
        </Sheet>
      </div>
      <Notice tone="note" icon={Info} data="honest"><p className="text-pretty">{t('web.held.honest')}</p></Notice>
      <div className="flex justify-end"><Button size="lg" onClick={onStart} data-meng-held-start>{t('web.held.start')}</Button></div>
    </>
  );
}

function StepHead({ step, title, children }: { step: number; title: string; children?: ReactNode }) {
  const t = useT();
  return (
    <div className="grid max-w-[560px] gap-1">
      <p className="text-[13px] leading-5 font-medium text-ink-muted">{t('web.held.step', { step, total: 2 })}</p>
      <h1 className="text-[22px] leading-7 font-semibold tracking-[-0.01em] text-balance">{title}</h1>
      {children !== undefined && <p className="text-[15px] leading-[22px] text-ink-soft text-pretty">{children}</p>}
    </div>
  );
}

function ConsoleLink({ children }: { children: ReactNode }) {
  return <a className="font-medium text-red-ink underline-offset-4 hover:underline" href={CONSOLE_URL} target="_blank" rel="noopener noreferrer" data-meng-console>{children}</a>;
}

function CapChoice({ value, disabled = false, labelledBy, onPick }: { value: number; disabled?: boolean; labelledBy: string; onPick: (cap: number) => void }) {
  const t = useT();
  return (
    <ToggleGroup variant="segment" value={[String(value)]} disabled={disabled} aria-labelledby={labelledBy} data-meng-held-caps
      onValueChange={(next) => { if (next[0] !== undefined && next[0] !== String(value)) onPick(Number(next[0])); }}>
      {HELD_KEY.caps.map((cap) => <ToggleGroupItem key={cap} value={String(cap)} data-meng-held-cap={cap}>{usdText(t, cap)}</ToggleGroupItem>)}
    </ToggleGroup>
  );
}

const DO: Array<{ title: MessageKey; why: MessageKey | null }> = [
  { title: 'web.held.do.workspace', why: 'web.held.do.workspaceWhy' },
  { title: 'web.held.do.limit', why: 'web.held.do.limitWhy' },
  { title: 'web.held.do.key', why: null },
];

function KeyStep({ draft, model, onDraft, onBack, onNext }: { draft: Draft; model: string; onDraft: (draft: Draft) => void; onBack: () => void; onNext: () => void }) {
  const t = useT();
  const id = useId();
  const [asked, setAsked] = useState(false);
  const problem = heldSecretProblem(PROVIDER, draft.secret);
  const shown = problem !== null && (problem === 'wrong_kind' || asked) ? problem : null;
  return (
    <form className="flex flex-col gap-5" autoComplete="off" onSubmit={(event) => {
      event.preventDefault();
      setAsked(true);
      if (problem === null && draft.mine) onNext();
    }}>
      <StepHead step={1} title={t('web.held.key.title')}>{withParts(t('web.held.key.lead'), { console: <ConsoleLink>{t('web.held.console')}</ConsoleLink> })}</StepHead>
      <Sheet data="held-steps">
        <ol>
          {DO.map(({ title, why }, index) => (
            <li key={title} className="grid grid-cols-[24px_1fr] gap-x-3 border-t border-hair-soft px-3.5 py-3 first:border-t-0">
              <span className="grid size-6 place-items-center rounded-full bg-sunk text-xs font-medium tabular-nums" aria-hidden>{index + 1}</span>
              <div className="grid gap-0.5 pt-0.5">
                <span className="text-sm leading-5 font-medium">{t(title)}</span>
                {why !== null && <span className="text-[13px] leading-[19px] text-ink-soft">{t(why)}</span>}
              </div>
            </li>
          ))}
        </ol>
      </Sheet>
      <div className="grid gap-1.5">
        <label className="text-sm font-medium" htmlFor={`${id}-key`}>{t('web.held.key.label')}</label>
        <Input id={`${id}-key`} type="password" value={draft.secret} autoComplete="off" spellCheck={false} maxLength={HELD_KEY.secretLength + 1} placeholder={t('web.held.key.placeholder')}
          aria-invalid={shown !== null} aria-describedby={`${id}-hint`} className="font-mono placeholder:font-sans" data-meng-held-secret
          onChange={(event) => onDraft({ ...draft, secret: event.target.value.trim() })} />
        <p id={`${id}-hint`} className={`text-[13px] leading-[18px] ${shown === null ? 'text-ink-muted' : 'font-medium text-red-press'}`} role={shown === null ? undefined : 'alert'} data-meng-held-problem={shown ?? undefined}>
          {t(shown === null ? 'web.held.key.hint' : shown === 'wrong_kind' ? 'web.held.key.wrongKind' : 'web.held.key.notAKey')}
        </p>
      </div>
      <div className="grid gap-1.5">
        <span id={`${id}-cap`} className="text-sm font-medium">{t('web.held.cap')}</span>
        <CapChoice value={draft.capMicroUsd} labelledBy={`${id}-cap`} onPick={(capMicroUsd) => onDraft({ ...draft, capMicroUsd })} />
        <p className="text-[13px] leading-[18px] text-ink-muted">{t('web.held.cap.note', { model: modelText(t, model), n: numberText(t, lookupsFor(draft.capMicroUsd)) })}</p>
      </div>
      <label className="flex cursor-pointer items-start gap-2.5 rounded-lg py-1 text-sm leading-5 pointer-coarse:py-3">
        <input type="checkbox" checked={draft.mine} onChange={() => onDraft({ ...draft, mine: !draft.mine })} className="mt-px size-[18px] shrink-0 cursor-pointer accent-red-deep" data-meng-held-mine />
        <span>{t('web.held.mine')}</span>
      </label>
      <details className="text-[13px] leading-[19px] text-ink-soft">
        <summary className="w-fit cursor-pointer rounded-md font-medium text-ink pointer-coarse:py-3">{t('web.held.whyClaude')}</summary>
        <p className="mt-1.5 text-pretty">{t('web.held.whyClaudeBody')}</p>
      </details>
      <div className="flex justify-between gap-3">
        <Button type="button" variant="ghost" size="lg" onClick={onBack} data-meng-held-back>{t('web.held.back')}</Button>
        <Button type="submit" size="lg" disabled={draft.secret === '' || !draft.mine} data-meng-held-next>{t('web.held.next')}</Button>
      </div>
    </form>
  );
}

/** `share`: whether a group comes next, or null when this account cannot start one. */
function ModelStep({ models, model, share, error, onModel, onShare, onBack, onSend }: {
  models: string[]; model: string; share: boolean | null; error: string | null; onModel: (model: string) => void; onShare: (share: boolean) => void; onBack: () => void; onSend: () => Promise<void>;
}) {
  const t = useT();
  const id = useId();
  const [busy, setBusy] = useState(false);
  return (
    <form className="flex flex-col gap-5" onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      void onSend().finally(() => setBusy(false));
    }}>
      <StepHead step={2} title={t('web.held.model.title')}>{t('web.held.model.check')}</StepHead>
      <fieldset className="grid gap-1.5" disabled={busy}>
        <legend className="mb-1.5 text-sm font-medium">{t('web.held.model.label')}</legend>
        <Sheet data="held-models">
          {models.map((offered) => (
            <label key={offered} className="flex cursor-pointer items-start gap-3 border-t border-hair-soft px-3.5 py-3 first:border-t-0">
              <input type="radio" name={`${id}-model`} checked={offered === model} onChange={() => onModel(offered)} className="mt-px size-[18px] shrink-0 cursor-pointer accent-red-deep" data-meng-held-model={offered} />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="text-sm leading-5 font-medium">{modelText(t, offered)}</span>
                <span className="text-[13px] leading-[19px] text-ink-soft">{t('web.held.model.note', { cost: usdNumber(t, HELD_KEY.lookupMicroUsd, 4) })}</span>
              </span>
              <Badge variant="success">{t('web.held.model.tested')}</Badge>
            </label>
          ))}
        </Sheet>
        <p className="text-[13px] leading-[18px] text-ink-muted">{t('web.held.model.why')}</p>
      </fieldset>
      {share !== null && (
        <fieldset className="grid gap-1.5" disabled={busy}>
          <legend className="mb-1.5 text-sm font-medium">{t('web.held.who')}</legend>
          <Sheet data="held-who">
            {([[false, 'web.held.who.me', 'web.held.who.meNote'], [true, 'web.held.who.group', 'web.held.who.groupNote']] as const).map(([value, title, body]) => (
              <label key={title} className="flex cursor-pointer items-start gap-3 border-t border-hair-soft px-3.5 py-3 first:border-t-0">
                <input type="radio" name={`${id}-who`} checked={share === value} onChange={() => onShare(value)} className="mt-px size-[18px] shrink-0 cursor-pointer accent-red-deep" data-meng-held-share={value} />
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="text-sm leading-5 font-medium">{t(title)}</span>
                  <span className="text-[13px] leading-[19px] text-ink-soft">{t(body)}</span>
                </span>
              </label>
            ))}
          </Sheet>
        </fieldset>
      )}
      {error !== null && <ErrorNote code={error} />}
      <div className="flex justify-between gap-3">
        <Button type="button" variant="ghost" size="lg" disabled={busy} onClick={onBack} data-meng-held-back>{t('web.held.back')}</Button>
        <Button type="submit" size="lg" busy={busy} data-meng-held-send><Send data-icon="inline-start" />{t('web.held.send')}</Button>
      </div>
    </form>
  );
}

const STATES: Record<string, { label: MessageKey; variant: 'live' | 'default' | 'note' }> = {
  ready: { label: 'web.held.state.ready', variant: 'live' },
  paused: { label: 'web.held.state.paused', variant: 'default' },
  resting: { label: 'web.held.state.resting', variant: 'note' },
  capped: { label: 'web.held.state.capped', variant: 'note' },
  day_full: { label: 'web.held.state.day_full', variant: 'note' },
  stopped: { label: 'web.held.state.stopped', variant: 'note' },
};
const nextMonth = (now: number): Timestamp => { const date = new Date(now); return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) as Timestamp; };

/** Why the key is not in use, in plain words, for the states its owner did not choose. */
function stateNote(t: Translate, held: HeldKeyView): { title: string; body: string } | null {
  switch (held.state) {
    case 'resting': {
      const why = t.maybe(`web.held.rest.${held.trouble ?? 'other'}`) ?? t('web.held.rest.other');
      const next = held.restUntil === null ? t('web.held.rest.now') : t('web.held.rest.until', { time: timeText(t, held.restUntil) });
      return { title: t('web.held.rest.title'), body: `${why} ${next}` };
    }
    case 'capped': return { title: t('web.held.capped.title'), body: t('web.held.capped.body', { date: dayText(t, nextMonth(Date.now())) }) };
    case 'day_full': return { title: t('web.held.dayFull.title'), body: t('web.held.dayFull.body', { n: numberText(t, HELD_KEY.lookupsPerDay), time: timeText(t, nextDay(Date.now())) }) };
    case 'paused': return held.pausedBy === 'owner' ? null : { title: t('web.held.operator.title'), body: t('web.held.operator.body') };
    case 'stopped': return { title: t('web.held.stopped.title'), body: t('web.held.stopped.body') };
    default: return null;
  }
}

export function HeldKeyCard({ held, group, canSend, onChange, onDelete, onReplace }: {
  held: HeldKeyView; group: GroupStatus | null; canSend: boolean; onChange: (change: HeldKeyChange) => Promise<boolean>; onDelete: () => Promise<boolean>; onReplace: () => void;
}) {
  const t = useT();
  const id = useId();
  const [busy, setBusy] = useState<'turn' | 'cap' | 'delete' | null>(null);
  const state = Object.hasOwn(STATES, held.state) ? STATES[held.state]! : null;
  const why = stateNote(t, held);
  const led = group?.led ?? null;
  const paused = held.state === 'paused';
  const resting = held.state === 'resting';
  const run = async (what: Exclude<typeof busy, null>, work: () => Promise<boolean>) => {
    setBusy(what);
    await work();
    setBusy(null);
  };
  const share = Math.min(1, held.spentMicroUsd / held.capMicroUsd);
  const little = held.spentMicroUsd > 0 && held.spentMicroUsd < CENT;
  const facts: Array<{ label: MessageKey; value: string; data: string }> = [
    { label: 'web.held.provider', value: `${providerText(t, held.provider)} ····${held.hint}`, data: 'hint' },
    { label: 'web.held.model.label', value: modelText(t, held.model), data: 'model' },
    { label: 'web.held.month', value: t('web.held.lookups', { n: numberText(t, held.lookups) }), data: 'lookups' },
  ];
  return (
    <>
      {why !== null && (
        <Notice tone="note" icon={CircleAlert} data={held.state}>
          <div className="grid gap-0.5">
            <p className="font-medium">{why.title}</p>
            <p className="text-ink-soft text-pretty">{why.body}</p>
          </div>
          {resting && (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" nativeButton={false} render={<a href={CONSOLE_URL} target="_blank" rel="noopener noreferrer" />} data-meng-console>{t('web.held.rest.console')}</Button>
              <Button variant="secondary" size="sm" busy={busy === 'turn'} disabled={busy !== null && busy !== 'turn'} onClick={() => void run('turn', () => onChange({ paused: false }))} data-meng-held-retry>{t('web.held.rest.retry')}</Button>
              {canSend && <Button variant="ghost" size="sm" disabled={busy !== null} onClick={onReplace} data-meng-held-replace>{t('web.held.rest.other_key')}</Button>}
            </div>
          )}
        </Notice>
      )}
      <Sheet data="held-key">
        <div className="grid gap-4 p-3.5" data-meng-held-state={held.state}>
          <div className="flex items-center gap-2.5">
            <Server size={16} className="shrink-0 text-ink-soft" aria-hidden />
            <h2 className="min-w-0 flex-1 text-sm leading-5 font-medium">{t('web.held.card')}</h2>
            <Badge variant={state?.variant ?? 'default'}>{state === null ? held.state : t(state.label)}</Badge>
          </div>
          <dl className="grid gap-3 sm:grid-cols-3">
            {facts.map(({ label, value, data }) => (
              <div key={label} className="grid gap-0.5">
                <dt className="text-xs font-medium text-ink-muted">{t(label)}</dt>
                <dd className="text-sm leading-5 font-medium tabular-nums" data-meng-held-fact={data}>{value}</dd>
              </div>
            ))}
          </dl>
          <div className="grid gap-1.5">
            <div className="flex flex-wrap justify-between gap-x-4 text-[13px] leading-[18px] text-ink-soft">
              <span className="tabular-nums" data-meng-held-spent={held.spentMicroUsd}>{t(little ? 'web.held.spentLittle' : 'web.held.spent', { spent: usdText(t, little ? CENT : held.spentMicroUsd), cap: usdText(t, held.capMicroUsd) })}</span>
              <span className="text-ink-muted">{t('web.held.counted')}</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-sunk" role="meter" aria-label={t('web.held.month')} aria-valuemin={0} aria-valuemax={held.capMicroUsd} aria-valuenow={Math.min(held.spentMicroUsd, held.capMicroUsd)}>
              <div className={`h-full rounded-full ${share > 0.95 ? 'bg-red-deep' : 'bg-ink'}`} style={{ width: `${share * 100}%` }} />
            </div>
          </div>
          <p className="text-[13px] leading-[19px] text-ink-soft text-pretty">{t('web.held.exact')}</p>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-hair-soft pt-3.5">
            <span id={`${id}-cap`} className="text-sm font-medium">{t('web.held.capChange')}</span>
            <CapChoice value={held.capMicroUsd} labelledBy={`${id}-cap`} disabled={busy !== null} onPick={(capMicroUsd) => void run('cap', () => onChange({ capMicroUsd }))} />
          </div>
        </div>
        <CardFooter className="flex-wrap">
          <ConfirmPopover confirm={t('web.held.delete')} cancel={t('action.cancel')} side="top" align="start" onConfirm={() => run('delete', onDelete)} data-meng-held-delete-ask=""
            trigger={<Button variant="destructive" className="mr-auto" disabled={busy !== null} data-meng-held-delete><Trash2 data-icon="inline-start" />{t('web.held.delete')}</Button>}>
            <p>{t('web.held.deleteAsk')}</p>
            {led !== null && <p className="wrap-anywhere">{t('web.held.deleteAskGroup', { name: led.name })}</p>}
          </ConfirmPopover>
          {held.state !== 'stopped' && (
            <Button variant="secondary" busy={busy === 'turn'} disabled={busy !== null && busy !== 'turn'} onClick={() => void run('turn', () => onChange({ paused: !paused }))} data-meng-held-turn={paused ? 'on' : 'off'}>
              {paused ? <Play data-icon="inline-start" /> : <Pause data-icon="inline-start" />}{t(paused ? 'web.held.resume' : 'web.held.pause')}
            </Button>
          )}
        </CardFooter>
      </Sheet>
      {group !== null && group.joined === null && (
        <Sheet data="held-group">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 p-3.5">
            <Users size={16} className="shrink-0 text-ink-soft" aria-hidden />
            <div className="grid min-w-48 flex-1 gap-0.5">
              <h2 className="text-sm leading-5 font-medium">{t('web.held.group.title')}</h2>
              <p className="text-[13px] leading-[19px] text-ink-soft text-pretty wrap-anywhere">{led === null ? t('web.held.group.none') : t('web.held.group.shared', { name: led.name })}</p>
            </div>
            <Button variant={led === null ? 'default' : 'secondary'} nativeButton={false} render={<a href={hrefOf({ screen: 'group' })} />} data-meng-held-group>{t(led === null ? 'web.held.group.make' : 'web.held.group.open')}</Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
