import { useEffect, useMemo, useState } from 'react';
import { IconButton } from '@meng/ui/components/icon-button';
import type { ReactNode } from 'react';
import { ArrowRight, ChartColumn, ExternalLink, Globe, Info, MessageSquareWarning, Puzzle, RefreshCw } from 'lucide-react';
import type { AdminBucket, AdminOverview, AdminRange, AdminSplit, AdminUser, Timestamp } from '@meng/domain';
import { EXTENSION_ACTIVE_DAYS } from '@meng/domain';
import type { MessageKey, Translate } from '@meng/ui/i18n';
import { Badge } from '@meng/ui/components/badge';
import { Button } from '@meng/ui/components/button';
import { Spinner } from '@meng/ui/components/spinner';
import { ErrorNote, PagedFooter, agoText } from '../show.tsx';
import { useT } from '../locale.tsx';
import { useFail, usePaged, useWeb } from '../use.ts';
import type { AdminView } from '../route.ts';
import { hrefOf } from '../route.ts';
import { AdminReports } from './admin-reports.tsx';
import { SEGMENT } from '@meng/ui/lib/segment';
import { EmailsShown, EmailsToggle, useEmail } from './admin-emails.tsx';

const RANGES: Array<{ range: AdminRange; label: MessageKey }> = [
  { range: 'day', label: 'admin.range.day' }, { range: 'week', label: 'admin.range.week' }, { range: 'month', label: 'admin.range.month' },
];
const DAY_MS = 86_400_000;
/** Accounts in Meng red, guests in a deep amber: both pass the categorical checks of the dataviz palette validator on white. */
const USERS = 'bg-red-deep';
const GUESTS = 'bg-[#d9a21b]';

/** Two tabs: the numbers of the instance, and the reports people sent from the extension. */
export function AdminScreen({ view }: { view: AdminView }) {
  const t = useT();
  const [emails, setEmails] = useState(false);
  return (
    <section data-meng-screen="admin" data-meng-admin-tab={view.tab} className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-semibold">{t('admin.title')}</h1>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <nav className="flex gap-1" aria-label={t('admin.tabsLabel')}>
            {TABS.map(({ tab, label, icon: Icon }) => (
              <a
                key={tab} href={hrefOf(tab === 'numbers' ? { screen: 'admin', tab } : { screen: 'admin', tab, report: null })}
                aria-current={view.tab === tab ? 'page' : undefined} data-meng-admin-nav={tab}
                className="inline-flex h-8 items-center gap-2 rounded-lg px-3 text-sm font-medium whitespace-nowrap text-ink-soft transition-colors pointer-coarse:h-11 hover:bg-sunk hover:text-ink aria-[current=page]:bg-sunk aria-[current=page]:text-ink"
              >
                <Icon className="size-4" aria-hidden />{t(label)}
              </a>
            ))}
          </nav>
          <EmailsToggle shown={emails} onChange={setEmails} />
        </div>
      </div>
      <EmailsShown value={emails}>
        {view.tab === 'numbers' ? <Numbers /> : <AdminReports open={view.report} />}
      </EmailsShown>
    </section>
  );
}
const TABS: Array<{ tab: AdminView['tab']; label: MessageKey; icon: typeof ChartColumn }> = [
  { tab: 'numbers', label: 'admin.tab.numbers', icon: ChartColumn },
  { tab: 'reports', label: 'admin.tab.reports', icon: MessageSquareWarning },
];

