import { useCallback, useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, CircleAlert, CircleCheck, Copy, Info, LogOut, Pause, Play, RefreshCw, SlidersHorizontal, Trash2, UserMinus, Users } from 'lucide-react';
import type { GroupChange, GroupDraft, GroupId, GroupMember, GroupStatus, HeldKeyStatus, HeldKeyView, JoinedGroup, LedGroup, MemberId } from '@meng/domain';
import { GROUP, HELD_KEY, cleanName } from '@meng/domain';
import { Badge } from '@meng/ui/components/badge';
import { Button } from '@meng/ui/components/button';
import { CardFooter } from '@meng/ui/components/card';
import { ConfirmPopover } from '@meng/ui/components/confirm-popover';
import { IconButton } from '@meng/ui/components/icon-button';
import { Input } from '@meng/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@meng/ui/components/popover';
import { Switch } from '@meng/ui/components/switch';
import { Textarea } from '@meng/ui/components/textarea';
import { ToggleGroup, ToggleGroupItem } from '@meng/ui/components/toggle-group';
import type { MessageKey, Translate } from '@meng/ui/i18n';
import { numberText, providerText } from '@meng/ui/i18n';
import { ErrorNote, Lead, Loading, Notice, Said, Sheet, Trouble, agoText, withParts } from '../show.tsx';
import { useT } from '../locale.tsx';
import { hrefOf } from '../route.ts';
import { SUPPORT_URL, useFail, useWeb } from '../use.ts';
import { usdText } from './held-key.tsx';

const DAYS = 30;
const MEMBERS_SHOWN = 8;
const DOLLAR = 1_000_000;
/** What a month of these lookups costs, in micro USD, counted with the price of a word lookup. */
const monthOf = (lookupsPerDay: number): number => lookupsPerDay * DAYS * HELD_KEY.lookupMicroUsd;
/** To the dollar once there is one, as an estimate reads. */
const costText = (t: Translate, micro: number): string => t('web.group.cost.usd', { usd: usdText(t, micro < DOLLAR ? micro : Math.round(micro / DOLLAR) * DOLLAR) });
export const inviteLink = (code: string, origin = window.location.origin): string => `${origin}/${hrefOf({ screen: 'invite', code })}`;

/** The group of this account: the one it leads, the one it is in, or the form that starts one. `welcome`: this person joined a moment ago. */
export function GroupScreen({ welcome }: { welcome: boolean }) {
  const { meng } = useWeb();
  const t = useT();
  const fail = useFail();
  const [now, setNow] = useState<{ group: GroupStatus; held: HeldKeyStatus } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<MessageKey | null>(null);

  const load = useCallback(() => {
    setFailed(null);
    Promise.all([meng.group.status(), meng.heldKey.status()]).then(([group, held]) => setNow({ group, held }), (thrown: unknown) => setFailed(fail(thrown)));
  }, [meng, fail]);
  useEffect(load, [load]);

  const act = async (run: () => Promise<GroupStatus>, said: MessageKey | null = null): Promise<boolean> => {
    setError(null);
    setDone(null);
    try {
      const group = await run();
      setNow((before) => (before === null ? null : { ...before, group }));
      setDone(said);
      return true;
    } catch (thrown) {
      setError(fail(thrown));
      return false;
    }
  };

  if (failed !== null) return <section data-meng-screen="group"><Trouble code={failed} onRetry={load} /></section>;
  if (now === null) return <section data-meng-screen="group"><Loading /></section>;
  const { group: { led, joined, removed }, held: { key } } = now;
  return (
    <section data-meng-screen="group" className="flex flex-col gap-6 wrap-anywhere">
      {removed !== null && <RemovedNote removed={removed} own={key?.state === 'ready'} onClose={() => act(() => meng.group.leave())} />}
      {welcome && joined !== null && <Notice tone="good" icon={CircleCheck} data="joined">{t('web.group.joined', { name: joined.name })}</Notice>}
      {done !== null && <Notice tone="good" icon={CircleCheck} data="done">{t(done)}</Notice>}
      {led !== null ? (
        <LedView led={led} held={key} error={error} onChange={(change) => act(() => meng.group.change(change))} onRenew={() => act(() => meng.group.renew())}
          onRemove={(member) => act(() => meng.group.remove(member))} onDelete={() => act(() => meng.group.delete(), 'web.group.deleted')} />
      ) : joined !== null ? (
        <JoinedView joined={joined} ownFirst={key?.state === 'ready'} error={error} onUse={(uses) => act(() => meng.group.use(uses))} onLeave={() => act(() => meng.group.leave(), 'web.group.left')} />
      ) : key !== null ? (
        <CreateGroup held={key} error={error} onCreate={(draft) => act(() => meng.group.create(draft))} />
      ) : (
        <Said pose="normal" title={t('web.group.none.title')} data="no-group">
          <p>{t('web.group.none.body')}</p>
          <Button variant="secondary" nativeButton={false} render={<a href={hrefOf({ screen: 'held' })} />} data-meng-group-key>{t('web.group.none.key')}</Button>
        </Said>
      )}
    </section>
  );
}

