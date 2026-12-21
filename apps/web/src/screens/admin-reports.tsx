import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowLeft, Bug, Check, CircleDashed, Copy, Flag, ImageIcon, Lightbulb, Mail, RefreshCw } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AdminReport, AdminReportDetail, ReportId } from '@meng/domain';
import { REPORT_LIMITS } from '@meng/domain';
import type { MessageKey, Translate } from '@meng/ui/i18n';
import { dateText, dayText, numberText } from '@meng/ui/i18n';
import { Button } from '@meng/ui/components/button';
import { Spinner } from '@meng/ui/components/spinner';
import { ErrorNote, PagedFooter, agoText } from '../show.tsx';
import { hrefOf } from '../route.ts';
import { useT } from '../locale.tsx';
import { useFail, usePaged, useWeb } from '../use.ts';
import { Badge } from '@meng/ui/components/badge';
import { useEmail } from './admin-emails.tsx';

const PAGE = 50;
/** Below Tailwind's `lg`, where the list and the open report do not fit side by side. */
const NARROW = '(max-width: 63.999rem)';
const KINDS: Record<string, { icon: LucideIcon; label: MessageKey; tone: string }> = {
  bug: { icon: Bug, label: 'admin.reports.kind.bug', tone: 'text-red-deep' },
  answer: { icon: Flag, label: 'admin.reports.kind.answer', tone: 'text-amber' },
  idea: { icon: Lightbulb, label: 'admin.reports.kind.idea', tone: 'text-ink-soft' },
};
/** Details whose value is a code, a version or markup, read best in a fixed width. */
const CODE_KEYS = new Set(['meng', 'browser', 'errors', 'anchor', 'html', 'looked_up_at', 'page']);

/** The list of reports, newest first, and the one that is open beside it. On a narrow screen the open report takes the whole width. */
export function AdminReports({ open }: { open: ReportId | null }) {
  const { meng } = useWeb();
  const t = useT();
  const [turn, setTurn] = useState(0);
  const list = usePaged(`reports:${turn}`, (cursor) => meng.admin.reports({ cursor, limit: PAGE }));
  /** A narrow screen swaps the list for the report, so the report starts at the top, and the list comes back at the top too. */
  useEffect(() => { if (window.matchMedia(NARROW).matches) window.scrollTo({ top: 0 }); }, [open]);
  return (
    <>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
        <div className={`flex flex-col gap-2 rounded-xl border border-hair bg-surface p-2 shadow-xs ${open === null ? '' : 'max-lg:hidden'}`} data-meng-reports>
          <div className="flex items-center justify-between gap-2 py-1 pr-1 pl-2">
            <h2 className="font-medium">{t('admin.reports.title')}</h2>
            <Button variant="ghost" size="icon" aria-label={t('admin.refresh')} title={t('admin.refresh')} onClick={() => setTurn((value) => value + 1)} data-meng-reports-refresh>
              <RefreshCw />
            </Button>
          </div>
          {list.items.length > 0 && (
            <ul className="flex flex-col gap-0.5">
              {list.items.map((report) => <li key={report.id}><ReportRow report={report} open={report.id === open} /></li>)}
            </ul>
          )}
          <div className="px-2"><PagedFooter list={list} empty={t('admin.reports.empty')} /></div>
        </div>
        {open === null
          ? <p className="rounded-lg border border-dashed border-hair p-8 text-center text-sm text-ink-muted max-lg:hidden lg:sticky lg:top-20" data-meng-report-pick>{t('admin.reports.pick')}</p>
          : <ReportView key={open} id={open} />}
      </div>
      <p className="text-xs text-ink-muted" data-meng-admin-note>{t('admin.reports.note', { days: REPORT_LIMITS.keepDays })}</p>
    </>
  );
}

export function ReportRow({ report, open }: { report: AdminReport; open: boolean }) {
  const t = useT();
  return (
    <a
      href={hrefOf({ screen: 'admin', tab: 'reports', report: report.id })} aria-current={open ? 'page' : undefined} data-meng-report-row={report.id}
      className="flex flex-col gap-1 rounded-md px-2.5 py-2 transition-colors hover:bg-paper aria-[current=page]:bg-sunk"
    >
      <span className="flex items-center gap-2 text-xs">
        <Kind kind={report.kind} />
        <span className="font-mono text-ink-muted">{report.id}</span>
        <span className="ml-auto shrink-0 text-ink-muted" title={dateText(t, report.at)}>{agoText(t, report.at)}</span>
      </span>
      <span className={`line-clamp-2 text-sm [overflow-wrap:anywhere] ${report.excerpt === '' ? 'text-ink-muted italic' : 'text-ink'}`}>
        {report.excerpt === '' ? t('admin.reports.noMessage') : report.excerpt}
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-ink-muted">
        {report.from !== null && <span>{fromText(t, report.from)}</span>}
        {report.images > 0 && <span className="flex items-center gap-1"><ImageIcon className="size-3" aria-hidden />{t('admin.reports.images', { count: numberText(t, report.images) })}</span>}
        {report.replyTo !== null && <span className="flex items-center gap-1"><Mail className="size-3" aria-hidden />{t('admin.reports.wantsReply')}</span>}
      </span>
    </a>
  );
}