function Numbers() {
  const { meng } = useWeb();
  const t = useT();
  const fail = useFail();
  const [range, setRange] = useState<AdminRange>('day');
  const [turn, setTurn] = useState(0);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setError(null);
    meng.admin.overview(range).then(
      (value) => { if (current) setOverview(value); },
      (thrown: unknown) => { if (current) setError(fail(thrown)); },
    );
    return () => { current = false; };
  }, [meng, fail, range, turn]);
  const people = usePaged(`${range}:${turn}`, 100, (cursor, limit) => meng.admin.users({ range, cursor, limit }));
  const shown = overview?.range === range ? overview : null;
  const now = shown?.now ?? (Date.now() as Timestamp);

  return (
    <>
      {error !== null && <ErrorNote code={error} />}
      {/* While the numbers load, every card stands empty at its size, so nothing below jumps down when they land. */}
      {(overview !== null || error === null) && <AllTime overview={overview} />}
      <div className="flex flex-wrap items-end justify-between gap-3 border-t border-hair pt-6">
        <div className="flex flex-col gap-1">
          <p className="text-sm text-ink-soft">{t('admin.subtitle')}</p>
          <p className="text-xs text-ink-muted" data-meng-period={range}>
            {periodText(t, range, now)}
            {/* Held in place, empty, while the numbers load, so the line does not wrap later and push the page down. */}
            <span className={shown === null ? 'invisible' : undefined}> · {t('admin.updated', { time: clock(t, now) })}</span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Segmented value={range} onChange={setRange} />
          <IconButton label={t('admin.refresh')} onClick={() => setTurn((value) => value + 1)} data-meng-refresh>
            <RefreshCw />
          </IconButton>
        </div>
      </div>
      {(shown !== null || error === null) && (
        <>
          <Funnel overview={shown} />
          <Money overview={shown} />
          <Chart overview={shown} range={range} />
        </>
      )}
      <People list={people} overview={shown} />
      <p className="text-xs text-ink-muted" data-meng-admin-note>{t('admin.note')}</p>
    </>
  );
}

function Segmented({ value, onChange }: { value: AdminRange; onChange: (range: AdminRange) => void }) {
  const t = useT();
  return (
    <div role="radiogroup" aria-label={t('admin.rangeLabel')} className={`${SEGMENT.group} w-fit`} data-meng-range={value}>
      {RANGES.map(({ range, label }) => (
        <button
          key={range} type="button" role="radio" aria-checked={value === range} onClick={() => onChange(range)} data-meng-range-option={range}
          className={SEGMENT.item}
        >
          {t(label)}
        </button>
      ))}
    </div>
  );
}

/** Where the store links an extension's numbers: users and installs by day, which only the owner of the listing sees. */
const STORE_STATS = 'https://chrome.google.com/webstore/devconsole';
const BLANK = '\u00a0';

/** The row that does not follow the range: what the server has counted since it started. */
function AllTime({ overview }: { overview: AdminOverview | null }) {
  const t = useT();
  const n = useNumber();
  const all = overview?.allTime ?? null;
  return (
    <section className="flex flex-col gap-3" data-meng-all-time={all === null ? 'loading' : ''} aria-busy={all === null || undefined}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">{t('admin.allTime.title')}</h2>
        <span className="text-xs text-ink-muted">{t('admin.allTime.note')}</span>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        <TotalCard
          name="accounts" label={t('admin.allTime.accounts')} exact value={all === null ? BLANK : n(all.accounts)}
          unit={all === null ? BLANK : t('admin.unit.accounts', { count: n(all.accounts) })}
          detail={all === null ? BLANK : t('admin.allTime.accountsNew', { count: n(all.joinedThisMonth) })} note={t('admin.allTime.accountsNote')}
        />
        <TotalCard
          name="installs" label={t('admin.allTime.installs')} exact={false}
          value={all === null ? BLANK : `≈ ${n(all.extensions + all.guestsThisMonth)}`}
          unit={all === null ? BLANK : t('admin.unit.installs', { count: n(all.extensions + all.guestsThisMonth) })}
          detail={all === null ? BLANK : t('admin.allTime.installsSplit', { signedIn: n(all.extensions), guests: n(all.guestsThisMonth) })}
          note={t('admin.allTime.installsNote', { days: EXTENSION_ACTIVE_DAYS })}
        >
          <a href={STORE_STATS} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-7 w-fit items-center gap-1 text-[13px] font-medium text-red-ink underline-offset-4 hover:underline" data-meng-store-stats>
            {t('admin.allTime.storeStats')}<ExternalLink className="size-3" aria-hidden />
          </a>
        </TotalCard>
        <TotalCard
          name="guests" label={t('admin.allTime.guests')} exact value={all === null ? BLANK : n(all.guestsLookedUp)}
          unit={all === null ? BLANK : t('admin.unit.installs', { count: n(all.guestsLookedUp) })}
          detail={all === null ? BLANK : t('admin.allTime.guestsLookups', { count: n(all.guestLookups) })} note={t('admin.allTime.guestsNote')}
        />
      </div>
    </section>
  );
}