/** `own`: this person's own AI at Meng pays for their lookups, as it did before the group's. */
function RemovedNote({ removed, own, onClose }: { removed: { name: string }; own: boolean; onClose: () => Promise<boolean> }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <Notice tone="note" icon={CircleAlert} data="removed">
      <div className="grid gap-0.5">
        <p className="font-medium">{t('web.group.removed.title', { name: removed.name })}</p>
        <p className="text-ink-soft text-pretty">{t(own ? 'web.group.removed.bodyOwn' : 'web.group.removed.body')}</p>
      </div>
      <Button variant="secondary" size="sm" className="w-fit" busy={busy} onClick={() => { setBusy(true); void onClose().finally(() => setBusy(false)); }} data-meng-group-removed-ok>{t('web.group.removed.ok')}</Button>
    </Notice>
  );
}

type Limits = Pick<GroupDraft, 'size' | 'perDay'>;
function LimitFields({ limits, disabled, onPick }: { limits: Limits; disabled: boolean; onPick: (limits: Limits) => void }) {
  const t = useT();
  return (
    <div className="grid gap-3.5 sm:grid-cols-2">
      <Choice label={t('web.group.size')} name="size" value={limits.size} from={GROUP.sizes} text={(n) => t('web.group.size.n', { n: numberText(t, n) })} disabled={disabled} onPick={(size) => onPick({ ...limits, size })} />
      <Choice label={t('web.group.perDay')} name="per-day" value={limits.perDay} from={GROUP.perDay} text={(n) => t('web.group.perDay.n', { n: numberText(t, n) })} disabled={disabled} onPick={(perDay) => onPick({ ...limits, perDay })} />
    </div>
  );
}
function Choice({ label, name, value, from, text, disabled, onPick }: {
  label: string; name: string; value: number; from: readonly number[]; text: (n: number) => string; disabled: boolean; onPick: (n: number) => void;
}) {
  const id = useId();
  return (
    <div className="grid justify-items-start gap-1.5">
      <span id={id} className="text-sm font-medium">{label}</span>
      <ToggleGroup variant="segment" value={[String(value)]} disabled={disabled} aria-labelledby={id} data-meng-group-choice={name}
        onValueChange={(next) => { if (next[0] !== undefined && next[0] !== String(value)) onPick(Number(next[0])); }}>
        {from.map((n) => <ToggleGroupItem key={n} value={String(n)}>{text(n)}</ToggleGroupItem>)}
      </ToggleGroup>
    </div>
  );
}

