import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { BookOpen, Bookmark, Check, ChevronDown, Copy, Languages, Lightbulb, RotateCw } from 'lucide-react';
import type { Kept } from '@meng/client';
import type { Capture, DictionaryEntry, LookupId, SaidWay, SayShape } from '@meng/domain';
import { newLookupId } from '@meng/domain';
import { AiWait } from '@meng/ui/components/ai-wait';
import { Badge } from '@meng/ui/components/badge';
import { Button } from '@meng/ui/components/button';
import { Emphasis } from '@meng/ui/components/emphasis';
import { IconButton } from '@meng/ui/components/icon-button';
import { Toggle } from '@meng/ui/components/toggle';
import type { MessageKey, Translate } from '@meng/ui/i18n';
import { cn } from '@meng/ui/lib/utils';
import type { PopupModel } from '../content/popup.ts';
import { dictionaryRows } from '../content/popup.ts';
import { call, codeOf, logError } from './call.ts';
import { saidIn, wayCapture } from './quick-say-state.ts';

/** A lookup the person dropped leaves the server, and so every other device, at once rather than at the next sync. */
export const discard = (id: LookupId): Promise<void> => call('discard', id).then(() => { void call('sync').catch(() => {}); });

/** One of several labels, in the room of the widest, so a button whose words change keeps its width. */
export function Pile({ labels, shown, className }: { labels: readonly string[]; shown: string; className?: string }) {
  return (
    <span className={cn('inline-grid text-center', className)}>
      {labels.map((label) => <span key={label} aria-hidden={label !== shown} className={cn('col-start-1 row-start-1', label !== shown && 'invisible')}>{label}</span>)}
    </span>
  );
}

/** Keeps a word that Meng only showed, or takes it back. Nothing else puts a word of Meng's own English in the word list. */
export function KeepButton({ t, capture, kept }: { t: Translate; capture: Capture; kept: Kept }) {
  const [id, setId] = useState<LookupId | null>(null);
  const touched = useRef(false);
  const work = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    let here = true;
    call('kept', capture).then((found) => { if (here && !touched.current) setId(found); }, () => {});
    return () => { here = false; };
  }, [capture]);
  const press = (): void => {
    touched.current = true;
    const at = Date.now();
    const next = id === null ? newLookupId(at as never) : null;
    setId(next);
    work.current = work.current.then(() => (next !== null ? call('keep', { ...capture, id: next, capturedAt: at as never }, kept) : discard(id!))).then(() => {}, (error: unknown) => {
      logError(codeOf(error), 'quick');
      setId(id);
    });
  };
  const [keep, done] = [t('quick.keep'), t('quick.kept')];
  return (
    <Toggle type="button" variant="outline" size="sm" className="w-fit cursor-pointer pointer-coarse:min-h-11" pressed={id !== null} onPressedChange={press} aria-label={keep} data-meng-keep={id ?? ''}>
      <Bookmark aria-hidden className={id === null ? undefined : 'fill-current'} /><Pile className="text-left" labels={[keep, done]} shown={id === null ? keep : done} />
    </Toggle>
  );
}

const COPIED_MS = 1500;
/** Shows only on the row under the pointer or the keyboard, in a place of its own, so nothing moves when it comes. */
function CopyButton({ t, text, className }: { t: Translate; text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <IconButton type="button" size="icon-sm" label={t(copied ? 'quick.copied' : 'quick.copy')} data-meng-copy={copied ? 'done' : ''}
      className={cn('opacity-0 transition-opacity group-hover/way:opacity-100 group-has-focus-visible/way:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100',
        copied ? 'text-jade opacity-100 hover:text-jade' : 'text-ink-muted', className)}
      onClick={() => { navigator.clipboard.writeText(text).then(() => setCopied(true), () => {}); }}>
      {copied ? <Check /> : <Copy />}
    </IconButton>
  );
}

export function DictionaryLines({ entry, alone }: { entry: Omit<DictionaryEntry, 'rev'>; alone: boolean }) {
  const { gloss, rows } = dictionaryRows(entry, alone);
  return (
    <>
      {gloss !== null && <div className="font-medium [overflow-wrap:anywhere]">{gloss}</div>}
      {rows.map((row, index) => (
        <div key={index} className="grid grid-cols-[64px_minmax(0,1fr)] gap-x-2"><span className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{row.pos}</span><span className="[overflow-wrap:anywhere]">{row.text}</span></div>
      ))}
    </>
  );
}