function TotalCard({ name, label, exact, value, unit, detail, note, children }: {
  name: string; label: string; exact: boolean; value: string; unit: string; detail: string; note: string; children?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-hair bg-surface px-4 py-3.5 shadow-xs" data-meng-total={name}>
      <span className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-ink-soft">{label}</span>
        <Badge variant={exact ? 'success' : 'note'}>{t(exact ? 'admin.allTime.exact' : 'admin.allTime.estimate')}</Badge>
      </span>
      <Figure value={value} unit={unit} />
      <span className="text-[13px] text-ink-soft">{detail}</span>
      <span className="text-xs leading-normal text-ink-muted">{note}</span>
      {children}
    </div>
  );
}

function Figure({ value, unit }: { value: string; unit: string }) {
  return (
    <span className="flex flex-wrap items-baseline gap-x-1.5">
      <span className="text-[28px] font-semibold leading-tight whitespace-nowrap tabular-nums lg:text-[32px]" data-meng-figure>{value}</span>
      <span className="text-[15px] text-ink-soft">{unit}</span>
    </span>
  );
}

/** Opened Meng, then looked up, then how many lookups, for the period picked: each a subset of the one before, with the share in between. */
function Funnel({ overview }: { overview: AdminOverview | null }) {
  const t = useT();
  const n = useNumber();
  const [how, setHow] = useState(false);
  const steps = overview === null ? null : funnelOf(overview);
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-hair bg-surface p-5 shadow-xs" data-meng-funnel={steps === null ? 'loading' : ''} aria-busy={steps === null || undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{t('admin.funnel.title')}</h2>
        <div className="flex items-center gap-4 text-xs text-ink-soft">
          <span className="flex items-center gap-1.5"><span className={`size-2.5 rounded-sm ${USERS}`} />{t('admin.legend.users')}</span>
          <span className="flex items-center gap-1.5"><span className={`size-2.5 rounded-sm ${GUESTS}`} />{t('admin.legend.guests')}</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-y-4">
        <Step name="seen" label={t('admin.funnel.seen')} link={null}
          value={steps === null ? BLANK : n(steps.seen.total)} unit={steps === null ? BLANK : t('admin.unit.people', { count: n(steps.seen.total) })}
          split={steps?.seen ?? null} splitText={steps === null ? BLANK : t('admin.funnel.peopleSplit', { users: n(steps.seen.users), guests: n(steps.seen.guests) })}
          extra={steps !== null && steps.seenRuns > 1 ? t('admin.funnel.upper') : null}
        />
        <Step name="people" label={t('admin.funnel.people')}
          link={steps === null || steps.seen.total === 0 ? '' : t('admin.funnel.ratio', { percent: n(Math.min(100, Math.round((100 * steps.people.total) / steps.seen.total))) })}
          value={steps === null ? BLANK : n(steps.people.total)} unit={steps === null ? BLANK : t('admin.unit.people', { count: n(steps.people.total) })}
          split={steps?.people ?? null} splitText={steps === null ? BLANK : t('admin.funnel.peopleSplit', { users: n(steps.people.users), guests: n(steps.people.guests) })}
          extra={null}
        />
        <Step name="lookups" label={t('admin.funnel.lookups')}
          link={steps === null || steps.people.total === 0 ? '' : t('admin.funnel.perPerson', { count: n(steps.ledgerLookups / steps.people.total) })}
          value={steps === null ? BLANK : n(steps.lookups.total)} unit={steps === null ? BLANK : t('admin.unit.lookups', { count: n(steps.lookups.total) })}
          split={steps?.lookups ?? null} splitText={steps === null ? BLANK : t('admin.funnel.lookupsSplit', { users: n(steps.lookups.users), guests: n(steps.lookups.guests) })}
          extra={steps !== null && steps.ownKey > 0 ? t('admin.funnel.ownKey', { count: n(steps.ownKey) }) : null}
        />
      </div>
      <div className="flex flex-col gap-2 border-t border-hair-soft pt-3">
        <button
          type="button" onClick={() => setHow((open) => !open)} aria-expanded={how} aria-controls="meng-admin-how" data-meng-how
          className="flex min-h-8 w-fit cursor-pointer items-center gap-1.5 rounded-md text-[13px] font-medium text-ink-soft transition-[color,scale] outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] pointer-coarse:min-h-11"
        >
          <Info className="size-3.5" aria-hidden />{t('admin.how.title')}
        </button>
        <div id="meng-admin-how" className="meng-reveal" data-open={how} inert={!how}>
          <ul className="meng-reveal-inner flex max-w-3xl list-disc flex-col gap-1.5 pl-5 text-[13px] leading-normal text-ink-soft">
            <li>{t('admin.how.seen')}</li>
            <li>{t('admin.how.guest')}</li>
            <li>{t('admin.how.ownKey')}</li>
            <li>{t('admin.how.day', { start: clock(t, (Math.floor(Date.now() / DAY_MS) * DAY_MS) as Timestamp), zone: zoneText(t) })}</li>
          </ul>
        </div>
      </div>
    </section>
  );
}

