import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, BookOpen } from 'lucide-react';
import type { DictionaryEntry, LemmaKey, LookupId, WordDetail } from '@meng/domain';
import { numberText } from '@meng/ui/i18n';
import { ALL_WORDS, hrefOf } from '../route.ts';
import { Chevron, Loading, LookupRow, PagedFooter, Reveal, Said, Sheet, Trouble, dayWord, focusBeside } from '../show.tsx';
import { useT } from '../locale.tsx';
import { useFail, usePaged, useWeb } from '../use.ts';
import { Badge } from '@meng/ui/components/badge';

type Loaded = { kind: 'loading' } | { kind: 'missing' } | { kind: 'error'; code: string } | { kind: 'word'; detail: WordDetail };

/** One word: what it means, then every sentence it was met in, each opening in place. The dictionary waits folded.
 *  No status and no review control (decisions.md, open question 7). */
export function WordScreen({ lemma }: { lemma: LemmaKey | null }) {
  const { meng, places } = useWeb();
  const t = useT();
  const fail = useFail();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [open, setOpen] = useState<LookupId | null>(null);
  const [dictionary, setDictionary] = useState(false);

  const load = useCallback(() => {
    if (lemma === null) return setLoaded({ kind: 'missing' });
    meng.word(lemma).then(
      (detail) => setLoaded(detail === null ? { kind: 'missing' } : { kind: 'word', detail }),
      (error: unknown) => {
        const code = fail(error);
        setLoaded((now) => (now.kind === 'word' ? now : { kind: 'error', code }));
      },
    );
  }, [meng, fail, lemma]);
  useEffect(load, [load]);

  const lookups = usePaged(lemma ?? '', 50, (cursor, limit) => (lemma === null
    ? Promise.resolve({ items: [], next: null })
    : meng.lookups({ cursor, limit, lemma, hidden: 'exclude' })));
  const erased = (id: LookupId) => {
    focusBeside(lookups.items, id);
    setOpen(null);
    lookups.edit((rows) => rows.filter((row) => row.id !== id));
    load();
  };
  /** The list as the reader left it, search and all. */
  const list = places.get('words')?.href ?? hrefOf({ screen: 'words', ...ALL_WORDS });

  const back = (
    <a className="inline-flex w-fit items-center gap-1.5 rounded-md text-sm font-medium text-ink-soft hover:text-ink" href={list} data-meng-back>
      <ArrowLeft size={16} aria-hidden />{t('web.word.back')}
    </a>
  );
  if (loaded.kind === 'loading') return <section data-meng-screen="word"><Loading /></section>;
  if (loaded.kind === 'error') return <section data-meng-screen="word" className="flex flex-col gap-4">{back}<Trouble code={loaded.code} onRetry={load} /></section>;
  if (loaded.kind === 'missing') {
    return (
      <section data-meng-screen="word" className="flex flex-col gap-4">
        {back}
        <Said pose="think" title={t('web.word.missingTitle')} data="word-missing">
          <p>{t('web.word.missingBody')}</p>
          <a className="font-medium text-red-press underline-offset-4 hover:underline" href={list}>{t('web.word.toList')}</a>
        </Said>
      </section>
    );
  }
  const { summary, forms, dictionary: entries } = loaded.detail;
  const phonetic = entries.find((entry) => entry.phonetic !== null)?.phonetic ?? null;
  const others = forms.filter((form) => String(form) !== String(summary.word.lemma));
  const last = dayWord(t, summary.lastLookupAt);
  const met = summary.lookups === 1
    ? t('web.word.metOnce', { last })
    : summary.spots === 1 ? t('web.word.metOnePlace', { lookups: numberText(t, summary.lookups), last }) : t('web.word.met', { spots: numberText(t, summary.spots), lookups: numberText(t, summary.lookups), last });
  return (
    <section data-meng-screen="word" data-meng-lemma={summary.word.lemma} className="flex flex-col gap-6">
      {back}
      <div className="grid gap-2">
        <h1 className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="meng-wavy text-[28px] leading-9 font-semibold tracking-[-0.01em]">{summary.word.lemma}</span>
          {phonetic !== null && <span className="text-base font-normal text-ink-soft">{phonetic}</span>}
        </h1>
        {summary.meaning !== null && <p className="text-base leading-6 font-medium whitespace-pre-wrap">{summary.meaning}</p>}
        <p className="text-[15px] leading-[22px] text-ink-soft" data-meng-word-stats>{met}</p>
        {others.length > 0 && (
          <p className="flex flex-wrap items-center gap-1.5 text-sm text-ink-soft">
            <span>{t('web.word.forms')}</span>
            {others.map((form) => <Badge key={form} variant="outline">{form}</Badge>)}
          </p>
        )}
      </div>

      {entries.length > 0 && (
        <div className="rounded-xl border border-hair bg-surface shadow-xs">
          <button type="button" aria-expanded={dictionary} onClick={() => setDictionary(!dictionary)} data-meng-dictionary-fold
            className="flex w-full cursor-pointer items-center gap-2 px-3.5 py-2.5 text-left text-sm font-medium text-ink-soft outline-none hover:text-ink focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ink">
            <BookOpen size={16} aria-hidden />{t('panel.dictionary')}
            <span className="flex-1" />
            <Chevron open={dictionary} />
          </button>
          <Reveal open={dictionary} keep>
            <div className="grid gap-4 border-t border-hair-soft px-3.5 py-3">
              {entries.map((entry) => <Entry key={entry.wordKey} entry={entry} />)}
            </div>
          </Reveal>
        </div>
      )}

      <div className="grid gap-3">
        <h2 className="text-[15px] leading-6 font-semibold">{t('web.word.sentences')}</h2>
        {lookups.items.length > 0 && (
          <Sheet data="word-lookups">
            {lookups.items.map((lookup) => (
              <LookupRow key={lookup.id} lookup={lookup} head="sentence" open={open === lookup.id}
                onToggle={() => setOpen(open === lookup.id ? null : lookup.id)} onChanged={() => erased(lookup.id)} />
            ))}
          </Sheet>
        )}
        {!lookups.loading && lookups.error === null && lookups.items.length === 0 && <p className="text-ink-soft">{t('word.empty')}</p>}
        <PagedFooter list={lookups} />
      </div>
    </section>
  );
}

function Entry({ entry }: { entry: DictionaryEntry }) {
  return (
    <div className="grid gap-1" data-meng-dictionary={entry.wordKey}>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <b className="font-semibold">{entry.wordKey}</b>
        {entry.phonetic !== null && <span className="text-ink-soft">{entry.phonetic}</span>}
      </p>
      {entry.translation !== null && <p className="font-semibold">{entry.translation}</p>}
      {entry.senses.map((sense, i) => <p key={`s${i}`}><span className="mr-1.5 font-medium text-ink-muted">{sense.pos}</span>{sense.terms.join(', ')}</p>)}
      {entry.definitions.map((definition, i) => (
        <p key={`d${i}`}>
          <span className="mr-1.5 font-medium text-ink-muted">{definition.pos}</span>{definition.gloss}
          {definition.example !== null && <span className="block text-ink-soft italic">{definition.example}</span>}
        </p>
      ))}
    </div>
  );
}
