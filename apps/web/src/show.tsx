import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { BookOpen, ChevronDown, CircleAlert, ExternalLink, Eye, Languages, Lightbulb, Trash2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Answer, ChangeBody, Lookup, LookupId, PageRef, Said as SaidAnswer, Timestamp } from '@meng/domain';
import { saidOf, sayOf } from '@meng/domain';
import type { Locale, MessageKey, Translate } from '@meng/ui/i18n';
import { altShortcut, errorText } from '@meng/ui/i18n';
import { ConfirmPopover } from '@meng/ui/components/confirm-popover';
import { IconButton } from '@meng/ui/components/icon-button';
import { Badge } from '@meng/ui/components/badge';
import { Button } from '@meng/ui/components/button';
import { Emphasis } from '@meng/ui/components/emphasis';
import type { MascotPose } from '@meng/ui/components/mascot';
import { Mascot } from '@meng/ui/components/mascot';
import { Spinner } from '@meng/ui/components/spinner';
import { cn } from '@meng/ui/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@meng/ui/components/tooltip';
import { quoteOf } from '@meng/ui/lib/quote';
import { hrefOf } from './route.ts';
import { useT } from './locale.tsx';
import type { Paged } from './use.ts';
import { forgetLookup, useFail, useWeb } from './use.ts';

export const STORE_URL = 'https://chromewebstore.google.com/detail/akgeekfdaeghhjnjcdbfoggoomdbhnkh';

/** A failed action, said calmly next to what failed. The code stays for whoever reports it. */
export function ErrorNote({ code }: { code: string }) {
  const t = useT();
  return (
    <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-hair bg-surface shadow-xs px-3.5 py-3 text-sm" data-meng-error={code}>
      <CircleAlert size={16} className="mt-0.5 shrink-0 text-red-deep" aria-hidden />
      <div className="grid gap-0.5">
        <span className="font-semibold">{errorText(t, code)}</span>
        <span className="text-xs text-ink-muted">{t('failure.code', { code })}</span>
      </div>
    </div>
  );
}

/** The top of a screen: Meng says in one line what the screen is for. */
export function Lead({ title, children, aside }: { title: string; children?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="grid max-w-[560px] gap-1">
        <h1 className="text-[22px] leading-7 font-semibold tracking-[-0.01em] text-balance">{title}</h1>
        {children !== undefined && <p className="text-[15px] leading-[22px] text-ink-soft text-pretty">{children}</p>}
      </div>
      {aside}
    </div>
  );
}

/** On a list with `aria-busy` while its old rows wait for the new ones: they dim, but only when the wait is long enough to notice. */
export const HELD = 'transition-opacity duration-150 aria-busy:opacity-60 aria-busy:delay-200';

/** The sign of that wait, beside what the reader just changed: the rows under it may be many screens long. It comes as late as the dimming. Inside a label, so it stays out of the name; `aria-busy` on the rows says it. */
export const Waiting = ({ className }: { className?: string }) => <Spinner aria-hidden className={cn('transition-opacity delay-200 duration-150 starting:opacity-0', className)} data-meng-waiting />;

/** Erasing a row takes the focus with it. The row that moves into its place gets it, or the one above, so the keyboard goes on from there. */
export function focusBeside(rows: Lookup[], gone: LookupId): void {
  const at = rows.findIndex((row) => row.id === gone);
  const beside = rows[at + 1] ?? rows[at - 1];
  if (beside === undefined) return;
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-meng-lookup-toggle="${beside.id}"]`)?.focus({ preventScroll: true }));
}

/** One white sheet of rows split by soft hairlines. */
export function Sheet({ children, data }: { children: ReactNode; data?: string }) {
  return <div className="overflow-hidden rounded-xl border border-hair bg-surface shadow-xs" data-meng-sheet={data}>{children}</div>;
}

/** A short message about how things stand: 'good' for what just worked, 'note' for what the reader should know. */
export function Notice({ tone, icon: Icon, children, data }: { tone: 'good' | 'note'; icon: LucideIcon; children: ReactNode; data: string }) {
  const good = tone === 'good';
  return (
    <div role={good ? 'status' : undefined} data-meng-notice={data}
      className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm leading-5 ${good ? 'border-jade/30 bg-jade-soft text-jade' : 'border-note-line bg-note text-ink'}`}>
      <Icon size={16} className="mt-0.5 shrink-0" aria-hidden />
      <div className="grid min-w-0 gap-2">{children}</div>
    </div>
  );
}