type Split = AdminSplit & { total: number };
const splitOf = (users: number, guests: number): Split => ({ users, guests, total: users + guests });
/** The three steps of the funnel. Lookups include those that guests on their own key reported, who are not among the people. */
function funnelOf(overview: AdminOverview) {
  const { seen, totals } = overview;
  return {
    seen: splitOf(seen.users, seen.guests), seenRuns: seen.runs,
    people: splitOf(totals.people.users, totals.people.guests),
    lookups: splitOf(totals.lookups.users, totals.lookups.guests + totals.guestsOwnKey),
    ledgerLookups: totals.lookups.users + totals.lookups.guests, ownKey: totals.guestsOwnKey,
  };
}

/** One step; `link` is the share from the step before, drawn on the arrow between them, or null for the first step. */
function Step({ name, label, link, value, unit, split, splitText, extra }: {
  name: string; label: string; link: string | null; value: string; unit: string; split: Split | null; splitText: string; extra: string | null;
}) {
  return (
    <div className="flex min-w-0 flex-[1_1_260px] items-stretch" data-meng-step={name}>
      {link !== null && (
        <div className="flex w-20 flex-none flex-col items-center justify-center gap-1 text-center" data-meng-step-link>
          <ArrowRight className="size-5 text-ink-muted" aria-hidden />
          <span className="text-xs font-medium leading-snug text-ink-soft">{link}</span>
        </div>
      )}
      <div className="flex min-w-0 flex-auto flex-col gap-1.5 px-2 py-1">
        <span className="text-sm font-medium text-ink-soft">{label}</span>
        <Figure value={value} unit={unit} />
        <SplitBar split={split} />
        <span className="text-[13px] text-ink-soft">{splitText}</span>
        {extra !== null && <span className="text-xs leading-normal text-ink-muted">{extra}</span>}
      </div>
    </div>
  );
}

/** Accounts in red, guests in amber, as in the chart below, so the legend is written once. */
function SplitBar({ split }: { split: Split | null }) {
  const shares = split === null || split.total === 0 ? null : [split.users / split.total, split.guests / split.total];
  return (
    <div className="flex h-1.5 w-full max-w-56 overflow-hidden rounded-full bg-sunk" aria-hidden>
      {shares !== null && shares[0] > 0 && <div className={`h-full ${USERS}`} style={{ width: `${shares[0] * 100}%` }} />}
      {shares !== null && shares[0] > 0 && shares[1] > 0 && <div className="h-full w-[2px] flex-none bg-surface" />}
      {shares !== null && shares[1] > 0 && <div className={`h-full flex-1 ${GUESTS}`} />}
    </div>
  );
}

/** What Meng's key cost in the period, the month's budget, which always covers the whole month, and how many keys people keep here. */
function Money({ overview }: { overview: AdminOverview | null }) {
  const t = useT();
  const n = useNumber();
  const budget = overview?.budget ?? null;
  const held = overview?.heldKeys ?? null;
  return (
    <div className={`grid grid-cols-1 gap-3 ${held === null ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`} data-meng-tiles={overview === null ? 'loading' : ''} aria-busy={overview === null || undefined}>
      <Tile
        label={t('admin.kpi.cost')} name="cost" value={overview === null ? BLANK : money(t, overview.totals.costMicroUsd)}
        detail={overview === null ? BLANK : t('admin.kpi.costSplit', { units: n(overview.totals.units) })}
      />
      <Tile
        label={overview !== null && budget === null ? t('admin.kpi.budgetNone') : t('admin.kpi.budget', { month: monthName(t, overview?.now ?? (Date.now() as Timestamp)) })} name="budget"
        value={overview === null ? BLANK : budget === null ? '–' : `${Math.round((100 * budget.used) / Math.max(1, budget.limit))}%`}
        detail={overview === null ? BLANK : budget === null ? '' : t('admin.kpi.budgetSplit', { used: n(budget.used), limit: n(budget.limit) })}
      >
        {(overview === null || budget !== null) && <Meter used={budget?.used ?? 0} limit={budget?.limit ?? 1} />}
      </Tile>
      {held !== null && <Tile label={t('admin.kpi.heldKeys')} name="held-keys" value={n(held.total)} detail={`${t('admin.kpi.heldKeysSplit', { paused: n(held.paused), resting: n(held.resting) })} · ${t('admin.kpi.heldKeysGroups', { groups: n(held.groups) })}`} />}
    </div>
  );
}