function Costs({ limits: { size, perDay }, capMicroUsd }: { limits: Limits; capMicroUsd: number | null }) {
  const t = useT();
  const usual = monthOf(size * GROUP.usualPerDay);
  const most = monthOf(size * perDay);
  const costs: Array<{ label: string; value: string; data: string }> = [
    { label: t('web.group.cost.day'), value: t('web.group.cost.dayN', { n: numberText(t, size * perDay) }), data: 'day' },
    { label: t('web.group.cost.usual', { n: numberText(t, GROUP.usualPerDay) }), value: costText(t, usual), data: 'usual' },
    capMicroUsd !== null && most > capMicroUsd ? { label: t('web.group.cost.capped'), value: usdText(t, capMicroUsd), data: 'worst' }
      : { label: t('web.group.cost.worst'), value: costText(t, most), data: 'worst' },
  ];
  return (
    <>
      <dl className="grid border-y border-hair-soft">
        {costs.map(({ label, value, data }) => (
          <div key={data} className="flex items-baseline justify-between gap-3 border-t border-hair-soft py-2 first:border-t-0">
            <dt className="text-sm text-ink-soft">{label}</dt>
            <dd className="text-sm leading-5 font-medium tabular-nums" data-meng-group-cost={data}>{value}</dd>
          </div>
        ))}
      </dl>
      {capMicroUsd !== null && <p className="text-[13px] leading-[19px] text-ink-soft text-pretty">{t(usual > capMicroUsd ? 'web.group.cost.short' : 'web.group.cost.cap', { cap: usdText(t, capMicroUsd) })}</p>}
    </>
  );
}

export function NameField({ label, example, value, name, onType }: { label: string; example: string; value: string; name: string; onType: (text: string) => void }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <label className="text-sm font-medium" htmlFor={id}>{label}</label>
      <Input id={id} value={value} placeholder={example} maxLength={GROUP.nameLength} autoComplete="off" data-meng-group-field={name} onChange={(event) => onType(event.target.value)} />
    </div>
  );
}
const keyText = (t: Translate, held: HeldKeyView): string => `${providerText(t, held.provider)} ····${held.hint}`;

export function CreateGroup({ held, error, onCreate }: { held: HeldKeyView; error: string | null; onCreate: (draft: GroupDraft) => Promise<boolean> }) {
  const t = useT();
  const [draft, setDraft] = useState<GroupDraft>({ name: '', lead: '', size: GROUP.defaultSize, perDay: GROUP.defaultPerDay });
  const [busy, setBusy] = useState(false);
  const ready = cleanName(draft.name) !== null && cleanName(draft.lead) !== null;
  return (
    <form className="flex flex-col gap-6" onSubmit={(event) => {
      event.preventDefault();
      if (busy || !ready) return;
      setBusy(true);
      void onCreate(draft).finally(() => setBusy(false));
    }}>
      <Lead title={t('web.group.new.title')}>{t('web.group.new.lead', { key: keyText(t, held) })}</Lead>
      <Sheet data="group-new">
        <div className="grid gap-4 p-3.5">
          <div className="grid gap-3.5 sm:grid-cols-2">
            <NameField label={t('web.group.name')} example={t('web.group.name.example')} value={draft.name} name="name" onType={(name) => setDraft({ ...draft, name })} />
            <NameField label={t('web.group.leadName')} example={t('web.group.leadName.example')} value={draft.lead} name="lead" onType={(lead) => setDraft({ ...draft, lead })} />
          </div>
          <LimitFields limits={draft} disabled={busy} onPick={(limits) => setDraft({ ...draft, ...limits })} />
          <Costs limits={draft} capMicroUsd={held.capMicroUsd} />
          <Notice tone="note" icon={Info} data="minors"><p className="text-pretty">{t('web.group.minors')}</p></Notice>
          {error !== null && <ErrorNote code={error} />}
        </div>
        <CardFooter className="justify-end"><Button type="submit" size="lg" busy={busy} disabled={!ready} data-meng-group-create>{t('web.group.create')}</Button></CardFooter>
      </Sheet>
    </form>
  );
}