/** The bird and a few words, where a screen has nothing to show or could not load. One bird per screen. */
export function Said({ pose, title, children, data }: { pose: MascotPose; title: string; children?: ReactNode; data: string }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-12 text-center" data-meng-empty={data}>
      <Mascot pose={pose} size={104} />
      <h2 className="mt-1 text-base leading-6 font-semibold text-balance">{title}</h2>
      {children !== undefined && <div className="grid max-w-[420px] justify-items-center gap-3 text-[15px] leading-[22px] text-ink-soft text-pretty">{children}</div>}
    </div>
  );
}

/** A screen that could not load: the bird says so, the reason in plain words, and one way out. */
export function Trouble({ code, onRetry }: { code: string; onRetry?: () => void }) {
  const t = useT();
  const offline = code === 'offline';
  return (
    <Said pose={offline ? 'sleep' : 'think'} title={t(offline ? 'web.trouble.offline' : 'web.trouble.title')} data="trouble">
      <p data-meng-error={code}>{errorText(t, code)} <span className="text-ink-muted">{t('failure.code', { code })}</span></p>
      {onRetry !== undefined && <Button variant="secondary" onClick={onRetry} data-meng-retry>{t('action.retry')}</Button>}
    </Said>
  );
}

export function Loading() {
  return <div className="flex justify-center p-10 text-ink-muted"><Spinner /></div>;
}