function Tile({ label, value, detail, name, children }: { label: string; value: string; detail: string; name: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-hair bg-surface shadow-xs px-4 py-3.5" data-meng-tile={name}>
      <span className="text-[13px] font-medium text-ink-soft">{label}</span>
      <span className="text-2xl font-semibold tabular-nums leading-tight">{value}</span>
      {children}
      <span className="text-xs text-ink-muted">{detail}</span>
    </div>
  );
}

/** Ink while there is room, red once less than 5% is left, as the meters of the extension do. */
function Meter({ used, limit }: { used: number; limit: number }) {
  const share = limit <= 0 ? 1 : Math.min(1, used / limit);
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-sunk" role="meter" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used}>
      <div className={`h-full rounded-full ${share > 0.95 ? 'bg-red-deep' : 'bg-ink'}`} style={{ width: `${share * 100}%` }} />
    </div>
  );
}

function Chart({ overview, range }: { overview: AdminOverview | null; range: AdminRange }) {
  const t = useT();
  const n = useNumber();
  const [hovered, setHovered] = useState<number | null>(null);
  const buckets = overview?.buckets ?? [];
  const totalOf = (bucket: AdminBucket) => bucket.lookups.users + bucket.lookups.guests + bucket.guestsOwnKey;
  const top = niceTop(Math.max(0, ...buckets.map(totalOf)));
  const empty = overview !== null && buckets.every((bucket) => totalOf(bucket) === 0);
  const every = range === 'day' ? 3 : range === 'week' ? 1 : 5;
  const label = (bucket: AdminBucket) => (range === 'day' ? hourText(t, bucket.start) : dayShort(t, bucket.start));
  const tipAt = hovered === null ? null : buckets[hovered];
  if (overview === null) {
    return (
      <ChartFrame range={range}>
        <div className="flex h-44 items-center justify-center" data-meng-chart-wait><Spinner /></div>
        <div className="h-4" aria-hidden />
      </ChartFrame>
    );
  }
  return (
    <ChartFrame range={range}>
      <div className="relative flex gap-2">
        <div className="flex h-44 w-8 flex-col justify-between text-right text-[11px] tabular-nums text-ink-muted" aria-hidden>
          <span>{n(top)}</span><span>{n(top / 2)}</span><span>0</span>
        </div>
        <div className="relative h-44 flex-1">
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden>
            <div className="border-t border-hair-soft" /><div className="border-t border-hair-soft" /><div className="border-t border-hair" />
          </div>
          {empty && <p className="absolute inset-0 flex items-center justify-center text-sm text-ink-muted">{t('admin.chart.empty')}</p>}
          <div className="absolute inset-0 flex items-end" onMouseLeave={() => setHovered(null)}>
            {buckets.map((bucket, index) => {
              const users = bucket.lookups.users;
              const guests = bucket.lookups.guests + bucket.guestsOwnKey;
              // A day or an hour still to come keeps its place, so a week always shows Monday to Sunday, but there is nothing to read in it.
              if (bucket.start > overview.now) return <div key={bucket.start} className="h-full flex-1" data-meng-bucket={index} data-meng-future />;
              return (
                <div
                  key={bucket.start} className={`flex h-full flex-1 flex-col justify-end px-[1px] ${hovered === index ? 'bg-sunk/60' : ''}`}
                  onMouseEnter={() => setHovered(index)} onFocus={() => setHovered(index)} onBlur={() => setHovered(null)} tabIndex={0}
                  aria-label={tipText(t, n, overview, bucket)} data-meng-bucket={index}
                >
                  {guests > 0 && <div className={`${GUESTS} mx-auto w-full max-w-6 rounded-t-[4px] ${users > 0 ? 'mb-[2px]' : ''}`} style={{ height: `${(guests / top) * 100}%` }} />}
                  {users > 0 && <div className={`${USERS} mx-auto w-full max-w-6 ${guests > 0 ? '' : 'rounded-t-[4px]'}`} style={{ height: `${(users / top) * 100}%` }} />}
                </div>
              );
            })}
          </div>
          {tipAt !== null && hovered !== null && (
            <div
              className="pointer-events-none absolute top-0 z-10 w-56 rounded-lg bg-surface p-3 text-xs shadow-float"
              style={hovered < buckets.length / 2 ? { left: `calc(${((hovered + 1) / buckets.length) * 100}% + 8px)` } : { right: `calc(${((buckets.length - hovered) / buckets.length) * 100}% + 8px)` }}
              data-meng-tip
            >
              <Tip overview={overview} bucket={tipAt} />
            </div>
          )}
        </div>
      </div>
      <div className="relative ml-10 h-4 text-[11px] text-ink-muted" aria-hidden>
        {buckets.map((bucket, index) => {
          const fromEnd = buckets.length - 1 - index;
          if (fromEnd % every !== 0) return null;
          return (
            <span
              key={bucket.start} className={`absolute top-0 -translate-x-1/2 whitespace-nowrap ${fromEnd % (every * 2) === 0 ? '' : 'max-sm:hidden'}`}
              style={{ left: `${((index + 0.5) / buckets.length) * 100}%` }}
            >
              {label(bucket)}
            </span>
          );
        })}
      </div>
    </ChartFrame>
  );
}