const NEW = 'transition-opacity duration-200 ease-out motion-reduce:transition-none starting:opacity-0';
function Part({ icon: Icon, label, children }: { icon: typeof BookOpen; label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <div className="flex items-center gap-1.5 text-xs font-medium text-ink-muted"><Icon className="size-3.5" aria-hidden />{label}</div>
      {children}
    </div>
  );
}

/** What a way opens to: its example in Vietnamese, what the dictionary says, and the button that keeps the word. Opening keeps nothing. */
function Detail({ t, way, from, settled }: { t: Translate; way: SaidWay; from: LookupId; settled: boolean }) {
  const { text, example } = way;
  const capture = useMemo(() => wayCapture({ text, example }, t('quick.page'), Date.now()), [t, text, example]);
  const [entry, setEntry] = useState<Omit<DictionaryEntry, 'rev'> | 'loading' | null>('loading');
  useEffect(() => {
    if (!settled) return;
    if (capture === null) return setEntry(null);
    let here = true;
    call('entryOf', capture).catch(() => null).then((found) => { if (here) setEntry(found); });
    return () => { here = false; };
  }, [capture, settled]);
  return (
    <div className={cn('grid gap-2 pt-2', NEW)} data-meng-way-detail>
      {way.exampleTranslation !== null && <Part icon={Languages} label={t('popup.ai.translation')}><p className="text-[15px] leading-[22px] text-pretty [overflow-wrap:anywhere]"><Emphasis text={way.exampleTranslation} /></p></Part>}
      {entry !== null && (
        <Part icon={BookOpen} label={t('popup.tab.dictionary')}>
          {entry === 'loading' ? <span className="meng-dots py-2 text-ink-soft" role="status" aria-label={t('popup.dictionary')}><i /><i /><i /></span> : <div className="grid gap-1"><DictionaryLines entry={entry} alone={false} /></div>}
        </Part>
      )}
      {settled && capture !== null && <KeepButton t={t} capture={capture} kept={{ from, way }} />}
    </div>
  );
}

function Way({ t, way, first, from, settled }: { t: Translate; way: SaidWay; first: boolean; from: LookupId; settled: boolean }) {
  const [open, setOpen] = useState(false);
  const use = way.use ?? way.meaning;
  return (
    <div className={cn('group/way border-t border-hair-soft py-2.5 first:border-t-0 first:pt-1', NEW)} data-meng-way={way.text}>
      <div className="relative">
        <Button type="button" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)} data-meng-way-open
          className="h-auto min-h-7 w-full justify-start gap-2 rounded-md border-0 p-0 text-left whitespace-normal hover:bg-transparent active:scale-100 active:bg-transparent aria-expanded:bg-transparent">
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 pr-8">
            <span lang="en" className="min-w-0 text-base leading-6 font-semibold [overflow-wrap:anywhere]">{way.text}</span>
            {way.ipa !== null && <span className="min-w-0 text-[13px] font-normal text-ink-muted [overflow-wrap:anywhere]">{way.ipa}</span>}
            {first && <Badge>{t('say.common')}</Badge>}
          </span>
          <ChevronDown aria-hidden className={cn('text-ink-muted transition-[rotate,color] duration-200 ease-out group-hover/button:text-ink motion-reduce:transition-none', open && 'rotate-180')} />
        </Button>
        <CopyButton t={t} text={way.text} className="absolute top-0 right-5" />
      </div>
      {use !== null && <p className="text-[15px] leading-[22px] text-pretty [overflow-wrap:anywhere]"><Emphasis text={use} /></p>}
      {way.example !== null && <p lang="en" className="mt-0.5 text-[15px] leading-[22px] text-pretty [overflow-wrap:anywhere] text-ink-soft [&_b]:text-ink"><Emphasis text={way.example} /></p>}
      {open && <Detail t={t} way={way} from={from} settled={settled} />}
    </div>
  );
}

/** One version of a sentence in English, with when to choose it. A lone version has nothing to choose. */
function Version({ t, way, children }: { t: Translate; way: SaidWay; children: ReactNode }) {
  return (
    <div className={cn('group/way border-t border-hair-soft py-2.5 first:border-t-0 first:pt-0.5', NEW)} data-meng-version={way.text}>
      <p lang="en" className="text-[15px] leading-[22px] whitespace-pre-line text-pretty [overflow-wrap:anywhere]">{children}</p>
      <div className="mt-0.5 -mr-1.5 flex min-h-7 items-center justify-between gap-2.5">
        <span className="min-w-0 text-[13px] leading-[18px] text-pretty [overflow-wrap:anywhere] text-ink-muted">{way.use !== null && <Emphasis text={way.use} />}</span>
        <CopyButton t={t} text={way.text} className="flex-none" />
      </div>
    </div>
  );
}

