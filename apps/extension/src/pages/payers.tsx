import type { ReactNode } from 'react';
import { ChevronRight, CircleAlert, SquareArrowOutUpRight, Users } from 'lucide-react';
import type { GroupStatus, HeldKeyView } from '@meng/domain';
import { HELD_KEY, heldLeft, nextDay } from '@meng/domain';
import { Badge } from '@meng/ui/components/badge';
import { Button } from '@meng/ui/components/button';
import type { MessageKey, Translate } from '@meng/ui/i18n';
import { providerText, timeText } from '@meng/ui/i18n';
import { cn } from '@meng/ui/lib/utils';
import { Count, Left, ROW_BUTTON, RowIcon, RowText, numberOf, usdOf } from './options-kit.tsx';
import type { Hero, KeyProvider, SavedKey } from './options-state.ts';
import { maskOf } from './options-state.ts';
import type { Lane, LaneState, Payers, PayersStory } from './payers-state.ts';

/** How the account's own AI at Meng and its group stand. Null when the server could not say, or keeps neither. */
export interface Kept { held: HeldKeyView | null; group: GroupStatus | null }
export const NOTHING_KEPT: Kept = { held: null, group: null };
interface PayersProps { t: Translate; payers: Payers; kept: Kept; hero: Hero; library: string }

const heldPage = (library: string): string => `${library}/#/nhom/ai`;
const groupPage = (library: string): string => `${library}/#/nhom`;
const resetOf = (t: Translate, hero: Hero): string => timeText(t, hero.fund?.resetsAt ?? nextDay(Date.now()));

/** What the status card says over the lanes: null leaves it what it says to everyone. `fix`: a link to the key on the web. `ownKey`: the button that opens the key form. */
export function storyOf({ t, payers, kept: { held, group }, hero, library }: PayersProps): { h: string; p: string; fix: { label: string; href: string } | null; ownKey: boolean } | null {
  const down = payers.held;
  const why = down === null || held === null ? '' : t(down.why, { cap: usdOf(t, held.capMicroUsd), n: numberOf(t, HELD_KEY.lookupsPerDay) });
  /** Where the card's title is about another payer, the reason starts with what it is about. */
  const about = down === null ? '' : `${t(down.title)} ${why}`;
  const fix = down === null || down.fix === null ? null : { label: t(down.fix), href: heldPage(library) };
  const time = resetOf(t, hero);
  const joined = group?.joined ?? null;
  const say = (h: MessageKey, p: string, more: { fix?: typeof fix; ownKey?: boolean } = {}) => ({ h: t(h), p, fix: more.fix ?? null, ownKey: more.ownKey ?? false });
  switch (payers.story) {
    case 'hero': return null;
    case 'device': return say('options.hero.device', t(held === null ? 'options.hero.deviceBody.group' : 'options.hero.deviceBody.held'));
    case 'held': return say('options.hero.held', t('options.hero.heldBody', { name: providerText(t, held?.provider ?? '') }));
    case 'held_first': return say('options.hero.held', t('options.hero.heldFirstBody'));
    case 'group': return say('options.hero.group', t('options.hero.groupBody', { lead: joined?.lead ?? '' }));
    case 'group_for_held': return say('options.hero.group', t('options.hero.groupForHeldBody', { why: about }), { fix });
    case 'held_down': return say(down?.title ?? 'options.held.resting', group?.led == null ? t('options.held.meFree', { why }) : t('options.held.allFree', { why, group: group.led.name }), { fix });
    case 'group_out': return say('options.hero.groupOut', t('options.hero.groupOutBody', { time }));
    case 'group_paused': return say('options.hero.groupPaused', t('options.hero.groupPausedBody'));
    case 'group_resting': return say('options.hero.groupResting', t('options.hero.groupRestingBody'));
    case 'all_out': return say('options.hero.out', t('options.hero.allOutBody', { time }), { ownKey: true });
    case 'held_all_out': return say('options.hero.out', t('options.hero.heldOutBody', { why: about, time }), { fix, ownKey: fix === null });
  }
}

/** The titles that already say which AI is in use. */
const TELLS_USE: ReadonlySet<PayersStory> = new Set(['device', 'held', 'held_first', 'group', 'group_for_held']);
/** The badge of a lane. An AI of one's own that rests, and a day with nothing left, are the two that stand out. */
function LaneBadge({ t, lane, blocked, told = false }: { t: Translate; lane: Lane; blocked: boolean; told?: boolean }) {
  if (told && lane.state === 'use') return null;
  const label: Record<LaneState, MessageKey> = {
    use: 'options.tile.inUse', keep: 'options.tile.standby', out: 'options.tile.usedUp', paused: 'options.tile.paused', resting: 'options.lane.resting',
    capped: 'options.lane.capped', off: 'options.lane.off', fix: 'options.tile.needFix',
  };
  const red = lane.state === 'fix' || (lane.id === 'held' && lane.state === 'resting') || (lane.id === 'meng' && lane.state === 'out' && blocked);
  return <Badge variant={lane.state === 'use' ? 'live' : red ? 'destructive' : 'default'}>{t(label[lane.state])}</Badge>;
}