/** The white card of the chart with its title and legend, the same while the numbers load. */
function ChartFrame({ range, children }: { range: AdminRange; children: ReactNode }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-hair bg-surface shadow-xs p-4" data-meng-chart={range}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">{t(range === 'day' ? 'admin.chart.hours' : 'admin.chart.days')}</h2>
        <div className="flex items-center gap-4 text-xs text-ink-soft">
          <span className="flex items-center gap-1.5"><span className={`size-2.5 rounded-sm ${USERS}`} />{t('admin.legend.users')}</span>
          <span className="flex items-center gap-1.5"><span className={`size-2.5 rounded-sm ${GUESTS}`} />{t('admin.legend.guests')}</span>
        </div>
      </div>
      {children}
    </div>
  );
}

function Tip({ overview, bucket }: { overview: AdminOverview; bucket: AdminBucket }) {
  const t = useT();
  const n = useNumber();
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-medium text-ink">{whenText(t, overview.range, bucket.start)}</span>
      <span className="flex items-center gap-1.5"><span className={`size-2 rounded-sm ${USERS}`} />{t('admin.tip.users', { lookups: n(bucket.lookups.users), people: n(bucket.people.users) })}</span>
      <span className="flex items-center gap-1.5"><span className={`size-2 rounded-sm ${GUESTS}`} />{t('admin.tip.guests', { lookups: n(bucket.lookups.guests), people: n(bucket.people.guests) })}</span>
      {bucket.guestsOwnKey > 0 && <span className="pl-3.5 text-ink-soft">{t('admin.tip.ownKey', { lookups: n(bucket.guestsOwnKey) })}</span>}
      {bucket.seen !== null && <span className="text-ink-soft">{t('admin.tip.seen', { users: n(bucket.seen.users), guests: n(bucket.seen.guests) })}</span>}
      <span className="text-ink-soft">{t('admin.tip.cost', { cost: money(t, bucket.costMicroUsd), units: n(bucket.units) })}</span>
    </div>
  );
}

function People({ list, overview }: { list: ReturnType<typeof usePaged<AdminUser>>; overview: AdminOverview | null }) {
  const t = useT();
  const n = useNumber();
  const top = Math.max(1, ...list.items.flatMap((item) => item.series));
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-hair bg-surface shadow-xs p-4" data-meng-people>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-medium">{t('admin.users.title')}</h2>
        {overview !== null && <span className="text-xs text-ink-muted">{t('admin.users.count', { count: n(overview.accounts.total) })}</span>}
      </div>
      {list.items.length > 0 && (
        <div className="relative -mx-4 overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-hair text-left text-xs text-ink-soft">
                <th className="sticky left-0 z-[1] bg-surface px-4 py-2 font-medium">{t('admin.col.person')}</th>
                <th className="px-2 py-2 font-medium">{t('admin.col.active')}</th>
                <th className="px-2 py-2 text-right font-medium">{t('admin.col.lookups')}</th>
                <th className="px-2 py-2 font-medium"><span className="sr-only">{t('admin.col.series')}</span></th>
                <th className="px-2 py-2 font-medium">{t('admin.col.quota')}</th>
                <th className="px-2 py-2 text-right font-medium">{t('admin.col.saved')}</th>
                <th className="px-4 py-2 text-right font-medium">{t('admin.col.cost')}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((person) => <PersonRow key={person.user} person={person} overview={overview} top={top} />)}
            </tbody>
          </table>
        </div>
      )}
      <PagedFooter list={list} empty={t('admin.users.empty')} />
    </div>
  );
}