function Meter({ used, most, label }: { used: number; most: number; label: string }) {
  const share = Math.min(1, used / most);
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-sunk" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={most} aria-valuenow={Math.min(used, most)}>
      <div className={`h-full rounded-full ${share > 0.95 ? 'bg-red-deep' : 'bg-ink'}`} style={{ width: `${share * 100}%` }} />
    </div>
  );
}
function OperatorNote() {
  const t = useT();
  return (
    <Notice tone="note" icon={CircleAlert} data="operator">
      <div className="grid gap-0.5">
        <p className="font-medium">{t('web.group.operator.title')}</p>
        <p className="text-ink-soft text-pretty">
          {withParts(t('web.group.operator.body'), { support: <a className="font-medium text-ink underline underline-offset-4" href={SUPPORT_URL} target="_blank" rel="noopener noreferrer">{t('web.group.support')}</a> })}
        </p>
      </div>
    </Notice>
  );
}

const STATES: Record<string, { label: MessageKey; variant: 'live' | 'default' | 'note' }> = {
  ready: { label: 'web.group.state.ready', variant: 'live' },
  paused: { label: 'web.group.state.paused', variant: 'default' },
  resting: { label: 'web.group.state.resting', variant: 'note' },
};
function StateBadge({ state }: { state: string }) {
  const t = useT();
  const known = Object.hasOwn(STATES, state) ? STATES[state]! : null;
  return <Badge variant={known?.variant ?? 'default'} data-meng-group-state={state}>{known === null ? state : t(known.label)}</Badge>;
}