/** What can pay, one under the other in the order Meng uses it, in the foot of the status card. */
export function PayerLanes({ t, payers, kept, hero, library, keys, faults, editing, onOpenKeys }: PayersProps & {
  keys: readonly SavedKey[]; faults: ReadonlySet<string>; editing: boolean; onOpenKeys(target: KeyProvider | null): () => void;
}) {
  const { held, group } = kept;
  const joined = group?.joined ?? null;
  const time = resetOf(t, hero);
  const names: Record<Lane['id'], string> = {
    device: t('options.lane.device'), held: t('options.lane.held'), group: t('options.lane.group', { name: joined?.name ?? '' }), meng: t('options.tile.free'),
  };
  const moneyLeft = held === null ? 0 : heldLeft(held);
  const groupLeft = joined === null ? 0 : Math.max(0, joined.perDay - joined.usedToday);
  const again = t('options.lane.again', { time });
  const aside = ({ id, state }: Lane): ReactNode => {
    if (state === 'out') return again;
    if (state === 'off') return <WebLink href={groupPage(library)} hook="group">{t('options.lane.turnOn')}</WebLink>;
    if (state === 'capped') return t('options.lane.nextMonth');
    if (id === 'held' && state === 'resting') return held?.restUntil == null ? t('options.lane.retryNext') : t('options.lane.retry', { time: timeText(t, held.restUntil) });
    if (state !== 'keep') return '';
    return id === 'held' ? t('options.lane.leftMoney', { usd: usdOf(t, moneyLeft, true) }) : t('options.lane.left', { n: numberOf(t, id === 'group' ? groupLeft : hero.left ?? 0) });
  };
  /** The card's title is the number of lookups left. */
  const counted = payers.story === 'hero' && hero.kind === 'user';
  const caption = 'text-[13px] leading-[18px] text-ink-soft';
  const body = (id: Lane['id']): ReactNode => {
    switch (id) {
      case 'device': return (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {keys.map((one, index) => (
              <span key={one.id} className="flex items-center gap-2 text-sm leading-5 font-medium">
                {keys.length > 1 && <Count n={index + 1} />}{providerText(t, one.provider)}<span className="font-mono text-[13px] text-ink-soft">{maskOf(one.key)}</span>
                {faults.has(one.id) && <CircleAlert className="size-4 text-red-press" aria-hidden />}
              </span>
            ))}
            <Button variant="secondary" size="sm" className="ml-auto" onClick={onOpenKeys(null)} data-meng-manage-keys>{t('options.keys.manage')}</Button>
          </div>
          {(held !== null || joined !== null) && <p className={caption}>{t(held === null ? 'options.lane.deviceAsksGroup' : 'options.lane.deviceAsksHeld')}</p>}
        </>
      );
      case 'held': return held === null ? null : (
        <>
          <Left n={moneyLeft} max={held.capMicroUsd} value={usdOf(t, moneyLeft, true)} of={t('options.lane.money', { cap: usdOf(t, held.capMicroUsd) })}
            label={t('options.lane.moneyMeter', { usd: usdOf(t, moneyLeft, true), cap: usdOf(t, held.capMicroUsd) })} />
          <p className={caption}>{group?.led == null ? t('options.lane.counted') : t('options.lane.countedShared', { group: group.led.name })}</p>
        </>
      );
      case 'group': return joined === null ? null : (
        <>
          <Left n={groupLeft} max={joined.perDay} value={numberOf(t, groupLeft)} of={t('options.tile.ofDay', { limit: numberOf(t, joined.perDay) })}
            label={t('options.tile.meter', { n: numberOf(t, groupLeft), limit: numberOf(t, joined.perDay) })} />
          <p className={caption}>{t(held === null ? 'options.lane.groupThenFree' : 'options.tile.capUser', { time })}</p>
        </>
      );
      case 'meng': return hero.fund === null ? null : (
        <>
          <Left n={hero.left ?? 0} quiet={counted} max={hero.fund.limit} value={numberOf(t, hero.left ?? 0)} of={t('options.tile.ofDay', { limit: numberOf(t, hero.fund.limit) })}
            label={t('options.tile.meter', { n: numberOf(t, hero.left ?? 0), limit: numberOf(t, hero.fund.limit) })} />
          <p className={caption}>{counted ? t('options.tile.capDay', { limit: numberOf(t, hero.fund.limit), time }) : t('options.tile.capUser', { time })}</p>
        </>
      );
    }
  };
  const paying = payers.lanes.find((lane) => lane.open)?.id ?? null;
  const side = 'px-5 max-sm:px-4';
  const strip = cn('flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-hair bg-well py-3 text-[13px] text-ink-soft', side);
  return (
    <div className="-mx-5 -mb-5 wrap-anywhere max-sm:-mx-4 max-sm:-mb-4" data-meng-lanes={paying ?? ''}>
      {payers.lanes.map((lane) => (lane.open ? (
        <div key={lane.id} className={cn('grid gap-2.5 border-t border-hair py-4', side)} data-meng-lane={lane.id} data-meng-lane-state={lane.state}>
          <div className="flex items-center justify-between gap-3"><b className="min-w-0 text-[13px] font-medium text-ink-muted">{names[lane.id]}</b><LaneBadge t={t} lane={lane} blocked={false} told={TELLS_USE.has(payers.story)} /></div>
          {body(lane.id)}
        </div>
      ) : (
        <div key={lane.id} className={cn('flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-hair py-2.5 text-[13px] leading-[18px]', side)} data-meng-lane={lane.id} data-meng-lane-state={lane.state}>
          <b className="min-w-0 flex-[1_1_170px] font-medium text-ink-muted">{names[lane.id]}</b>
          <span className="flex items-center gap-2.5 text-ink-soft">{aside(lane)}<LaneBadge t={t} lane={lane} blocked={paying === null} /></span>
        </div>
      )))}
      {!editing && paying === 'held' && held !== null && (
        <div className={strip}>
          <span>{t('options.held.strip', { name: providerText(t, held.provider), hint: held.hint })}</span>
          <WebLink href={heldPage(library)} hook="held">{t('options.held.manage')}</WebLink>
        </div>
      )}
      {!editing && held === null && (paying === 'group' || paying === 'meng') && (
        <div className={strip}>
          <span>{t('options.tile.more')}</span>
          <Button variant="link" size="sm" className="h-auto px-0" onClick={onOpenKeys('google')} data-meng-add-key>{t('options.tile.moreCta')}<ChevronRight /></Button>
        </div>
      )}
    </div>
  );
}