function PersonRow({ person, overview, top }: { person: AdminUser; overview: AdminOverview | null; top: number }) {
  const t = useT();
  const n = useNumber();
  const email = useEmail();
  const limit = overview?.personalPerDay ?? null;
  return (
    <tr className="border-b border-hair-soft align-middle last:border-0 hover:bg-paper/60" data-meng-person={person.user}>
      <td className="sticky left-0 z-[1] max-w-36 bg-surface px-4 py-2.5 sm:max-w-64">
        <div className="truncate font-medium" title={person.email === null ? undefined : email(person.email)}>{person.email === null ? t('admin.user.noEmail') : email(person.email)}</div>
        <div className="text-xs text-ink-muted">{t('admin.user.joined', { when: ago(t, person.joinedAt, overview?.now) })}</div>
      </td>
      <td className="px-2 py-2.5 whitespace-nowrap">
        <div>{person.lastActiveAt === null ? t('admin.user.never') : ago(t, person.lastActiveAt, overview?.now)}</div>
        <div className="flex items-center gap-2 text-xs text-ink-muted" title={t('admin.user.devices', { extension: person.devices.extension, web: person.devices.web })}>
          <span className="flex items-center gap-0.5"><Puzzle size={12} />{person.devices.extension}</span>
          <span className="flex items-center gap-0.5"><Globe size={12} />{person.devices.web}</span>
        </div>
      </td>
      <td className="px-2 py-2.5 text-right tabular-nums">
        <div className="font-medium">{n(person.lookups)}</div>
        {person.ownKey > 0 && <div className="text-xs text-ink-muted">{t('admin.user.ownKey', { count: n(person.ownKey) })}</div>}
      </td>
      <td className="px-2 py-2.5">
        {/* The people may come before the numbers: the empty spark keeps its width so the columns do not move when it is drawn. */}
        {overview !== null ? <Spark series={person.series} overview={overview} top={top} />
          : <div className="h-7" style={{ width: Math.max(0, person.series.length * (barWidth(person.series.length) + 2) - 2) }} aria-hidden />}
      </td>
      <td className="w-36 px-2 py-2.5">
        {limit === null ? <span className="text-ink-muted">–</span> : (
          <div className="flex flex-col gap-1">
            <span className="text-xs tabular-nums text-ink-soft">{t('admin.user.quota', { used: n(person.usedToday), limit: n(limit) })}</span>
            <Meter used={person.usedToday} limit={limit} />
          </div>
        )}
      </td>
      <td className="px-2 py-2.5 text-right tabular-nums">{n(person.saved)}</td>
      <td className="px-4 py-2.5 text-right tabular-nums">{money(t, person.costMicroUsd)}</td>
    </tr>
  );
}

/** One thin bar per bucket of the range, on one scale for every row so rows compare; hovering a bar names its time and count. */
const barWidth = (bars: number): number => (bars > 24 ? 3 : bars > 7 ? 4 : 10);

function Spark({ series, overview, top }: { series: number[]; overview: AdminOverview; top: number }) {
  const t = useT();
  const n = useNumber();
  const [hovered, setHovered] = useState<number | null>(null);
  const width = barWidth(series.length);
  const text = hovered === null ? null : t('admin.spark.tip', { when: whenText(t, overview.range, overview.buckets[hovered]?.start ?? overview.now), count: n(series[hovered] ?? 0) });
  return (
    <div className="relative flex h-7 items-end gap-[2px]" onMouseLeave={() => setHovered(null)} data-meng-spark>
      {series.map((count, index) => (
        <div key={index} className="flex h-full items-end" style={{ width }} onMouseEnter={() => setHovered(index)}>
          <div className={`w-full rounded-t-[2px] ${count === 0 ? 'bg-hair' : USERS} ${hovered === index ? 'opacity-70' : ''}`} style={{ height: count === 0 ? 2 : `${Math.max(12, (count / top) * 100)}%` }} />
        </div>
      ))}
      {text !== null && <span className="pointer-events-none absolute bottom-full left-0 z-10 mb-1 whitespace-nowrap rounded-md bg-surface px-2 py-1 text-xs shadow-float">{text}</span>}
    </div>
  );
}