function Kind({ kind }: { kind: string }) {
  const t = useT();
  const known = KINDS[kind];
  const Icon = known?.icon ?? CircleDashed;
  return (
    <Badge data-meng-report-kind={kind}>
      <Icon className={`size-3 ${known?.tone ?? ''}`} aria-hidden />{known === undefined ? kind : t(known.label)}
    </Badge>
  );
}

type Loaded = { kind: 'loading' } | { kind: 'gone' } | { kind: 'failed'; code: string } | { kind: 'ready'; report: AdminReportDetail };

function ReportView({ id }: { id: ReportId }) {
  const { meng } = useWeb();
  const t = useT();
  const fail = useFail();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  useEffect(() => {
    let current = true;
    meng.admin.report(id).then(
      (report) => { if (current) setLoaded(report === null ? { kind: 'gone' } : { kind: 'ready', report }); },
      (thrown: unknown) => { if (current) setLoaded({ kind: 'failed', code: fail(thrown) }); },
    );
    return () => { current = false; };
  }, [meng, fail, id]);
  return (
    <article className="flex min-w-0 flex-col gap-5 rounded-xl border border-hair bg-surface shadow-xs p-4 sm:p-5 lg:sticky lg:top-20 lg:max-h-[calc(100svh-6rem)] lg:overflow-y-auto lg:overscroll-contain" data-meng-report={id}>
      <a href={hrefOf({ screen: 'admin', tab: 'reports', report: null })} className="inline-flex items-center gap-1.5 self-start text-sm font-medium text-ink-soft hover:text-ink lg:hidden" data-meng-report-back>
        <ArrowLeft className="size-4" aria-hidden />{t('admin.reports.back')}
      </a>
      {loaded.kind === 'loading' && <div className="flex justify-center p-8"><Spinner /></div>}
      {loaded.kind === 'gone' && <p className="text-sm text-ink-soft" data-meng-report-gone>{t('admin.reports.gone', { days: REPORT_LIMITS.keepDays })}</p>}
      {loaded.kind === 'failed' && <ErrorNote code={loaded.code} />}
      {loaded.kind === 'ready' && <ReportBody report={loaded.report} />}
    </article>
  );
}

export function ReportBody({ report }: { report: AdminReportDetail }) {
  const t = useT();
  const email = useEmail();
  return (
    <>
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Kind kind={report.kind} />
          <span className="font-mono text-lg font-medium tracking-wide" data-meng-report-code>{report.id}</span>
          <CopyButton text={report.id} label={t('admin.reports.copyCode')} icon />
          <span className="ml-auto"><CopyButton text={reportText(t, report)} label={t('admin.reports.copy')} /></span>
        </div>
        <p className="text-sm text-ink-soft">
          {[dateText(t, report.at), report.from === null ? null : fromText(t, report.from), t('admin.reports.keptUntil', { day: dayText(t, report.keptUntil) })].filter((part) => part !== null).join(' · ')}
        </p>
        {report.replyTo === null
          ? <p className="text-sm text-ink-muted">{t('admin.reports.noReply')}</p>
          : (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="[overflow-wrap:anywhere]">{t('admin.reports.replyTo', { email: email(report.replyTo) })}</span>
              <a
                href={`mailto:${encodeURIComponent(report.replyTo)}?subject=${encodeURIComponent(t('admin.reports.mailSubject', { code: report.id }))}`}
                className="inline-flex items-center gap-1.5 font-medium text-red-deep hover:underline" data-meng-report-reply
              >
                <Mail className="size-4" aria-hidden />{t('admin.reports.reply')}
              </a>
            </p>
          )}
      </header>
      <Part title={t('admin.reports.message')}>
        <p className={`text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] ${report.message === '' ? 'text-ink-muted italic' : ''}`} data-meng-report-message>
          {report.message === '' ? t('admin.reports.noMessage') : report.message}
        </p>
      </Part>
      {report.images.length > 0 && (
        <Part title={t('admin.reports.shots')}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {report.images.map((image, index) => <Shot key={index} id={report.id} index={index} name={image.name} bytes={image.bytes} />)}
          </div>
        </Part>
      )}
      <Part title={t('admin.reports.details')}>
        {report.details.length === 0
          ? <p className="text-sm text-ink-muted" data-meng-report-nodetails>{t('admin.reports.noDetails')}</p>
          : (
            <dl className="grid gap-x-4 gap-y-2.5 text-sm sm:grid-cols-[minmax(7rem,max-content)_minmax(0,1fr)]" data-meng-report-details>
              {report.details.map(({ key, value }, index) => (
                <div key={index} className="contents">
                  <dt className="text-ink-soft max-sm:text-xs" title={key}>{t.maybe(`report.field.${key}`) ?? key}</dt>
                  <dd className={`whitespace-pre-wrap [overflow-wrap:anywhere] max-sm:mb-1 ${CODE_KEYS.has(key) ? 'font-mono text-[13px]' : ''}`}>{value}</dd>
                </div>
              ))}
            </dl>
          )}
      </Part>
    </>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t border-hair-soft pt-4">
      <h3 className="text-xs font-medium tracking-wide text-ink-muted uppercase">{title}</h3>
      {children}
    </section>
  );
}