function WebLink({ href, hook, children }: { href: string; hook: string; children: ReactNode }) {
  return (
    <Button variant="link" size="sm" className="h-auto px-0" nativeButton={false} render={<a href={href} target="_blank" rel="noopener" />} data-meng-web={hook}>
      {children}<SquareArrowOutUpRight data-icon="inline-end" aria-hidden />
    </Button>
  );
}

/** What the row "Nhóm" says, or null for a person it has nothing to offer: no group, no AI at Meng to share, and no note to read. */
function groupRowOf(t: Translate, { held, group }: Kept): { title: string; sub: string; badge: MessageKey | null } | null {
  const led = group?.led ?? null;
  const joined = group?.joined ?? null;
  if (led !== null) {
    return {
      title: t('options.group.led'),
      sub: led.members.length === 0 ? t('options.group.ledAlone', { name: led.name }) : t('options.group.ledSub', { name: led.name, n: numberOf(t, led.members.length), used: numberOf(t, led.usedToday) }),
      // While the key rests, the status card above says why. A lead who deleted it reads it here.
      badge: led.state === 'paused' ? 'options.tile.paused' : led.state !== 'ready' && held === null ? 'options.lane.resting' : null,
    };
  }
  if (joined !== null) {
    return { title: t('options.group'), sub: t('options.group.joinedSub', { name: joined.name, lead: joined.lead, n: numberOf(t, joined.members) }), badge: joined.state === 'paused' ? 'options.tile.paused' : null };
  }
  return held === null || group === null ? null : { title: t('options.group'), sub: t('options.group.soloSub'), badge: null };
}

/** The group is managed on the web, so the row is a link there. To a person taken out of a group it only says so, and names nobody.
 *  `ownDevice`: a key on this device pays for their lookups. */
export function GroupRow({ t, kept, ownDevice, library, onRead }: { t: Translate; kept: Kept; ownDevice: boolean; library: string; onRead(): void }) {
  const { held, group } = kept;
  if (group !== null && group.removed !== null && group.led === null && group.joined === null) {
    const own = ownDevice || held?.state === 'ready';
    return (
      <div className="flex w-full flex-wrap items-center gap-3 px-3.5 py-2.5" data-meng-group-removed>
        <RowIcon><Users /></RowIcon>
        <RowText title={t('web.group.removed.title', { name: group.removed.name })} sub={t(own ? 'web.group.removed.bodyOwn' : 'web.group.removed.body')} />
        <Button variant="secondary" size="sm" onClick={onRead} data-meng-group-removed-ok>{t('web.group.removed.ok')}</Button>
      </div>
    );
  }
  const row = groupRowOf(t, kept);
  return row === null ? null : (
    <a className={ROW_BUTTON} href={groupPage(library)} target="_blank" rel="noopener" data-meng-group>
      <RowIcon><Users /></RowIcon>
      <RowText title={row.title} sub={row.sub} />
      {row.badge !== null && <Badge>{t(row.badge)}</Badge>}
      <SquareArrowOutUpRight className="size-4 shrink-0 text-ink-muted" aria-hidden />
    </a>
  );
}