function useNumber(): (value: number) => string {
  const t = useT();
  return useMemo(() => {
    const format = new Intl.NumberFormat(t.locale === 'vi' ? 'vi-VN' : 'en-GB', { maximumFractionDigits: 1 });
    return (value: number) => format.format(value);
  }, [t]);
}
const tag = (t: Translate) => (t.locale === 'vi' ? 'vi-VN' : 'en-GB');
function money(t: Translate, micro: number): string {
  const format = new Intl.NumberFormat(tag(t), { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (micro === 0) return '–';
  return micro < 10_000 ? `< ${format.format(0.01)}` : format.format(micro / 1_000_000);
}
/** The start of the period of a range in UTC, as the server cuts it (`adminWindow`), so the line under the title can be drawn before the numbers. */
function rangeStart(range: AdminRange, now: Timestamp): Timestamp {
  const midnight = Math.floor(now / DAY_MS) * DAY_MS;
  const date = new Date(midnight);
  if (range === 'day') return midnight as Timestamp;
  if (range === 'week') return (midnight - ((date.getUTCDay() + 6) % 7) * DAY_MS) as Timestamp;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) as Timestamp;
}
/** "Since 07:00 this morning, Vietnam time": when the period started, in the time of this computer. */
function periodText(t: Translate, range: AdminRange, now: Timestamp): string {
  const start = new Date(rangeStart(range, now));
  const time = clock(t, start.getTime() as Timestamp);
  const zone = zoneText(t);
  if (range === 'day' && start.toDateString() === new Date(now).toDateString()) return t(start.getHours() < 12 ? 'admin.period.morning' : 'admin.period.today', { time, zone });
  if (range === 'week' && start.getDay() === 1) return t('admin.period.monday', { time, zone });
  return t('admin.period.since', { time, zone, date: start.toLocaleDateString(tag(t), { day: 'numeric', month: t.locale === 'vi' ? 'numeric' : 'short' }) });
}
const VIETNAM = new Set(['Asia/Ho_Chi_Minh', 'Asia/Saigon']);
const zoneText = (t: Translate): string => t(VIETNAM.has(Intl.DateTimeFormat().resolvedOptions().timeZone) ? 'admin.zone.vietnam' : 'admin.zone.local');
/** The budget's month, a UTC month like the quota: "12" in Vietnamese, "December" in English. */
const monthName = (t: Translate, at: Timestamp): string => new Date(at).toLocaleDateString(tag(t), { month: t.locale === 'vi' ? 'numeric' : 'long', timeZone: 'UTC' });
const clock = (t: Translate, at: Timestamp): string => new Date(at).toLocaleTimeString(tag(t), { hour: '2-digit', minute: '2-digit' });
const hourText = (t: Translate, at: Timestamp): string => new Date(at).toLocaleTimeString(tag(t), { hour: '2-digit', minute: '2-digit' }).replace(/:00$/, 'h').replace(/^0/, '');
const dayShort = (t: Translate, at: Timestamp): string => new Date(at).toLocaleDateString(tag(t), { day: 'numeric', month: 'numeric', timeZone: 'UTC' });
function whenText(t: Translate, range: AdminRange, at: Timestamp): string {
  if (range === 'day') return t('admin.when.hour', { from: clock(t, at), to: clock(t, (at + 3_600_000) as Timestamp) });
  return new Date(at).toLocaleDateString(tag(t), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}
function tipText(t: Translate, n: (value: number) => string, overview: AdminOverview, bucket: AdminBucket): string {
  return [
    whenText(t, overview.range, bucket.start),
    t('admin.tip.users', { lookups: n(bucket.lookups.users), people: n(bucket.people.users) }),
    t('admin.tip.guests', { lookups: n(bucket.lookups.guests), people: n(bucket.people.guests) }),
  ].join('. ');
}
const ago = (t: Translate, at: Timestamp, now: Timestamp | undefined): string => agoText(t, at, now);
/** The top of the scale: 1, 2 or 5 times a power of ten, so the middle line falls on a round number. */
function niceTop(max: number): number {
  if (max <= 2) return 2;
  const power = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 2, 5, 10]) if (step * power >= max) return step * power;
  return 10 * power;
}