export function Chevron({ open, size = 16 }: { open: boolean; size?: number }) {
  return <ChevronDown size={size} aria-hidden className={`shrink-0 transition-transform duration-200 motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />;
}

const REVEAL_MS = 240;

/** Folds its content open and shut by height. Unless `keep`, it leaves the page once shut, after the fold is seen. */
export function Reveal({ open, keep = false, children }: { open: boolean; keep?: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const timer = setTimeout(() => setMounted(false), REVEAL_MS);
    return () => clearTimeout(timer);
  }, [open]);
  if (!keep && !open && !mounted) return null;
  return (
    <div className="meng-reveal" data-open={open} inert={!open}>
      <div className="meng-reveal-inner">{children}</div>
    </div>
  );
}

const LOCALE_TAGS: Record<Locale, string> = { vi: 'vi-VN', en: 'en-GB' };
const DAY_MS = 86_400_000;
const daysAgo = (at: number, now: number): number => {
  const start = (time: number) => { const day = new Date(time); day.setHours(0, 0, 0, 0); return day.getTime(); };
  return Math.round((start(now) - start(at)) / DAY_MS);
};
const lower = (text: string): string => text.charAt(0).toLocaleLowerCase() + text.slice(1);
const capital = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** "hôm nay", "hôm qua", "3 ngày trước", then the date. */
export function dayWord(t: Translate, at: Timestamp, now = Date.now()): string {
  const days = daysAgo(at, now);
  const tag = LOCALE_TAGS[t.locale];
  if (days >= 0 && days < 7) return lower(new Intl.RelativeTimeFormat(tag, { numeric: 'auto' }).format(-days, 'day'));
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString(tag, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** The heading of one day in a list: "Hôm nay", "Hôm qua", or the weekday and the date. */
export function dayTitle(t: Translate, at: Timestamp, now = Date.now()): string {
  const days = daysAgo(at, now);
  const tag = LOCALE_TAGS[t.locale];
  if (days >= 0 && days < 2) return capital(new Intl.RelativeTimeFormat(tag, { numeric: 'auto' }).format(-days, 'day'));
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return capital(new Date(at).toLocaleDateString(tag, { weekday: 'long', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) }));
}

/** "3 minutes ago", "in 2 hours", down to "just now". */
export function agoText(t: Translate, at: Timestamp, now: number = Date.now()): string {
  const format = new Intl.RelativeTimeFormat(LOCALE_TAGS[t.locale], { numeric: 'auto' });
  const seconds = Math.round((at - now) / 1000);
  const steps: Array<[Intl.RelativeTimeFormatUnit, number]> = [['day', 86_400], ['hour', 3_600], ['minute', 60]];
  for (const [unit, size] of steps) if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  return t('admin.user.justNow');
}
export const timeText = (t: Translate, at: Timestamp): string => new Date(at).toLocaleTimeString(LOCALE_TAGS[t.locale], { hour: '2-digit', minute: '2-digit' });
export const dayKey = (at: Timestamp): string => new Date(at).toDateString();

export function httpUrl(url: string | null): string | null {
  if (url === null) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

const hostOf = (page: PageRef): string | null => {
  const href = httpUrl(page.url);
  return href === null ? null : new URL(href).hostname.replace(/^www\./, '');
};

/** Where a lookup was made, in a few words: the page title, or the host. */
export function sourceText(t: Translate, page: PageRef): string {
  const title = page.title === '' ? (hostOf(page) ?? page.url ?? 'PDF') : page.title;
  return page.kind === 'pdf' ? t('page.pdf', { title, page: page.pageIndex + 1 }) : title;
}

export function PageLink({ page }: { page: PageRef }) {
  const t = useT();
  const href = httpUrl(page.url);
  const host = hostOf(page);
  const label = sourceText(t, page);
  if (href === null) return <span className="min-w-0 truncate">{label}</span>;
  return (
    <a className="inline-flex min-w-0 items-center gap-1.5 rounded-md font-semibold text-ink-soft underline-offset-4 hover:text-ink hover:underline" href={href} target="_blank" rel="noopener noreferrer" data-meng-page-link>
      <ExternalLink size={14} className="shrink-0" aria-hidden />
      <span className="truncate">{label}</span>
      {host !== null && host !== label && <span className="shrink-0 font-normal text-ink-muted">· {host}</span>}
    </a>
  );
}

/** Puts elements where a message has `{name}`. */
export function withParts(text: string, parts: Record<string, ReactNode>): ReactNode {
  const pieces = text.split(/\{(\w+)\}/g);
  return pieces.map((piece, index) => (index % 2 === 1 && Object.hasOwn(parts, piece) ? <span key={index}>{parts[piece]}</span> : piece));
}

/** The sentence, with the looked-up word marked as on the page. */
export function withWord(sentence: string, word: string): ReactNode {
  const at = sentence.toLowerCase().indexOf(word.toLowerCase());
  if (at === -1) return sentence;
  return <>{sentence.slice(0, at)}<span className="meng-rest text-ink">{sentence.slice(at, at + word.length)}</span>{sentence.slice(at + word.length)}</>;
}

export function answerText(answer: Answer | null): string | null {
  if (answer === null) return null;
  switch (answer.kind) {
    case 'word': return answer.meaning;
    case 'passage': return answer.translation;
    case 'unparsed': return answer.raw;
  }
}

const SECTION_LABELS: Record<string, MessageKey> = { explanation: 'panel.explanation', translation: 'panel.translation' };
const SECTION_ICONS: Record<string, LucideIcon> = { explanation: Lightbulb, translation: Languages, dictionary: BookOpen };
export function SectionHead({ t, name, label }: { t: Translate; name: string; label: string }) {
  const Icon = Object.hasOwn(SECTION_ICONS, name) ? SECTION_ICONS[name]! : null;
  return (
    <div className="mb-0.5 flex items-center gap-1.5 text-xs font-medium text-ink-muted">
      {Icon !== null && <Icon size={14} className="shrink-0" aria-hidden />}
      {Object.hasOwn(SECTION_LABELS, name) ? t(SECTION_LABELS[name]!) : label}
    </div>
  );
}

/** How to look a word up, for the screens that are still empty. */
export function HowTo() {
  const t = useT();
  return (
    <>
      <p>{withParts(t('web.howTo'), { keys: <kbd className="rounded-[5px] border border-line bg-well px-1.5 py-px font-sans text-xs font-medium text-ink-soft">{altShortcut('M')}</kbd> })}</p>
      <a className="font-medium text-red-press underline-offset-4 hover:underline" href={STORE_URL} target="_blank" rel="noopener noreferrer" data-meng-store>{t('web.install')}</a>
    </>
  );
}

type OnChanged = (kind: 'lookup.erase' | 'lookup.hidden') => void;

/** One lookup as a row that opens in place. `head` "word" leads with the looked-up text (history); "sentence" with the sentence it stood in (a word's page). */
export function LookupRow({ lookup, head, open, onToggle, onChanged }: {
  lookup: Lookup; head: 'word' | 'sentence'; open: boolean; onToggle: () => void; onChanged: OnChanged;
}) {
  const t = useT();
  const say = sayOf(lookup);
  const said = say !== null && lookup.answer?.kind === 'passage' ? saidOf(lookup.answer.translation, lookup.answer.sections) : null;
  const answer = say === 'phrase' && said !== null ? said.ways.map((way) => way.text).join(' · ') : answerText(lookup.answer);
  const sections = said === null && lookup.answer !== null && lookup.answer.kind !== 'unparsed' ? lookup.answer.sections : [];
  const sentence = lookup.context.sentence;
  const showSentence = head === 'word' && lookup.mode === 'word' && sentence !== '';
  const lemma = lookup.mode === 'word' && head === 'word' ? lookup.lemma : null;
  return (
    <div className={`meng-row border-t border-hair-soft transition-colors duration-200 first:border-t-0 ${open ? 'bg-cream' : 'hover:bg-cream'}`}
      data-open={open} data-meng-lookup={lookup.id} data-meng-hidden={lookup.hidden}>
      <button type="button" aria-expanded={open} onClick={onToggle} data-meng-lookup-toggle={lookup.id}
        className="flex w-full cursor-pointer items-start gap-3 px-3.5 py-2.5 text-left outline-none focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ink">
        <span className="grid min-w-0 flex-1 gap-0.5">
          {head === 'word'
            ? (
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className={lookup.mode === 'passage' ? `text-[15px] leading-[22px] text-ink ${open ? '' : 'line-clamp-2'}` : 'text-sm leading-5 font-medium'}>
                  {lookup.mode === 'passage' ? `“${lookup.text}”` : lookup.text}
                </span>
                {lookup.mode === 'passage' && <Pill>{t(say === null ? 'lookup.passage' : 'say.badge')}</Pill>}
                {lookup.hidden && <Pill>{t('lookup.hidden')}</Pill>}
              </span>
            )
            : (
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className={`text-[15px] leading-[22px] text-ink ${open ? '' : 'line-clamp-2'}`}>“{sentence === '' ? lookup.text : withWord(sentence, lookup.text)}”</span>
                {lookup.hidden && <Pill>{t('lookup.hidden')}</Pill>}
              </span>
            )}
          {head === 'word'
            ? answer !== null && !(open && say === 'phrase') && <span className={open ? 'text-[15px] leading-[22px] font-medium text-ink' : 'line-clamp-1 text-[13px] leading-[18px] text-ink-soft'}>{answer}</span>
            : <span className="truncate text-[13px] leading-5 text-ink-muted">{sourceText(t, lookup.page)} · {dayWord(t, lookup.capturedAt)}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-2 pt-0.5 text-ink-muted">
          {head === 'word' && <span className="text-xs font-medium tabular-nums">{timeText(t, lookup.capturedAt)}</span>}
          <Chevron open={open} />
        </span>
      </button>
      <Reveal open={open}>
        <div className="grid gap-3 px-3.5 pb-1 text-[15px] leading-[22px]" data-meng-lookup-detail>
          {showSentence && <p className="text-ink-soft">“{withWord(sentence, lookup.text)}”</p>}
          {head === 'sentence' && answer !== null && <p className="font-medium">{answer}</p>}
          {answer === null && <p className="text-ink-soft">{lookup.aiError === null ? t('lookup.noAnswer') : t('lookup.noAnswerBecause', { error: errorText(t, lookup.aiError) })}</p>}
          {said !== null && <Ways said={said} known={say === 'sentence'} />}
          {sections.map((section) => (
            <div key={section.key}>
              <SectionHead t={t} name={section.key} label={section.label} />
              <p className="whitespace-pre-line"><Emphasis text={section.text} /></p>
            </div>
          ))}
          {lemma !== null && (
            <a className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-ink-soft underline-offset-4 hover:text-ink hover:underline" href={hrefOf({ screen: 'word', lemma })} data-meng-to-word={lemma}>
              <BookOpen size={14} aria-hidden />{t('web.lookup.toWord', { word: lemma })}
            </a>
          )}
        </div>
        <LookupFoot lookup={lookup} onChanged={onChanged} />
      </Reveal>
    </div>
  );
}

/** The ways to say a Vietnamese text in English. `known`: the row above already shows the first one in full. */
function Ways({ said: { ways, tip }, known }: { said: SaidAnswer; known: boolean }) {
  const t = useT();
  return (
    <div className="grid gap-3" data-meng-said>
      {ways.map((way, index) => (
        <div key={index} className="grid gap-0.5">
          {(index > 0 || !known) && (
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span lang="en" className="min-w-0 font-semibold whitespace-pre-line [overflow-wrap:anywhere]">{way.text}</span>
              {way.ipa !== null && <span className="min-w-0 text-[13px] text-ink-muted [overflow-wrap:anywhere]">{way.ipa}</span>}
              {index === 0 && ways.length > 1 && <Badge className="self-center">{t('say.common')}</Badge>}
            </p>
          )}
          {way.use !== null && <p className="text-ink-soft"><Emphasis text={way.use} /></p>}
          {way.example !== null && <p lang="en" className="[overflow-wrap:anywhere]"><Emphasis text={way.example} /></p>}
          {way.exampleTranslation !== null && <p className="text-[13px] leading-5 text-ink-muted"><Emphasis text={way.exampleTranslation} /></p>}
        </div>
      ))}
      {tip !== null && <p className="flex items-start gap-2 text-ink-soft"><Lightbulb size={14} className="mt-1 shrink-0" aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]"><Emphasis text={tip} /></span></p>}
    </div>
  );
}

function Pill({ children }: { children: ReactNode }) {
  return <Badge variant="outline" className="text-ink-soft">{children}</Badge>;
}

/** The foot of an open lookup: where it was made, and the rare actions. "Bỏ" asks first and erases for good; "Hiện lại" only for a lookup an older version hid. */
function LookupFoot({ lookup, onChanged }: { lookup: Lookup; onChanged: OnChanged }) {
  const { meng, places } = useWeb();
  const t = useT();
  const fail = useFail();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (change: Extract<ChangeBody, { kind: 'lookup.erase' | 'lookup.hidden' }>) => {
    setBusy(true);
    setError(null);
    try {
      const { results: [result] } = await meng.change([change]);
      if (result.status === 'rejected') setError(result.code);
      else {
        if (change.kind === 'lookup.erase') forgetLookup(places, lookup);
        onChanged(change.kind);
      }
    } catch (thrown) {
      setError(fail(thrown));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 grid gap-2 border-t border-cream-line px-3.5 py-1">
      <div className="flex min-h-9 items-center gap-2 text-sm">
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <PageLink page={lookup.page} />
        </span>
        {lookup.hidden && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void send({ kind: 'lookup.hidden', lookupId: lookup.id, hidden: false })} data-meng-unhide={lookup.id}>
            <Eye />{t('history.unhide')}
          </Button>
        )}
        <ConfirmPopover side="bottom" align="end" confirm={t('erase.action')} cancel={t('erase.cancel')} data-meng-erase-dialog={lookup.id}
          onConfirm={() => send({ kind: 'lookup.erase', lookupId: lookup.id })}
          trigger={<IconButton label={t('web.lookup.erase')} side="left" variant="destructive-quiet" disabled={busy} data-meng-erase={lookup.id}><Trash2 /></IconButton>}>
          <p className="text-pretty text-ink-soft">
            <span className="font-semibold text-ink">{t('erase.title', { word: quoteOf(lookup.text) })}</span>{' '}
            {t('erase.body')}
          </p>
        </ConfirmPopover>
      </div>
      {error !== null && <div className="pb-2"><ErrorNote code={error} /></div>}
    </div>
  );
}

/** Below a paged list: the error and a retry, a spinner, or "Xem thêm". An empty list shows `empty` in one plain line, or is the screen's own business without it. */
export function PagedFooter({ list, empty }: { list: Omit<Paged<unknown>, 'edit'>; empty?: string }) {
  const t = useT();
  if (list.error !== null) {
    if (list.items.length === 0) return <Trouble code={list.error} onRetry={list.reload} />;
    return (
      <div className="flex flex-col items-start gap-2">
        <ErrorNote code={list.error} />
        <Button variant="secondary" data-meng-retry onClick={list.more}>{t('action.retry')}</Button>
      </div>
    );
  }
  // While old rows wait for the new ones, the spinner is at the top, where the reader just asked for them (`Waiting`).
  if (list.stale && list.items.length > 0) return null;
  if (list.loading) return <Loading />;
  if (list.items.length === 0 && empty !== undefined) return <p className="px-1 py-4 text-ink-soft" data-meng-empty="list">{empty}</p>;
  if (list.next === null) return null;
  return <div className="flex justify-center"><Button variant="secondary" data-meng-more onClick={list.more}>{t('list.more')}</Button></div>;
}