export function LedView({ led, held, error, onChange, onRenew, onRemove, onDelete }: {
  led: LedGroup; held: HeldKeyView | null; error: string | null;
  onChange: (change: GroupChange) => Promise<boolean>; onRenew: () => Promise<boolean>; onRemove: (member: MemberId) => Promise<boolean>; onDelete: () => Promise<boolean>;
}) {
  const t = useT();
  const [busy, setBusy] = useState<'turn' | 'limits' | 'renew' | 'delete' | null>(null);
  const [editing, setEditing] = useState<Limits | null>(null);
  const run = async (what: Exclude<typeof busy, null>, work: () => Promise<boolean>): Promise<boolean> => {
    setBusy(what);
    const went = await work();
    setBusy(null);
    return went;
  };
  const most = led.size * led.perDay;
  const paused = led.state === 'paused';
  const byOperator = led.pausedBy === 'operator';
  return (
    <>
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h1 className="min-w-0 text-[22px] leading-7 font-semibold tracking-[-0.01em]" data-meng-group-name>{led.name}</h1>
          <StateBadge state={led.state} />
        </div>
        {held !== null && <p className="text-[13px] leading-[18px] text-ink-soft" data-meng-group-hint>{keyText(t, held)}</p>}
      </div>
      {byOperator && <OperatorNote />}
      {led.state === 'resting' && (
        <Notice tone="note" icon={CircleAlert} data="resting">
          <div className="grid gap-0.5">
            <p className="font-medium">{t('web.group.led.resting.title')}</p>
            <p className="text-ink-soft text-pretty">{t(held === null ? 'web.group.led.noKey.body' : 'web.group.led.resting.body')}</p>
          </div>
          <Button variant="secondary" size="sm" className="w-fit" nativeButton={false} render={<a href={hrefOf({ screen: 'held' })} />} data-meng-group-key>{t(held === null ? 'web.group.none.key' : 'web.group.led.resting.why')}</Button>
        </Notice>
      )}
      {error !== null && <ErrorNote code={error} />}
      <Sheet data="group-today">
        <div className="grid gap-2 p-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
            <h2 className="text-sm leading-5 font-medium">{t('web.group.today')}</h2>
            <span className="text-[13px] leading-[18px] text-ink-soft tabular-nums" data-meng-group-used={led.usedToday}>{t('web.group.todayOf', { n: numberText(t, led.usedToday), most: numberText(t, most) })}</span>
          </div>
          <Meter used={led.usedToday} most={most} label={t('web.group.today')} />
        </div>
      </Sheet>
      {!byOperator && <InviteCard led={led} busy={busy === 'renew'} onRenew={() => void run('renew', onRenew)} />}
      <Members members={led.members} onRemove={onRemove} />
      {editing !== null && (
        <Sheet data="group-limits">
          <form onSubmit={(event) => {
            event.preventDefault();
            void run('limits', () => onChange(editing)).then((went) => { if (went) setEditing(null); });
          }}>
            <div className="grid gap-4 p-3.5">
              <LimitFields limits={editing} disabled={busy !== null} onPick={setEditing} />
              <Costs limits={editing} capMicroUsd={held?.capMicroUsd ?? null} />
              {editing.size < led.members.length && <p className="text-[13px] leading-[19px] text-ink-soft">{t('web.group.edit.kept')}</p>}
            </div>
            <CardFooter className="justify-end">
              <Button type="button" variant="ghost" disabled={busy !== null} onClick={() => setEditing(null)}>{t('action.cancel')}</Button>
              <Button type="submit" busy={busy === 'limits'} data-meng-group-save>{t('web.group.edit.save')}</Button>
            </CardFooter>
          </form>
        </Sheet>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <ConfirmPopover confirm={t('web.group.delete')} cancel={t('action.cancel')} side="top" align="start" onConfirm={() => run('delete', onDelete)} data-meng-group-delete-ask=""
          trigger={<Button variant="destructive-quiet" className="mr-auto" disabled={busy !== null} data-meng-group-delete><Trash2 data-icon="inline-start" />{t('web.group.delete')}</Button>}>
          <p>{t('web.group.deleteAsk')}</p>
        </ConfirmPopover>
        {!byOperator && (
          <Button variant="secondary" busy={busy === 'turn'} disabled={busy !== null && busy !== 'turn'} onClick={() => void run('turn', () => onChange({ paused: !paused }))} data-meng-group-turn={paused ? 'on' : 'off'}>
            {paused ? <Play data-icon="inline-start" /> : <Pause data-icon="inline-start" />}{t(paused ? 'web.group.resume' : 'web.group.pause')}
          </Button>
        )}
        {editing === null && (
          <Button variant="secondary" disabled={busy !== null} onClick={() => setEditing({ size: led.size, perDay: led.perDay })} data-meng-group-edit><SlidersHorizontal data-icon="inline-start" />{t('web.group.edit')}</Button>
        )}
      </div>
    </>
  );
}

function InviteCard({ led, busy, onRenew }: { led: LedGroup; busy: boolean; onRenew: () => void }) {
  const t = useT();
  const id = useId();
  const [copied, setCopied] = useState<string | null>(null);
  const link = inviteLink(led.invite.code);
  const left = Math.max(0, led.size - led.members.length);
  const expired = led.invite.until <= Date.now();
  const note = expired ? t('web.group.link.expired') : left === 0 ? t('web.group.link.full', { size: numberText(t, led.size) })
    : t('web.group.link.note', { when: agoText(t, led.invite.until), left: numberText(t, left), size: numberText(t, led.size) });
  return (
    <Sheet data="group-link">
      <div className="grid gap-2 p-3.5">
        <label htmlFor={id} className="text-sm leading-5 font-medium">{t('web.group.link')}</label>
        {!expired && (
          <div className="flex flex-wrap gap-2">
            <Input id={id} readOnly value={link} onFocus={(event) => event.currentTarget.select()} className="min-w-48 flex-1 font-mono" data-meng-group-link />
            <Button variant="secondary" size="lg" onClick={() => { navigator.clipboard.writeText(link).then(() => setCopied(link), () => setCopied(null)); }} data-meng-group-copy>
              {copied === link ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}{t(copied === link ? 'web.group.link.copied' : 'web.group.link.copy')}
            </Button>
          </div>
        )}
        <p className="text-[13px] leading-[19px] text-ink-soft text-pretty" data-meng-group-link-note>{note}</p>
      </div>
      <CardFooter>
        <Button variant={expired ? 'secondary' : 'ghost'} size="sm" busy={busy} onClick={onRenew} data-meng-group-renew><RefreshCw data-icon="inline-start" />{t(expired ? 'web.group.link.new' : 'web.group.link.renew')}</Button>
      </CardFooter>
    </Sheet>
  );
}

const initials = (name: string): string => name.split(' ').map((word) => [...word][0] ?? '').join('').slice(0, 2).toLocaleUpperCase();
function Members({ members, onRemove }: { members: GroupMember[]; onRemove: (member: MemberId) => Promise<boolean> }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const shown = all || members.length <= MEMBERS_SHOWN + 1 ? members : members.slice(0, MEMBERS_SHOWN);
  const hidden = members.length - shown.length;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-1">
        <h2 className="text-sm leading-5 font-medium">{t('web.group.members')}</h2>
        <p className="text-[13px] leading-[18px] text-ink-soft">{t('web.group.members.note')}</p>
      </div>
      <Sheet data="group-members">
        {members.length === 0 && <p className="px-3.5 py-3 text-[13px] leading-[19px] text-ink-soft" data-meng-group-alone>{t('web.group.members.none')}</p>}
        <ul>
          {shown.map((member) => (
            <li key={member.id} className="flex items-center gap-3 border-t border-hair-soft px-3.5 py-2.5 first:border-t-0" data-meng-group-member={member.id}>
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-sunk text-xs font-medium" aria-hidden>{initials(member.name)}</span>
              <div className="grid min-w-0 flex-1 gap-x-4 sm:grid-cols-[1fr_auto] sm:items-center">
                <div className="grid min-w-0">
                  <span className="truncate text-sm leading-5 font-medium">{member.name}</span>
                  {member.email !== null && <span className="truncate text-[13px] leading-[18px] text-ink-soft">{member.email}</span>}
                </div>
                <span className="text-[13px] leading-[18px] text-ink-soft tabular-nums">{t('web.group.member.today', { n: numberText(t, member.usedToday) })}</span>
              </div>
              <ConfirmPopover confirm={t('web.group.member.remove')} cancel={t('action.cancel')} onConfirm={() => onRemove(member.id)} data-meng-group-remove-ask=""
                trigger={<IconButton label={t('web.group.member.remove')} variant="destructive-quiet" data-meng-group-remove><UserMinus /></IconButton>}>
                <p className="wrap-anywhere">{t('web.group.member.removeAsk', { name: member.name })}</p>
              </ConfirmPopover>
            </li>
          ))}
        </ul>
        {hidden > 0 && <CardFooter><Button variant="ghost" size="sm" onClick={() => setAll(true)} data-meng-group-more><Users data-icon="inline-start" />{t('web.group.members.more', { n: numberText(t, hidden) })}</Button></CardFooter>}
      </Sheet>
    </div>
  );
}

/** Who pays for the next lookup of a member, by the same order as the server. */
export function payerLine(joined: JoinedGroup, ownFirst: boolean): MessageKey {
  if (ownFirst) return 'web.group.line.own';
  if (!joined.uses) return 'web.group.line.off';
  if (joined.state === 'paused') return 'web.group.line.paused';
  if (joined.state !== 'ready') return 'web.group.line.resting';
  return joined.spentToday || joined.usedToday >= joined.perDay ? 'web.group.line.spent' : 'web.group.line.on';
}

/** `ownFirst`: this person also keeps a key of their own at Meng, which pays before the group's. */
export function JoinedView({ joined, ownFirst, error, onUse, onLeave }: {
  joined: JoinedGroup; ownFirst: boolean; error: string | null; onUse: (uses: boolean) => Promise<boolean>; onLeave: () => Promise<boolean>;
}) {
  const t = useT();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const turn = async (uses: boolean) => {
    setBusy(true);
    await onUse(uses);
    setBusy(false);
  };
  return (
    <>
      <Lead title={t('web.nav.group')} />
      {error !== null && <ErrorNote code={error} />}
      <Sheet data="group-joined">
        <div className="grid gap-3.5 p-3.5" data-meng-group-state={joined.state}>
          <div className="flex items-center gap-3">
            <Users size={18} className="shrink-0 text-ink-soft" aria-hidden />
            <div className="grid min-w-0 flex-1">
              <h2 className="text-sm leading-5 font-medium">{joined.name}</h2>
              <p className="text-[13px] leading-[18px] text-ink-soft">{t('web.group.of', { lead: joined.lead, n: numberText(t, joined.members) })}</p>
            </div>
          </div>
          <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-hair-soft pt-3 text-sm leading-5 font-medium" htmlFor={id}>
            {t('web.group.use')}
            <Switch id={id} checked={joined.uses} disabled={busy} onCheckedChange={(uses) => void turn(uses)} data-meng-group-use={joined.uses} />
          </label>
          <div className="grid gap-1.5">
            <div className="flex flex-wrap justify-between gap-x-4 text-[13px] leading-[18px] text-ink-soft">
              <span data-meng-group-line>{t(payerLine(joined, ownFirst))}</span>
              <span className="tabular-nums" data-meng-group-used={joined.usedToday}>{t('web.group.mine', { n: numberText(t, joined.usedToday), most: numberText(t, joined.perDay) })}</span>
            </div>
            <Meter used={joined.usedToday} most={joined.perDay} label={t('web.group.today')} />
          </div>
        </div>
        <CardFooter className="justify-between">
          <ConfirmPopover confirm={t('web.group.leave')} cancel={t('action.cancel')} side="top" align="start" onConfirm={onLeave} data-meng-group-leave-ask=""
            trigger={<Button variant="destructive-quiet" data-meng-group-leave><LogOut data-icon="inline-start" />{t('web.group.leave')}</Button>}>
            <p>{t('web.group.leaveAsk')}</p>
          </ConfirmPopover>
          <ReportGroup id={joined.id} name={joined.name} />
        </CardFooter>
      </Sheet>
    </>
  );
}

/** The report goes to the operator with the group's id, which `meng groups pause` takes. */
export function ReportGroup({ id, name }: { id: GroupId; name: string }) {
  const { meng } = useWeb();
  const t = useT();
  const fail = useFail();
  const field = useId();
  const [text, setText] = useState('');
  const [state, setState] = useState<'writing' | 'busy' | 'sent'>('writing');
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setState('busy');
    setError(null);
    try {
      await meng.group.report({
        kind: 'bug', message: text.trim(), replyTo: null, details: [{ key: 'page', value: 'web' }, { key: 'group', value: id }, { key: 'group_name', value: name }], images: [],
      });
      setState('sent');
      setText('');
    } catch (thrown) {
      setError(fail(thrown));
      setState('writing');
    }
  };
  let body: ReactNode;
  if (state === 'sent') {
    body = <p role="status" className="text-sm" data-meng-group-reported>{t('web.group.report.sent')}</p>;
  } else {
    body = (
      <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <p className="text-[13px] leading-[19px] text-ink-soft">{t('web.group.report.ask')}</p>
        <label htmlFor={field} className="sr-only">{t('web.group.report.label')}</label>
        <Textarea id={field} value={text} maxLength={1000} className="max-h-48" placeholder={t('web.group.report.label')} onChange={(event) => setText(event.target.value)} data-meng-group-report-text />
        {error !== null && <ErrorNote code={error} />}
        <Button type="submit" variant="secondary" size="sm" className="justify-self-end" busy={state === 'busy'} disabled={text.trim() === ''} data-meng-group-report-send>{t('web.group.report.send')}</Button>
      </form>
    );
  }
  return (
    <Popover onOpenChange={(open) => { if (open && state === 'sent') setState('writing'); }}>
      <PopoverTrigger render={<Button variant="ghost" size="sm" data-meng-group-report />}>{t('web.group.report')}</PopoverTrigger>
      <PopoverContent align="end" aria-label={t('web.group.report')}>{body}</PopoverContent>
    </Popover>
  );
}