/** The lookups of the day, of the guest or of the project are used up, or the month's budget is: the AI cannot answer, and a dictionary still can. */
const OUT_OF_LOOKUPS = new Set(['quota_exhausted', 'anonymous_limit_reached', 'budget_paused', 'project_quota_off', 'guest_grant_limited']);
function Gloss({ t, text }: { t: Translate; text: string }) {
  const [gloss, setGloss] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    call('gloss', text).catch(() => null).then((found) => { if (here) setGloss(found); });
    return () => { here = false; };
  }, [text]);
  return gloss === null ? null : (
    <p lang="en" className={cn('pt-1 text-[15px] leading-[22px] text-pretty [overflow-wrap:anywhere] text-ink-soft', NEW)} data-meng-gloss>
      <BookOpen className="mr-1.5 inline size-3.5 align-[-2px] text-ink-muted" role="img" aria-label={t('quick.gloss')} />{gloss}
    </p>
  );
}

const WAITS: Record<SayShape, MessageKey> = { phrase: 'quick.finding', sentence: 'popup.translating' };
/** The card of Vietnamese text put in English: two or three ways to say a few words, or the versions of a sentence. It has no bin, since asking keeps no word.
 *  `english`: a version with its words open to a click. `children`: what Meng says under the answer when something is wrong. */
export function SayCard({ t, id, text, shape, model, english, onAgain, children }: {
  t: Translate; id: LookupId; text: string; shape: SayShape; model: PopupModel; english(text: string, index: number): ReactNode; onAgain(): void; children: ReactNode;
}) {
  const { ways, tip } = saidIn(model);
  const loading = model.state === 'loading';
  const settled = model.state === 'settled';
  const code = model.state === 'error' ? String(model.error?.code) : undefined;
  return (
    <section data-meng-card="main" data-meng-say={shape} data-meng-state={model.state} data-meng-error={code}>
      <div className="flex min-h-8 items-center gap-2">
        {shape === 'phrase' ? (
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5">
            <span lang="vi" className="text-[17px] leading-6 font-semibold [overflow-wrap:anywhere]" data-meng-word>{text}</span>
            <span className="text-[13px] text-ink-muted">{t('quick.inEnglish')}</span>
          </div>
        ) : <span className="flex flex-1 items-center gap-1.5 text-[13px] leading-[18px] font-medium text-ink-soft"><Languages className="size-3.5" aria-hidden />{t('quick.english')}</span>}
        {settled && <IconButton type="button" size="icon-sm" className="-mr-1.5" label={t('popup.again')} onClick={onAgain} data-meng-action="again"><RotateCw /></IconButton>}
      </div>
      {ways.length > 0 && (
        <div>
          {ways.map((way, index) => (shape === 'phrase'
            ? <Way key={index} t={t} way={way} first={index === 0 && ways.length > 1} from={id} settled={settled} />
            : <Version key={index} t={t} way={way}>{english(way.text, index)}</Version>))}
        </div>
      )}
      {loading && (
        <div className="flex min-h-[26px] items-center gap-2 py-1 text-[13px] text-ink-soft" role="status" data-meng-wait="say"><AiWait />{t(WAITS[shape])}</div>
      )}
      {loading && ways.length === 0 && (
        <div className="grid gap-2 pt-1 pb-1" aria-hidden>{['w-1/3', 'w-5/6', 'w-3/5'].map((width) => <span key={width} className={cn('meng-skel block h-3 rounded-md bg-sunk', width)} />)}</div>
      )}
      {tip !== null && <p className={cn('mt-1 flex gap-2 border-t border-hair-soft pt-2.5 text-[13px] leading-[19px] text-pretty text-ink-soft', NEW)} data-meng-tip><Lightbulb className="mt-0.5 size-[15px] flex-none" aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]"><Emphasis text={tip} /></span></p>}
      {settled && ways.length === 0 && <p className="pt-1 text-[13px] text-ink-soft">{t('popup.noAnswer')}</p>}
      {code !== undefined && OUT_OF_LOOKUPS.has(code) && ways.length === 0 && <Gloss t={t} text={text} />}
      {children}
    </section>
  );
}