/** Each image is read on its own, only when its report opens, and opens full size in a new tab. */
function Shot({ id, index, name, bytes }: { id: ReportId; index: number; name: string; bytes: number }) {
  const { meng } = useWeb();
  const t = useT();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    let made: string | null = null;
    meng.admin.reportImage(id, index).then(
      (blob) => {
        if (!current) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      () => { if (current) setFailed(true); },
    );
    return () => {
      current = false;
      if (made !== null) URL.revokeObjectURL(made);
    };
  }, [meng, id, index]);
  const label = `${name} · ${Math.max(1, Math.round(bytes / 1024))} KB`;
  return (
    <figure className="flex min-w-0 flex-col gap-1.5" data-meng-report-shot={index}>
      <div className="grid h-44 place-items-center overflow-hidden rounded-md border border-hair bg-sunk">
        {url !== null
          ? (
            <a href={url} target="_blank" rel="noopener noreferrer" className="grid size-full place-items-center" aria-label={t('admin.reports.shotOpen', { name })} title={t('admin.reports.shotOpen', { name })}>
              <img src={url} alt={name} className="max-h-full max-w-full object-contain" />
            </a>
          )
          : failed ? <span className="px-3 text-center text-xs text-ink-muted">{t('admin.reports.shotFailed')}</span> : <Spinner />}
      </div>
      <figcaption className="truncate text-xs text-ink-muted" title={label}>{label}</figcaption>
    </figure>
  );
}

function CopyButton({ text, label, icon = false }: { text: string; label: string; icon?: boolean }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => { void navigator.clipboard.writeText(text).then(() => setCopied(true), () => {}); };
  const Icon = copied ? Check : Copy;
  if (icon) {
    return (
      <Button variant="ghost" size="icon-sm" aria-label={copied ? t('admin.reports.copied') : label} title={label} onClick={copy} data-meng-copy-code>
        <Icon />
      </Button>
    );
  }
  return (
    <Button variant="secondary" size="sm" onClick={copy} data-meng-copy-report>
      <Icon />{copied ? t('admin.reports.copied') : label}
    </Button>
  );
}

const fromText = (t: Translate, from: string): string => t.maybe(`admin.reports.from.${from}`) ?? from;
const kindText = (t: Translate, kind: string): string => t.maybe(`admin.reports.kind.${kind}`) ?? kind;

/** The report as plain text, to paste into a message or an issue: every field under the label this page shows, the images by name. */
function reportText(t: Translate, report: AdminReportDetail): string {
  const rows: Array<[string, string]> = [
    [t('report.field.kind'), kindText(t, report.kind)],
    [t('report.field.message'), report.message === '' ? t('report.field.empty') : report.message],
  ];
  if (report.images.length > 0) rows.push([t('report.field.images'), report.images.map((image) => image.name).join(', ')]);
  if (report.replyTo !== null) rows.push([t('report.field.reply_to'), report.replyTo]);
  for (const { key, value } of report.details) rows.push([t.maybe(`report.field.${key}`) ?? key, value]);
  const width = Math.max(...rows.map(([label]) => label.length)) + 2;
  const lines = rows.map(([label, value]) => `${label.padEnd(width)}${value.replace(/\n/g, `\n${' '.repeat(width)}`)}`);
  const head = [report.id, `${new Date(report.at).toISOString().slice(0, 16).replace('T', ' ')} UTC`, ...(report.from === null ? [] : [fromText(t, report.from)])];
  return [head.join(' · '), '', ...lines].join('\n');
}
