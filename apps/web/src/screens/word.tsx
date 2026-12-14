import { useCallback, useEffect, useState } from 'react';
import type { LemmaKey, WordDetail } from '@meng/domain';
import { Badge } from '@meng/ui/components/badge';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@meng/ui/components/empty';
import { ItemGroup } from '@meng/ui/components/item';
import { Separator } from '@meng/ui/components/separator';
import { Spinner } from '@meng/ui/components/spinner';
import { hrefOf } from '../route.ts';
import { ErrorNote, LookupRow, PagedFooter, useDate } from '../show.tsx';
import { useT } from '../locale.tsx';
import { LookupActions } from './history.tsx';
import { useFail, usePaged, useWeb } from '../use.ts';

type Loaded = { kind: 'loading' } | { kind: 'missing' } | { kind: 'error'; code: string } | { kind: 'word'; detail: WordDetail };

export function WordScreen({ lemma }: { lemma: LemmaKey | null }) {
  const { meng } = useWeb();
  const t = useT();
  const date = useDate();
  const fail = useFail();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [turn, setTurn] = useState(0);

  const load = useCallback(() => {
    if (lemma === null) return setLoaded({ kind: 'missing' });
    meng.word(lemma).then(
      (detail) => setLoaded(detail === null ? { kind: 'missing' } : { kind: 'word', detail }),
      (error: unknown) => setLoaded({ kind: 'error', code: fail(error) }),
    );
  }, [meng, fail, lemma]);
  useEffect(load, [load]);

  const lookups = usePaged(JSON.stringify([lemma, turn]), (cursor) => (lemma === null
    ? Promise.resolve({ items: [], next: null })
    : meng.lookups({ cursor, limit: 50, lemma, hidden: 'exclude' })));
  const changed = () => { load(); setTurn((n) => n + 1); };

  if (loaded.kind === 'loading') return <section data-meng-screen="word" className="flex justify-center p-8"><Spinner /></section>;
  if (loaded.kind === 'error') return <section data-meng-screen="word"><ErrorNote code={loaded.code} /></section>;
  if (loaded.kind === 'missing') {
    return (
      <section data-meng-screen="word">
        <Empty><EmptyHeader><EmptyTitle>{t('word.missing')}</EmptyTitle><EmptyDescription><a href={hrefOf({ screen: 'words' })}>{t('word.toList')}</a></EmptyDescription></EmptyHeader></Empty>
      </section>
    );
  }
  const { summary, forms, dictionary } = loaded.detail;
  return (
    <section data-meng-screen="word" data-meng-lemma={summary.word.lemma} className="flex flex-col gap-4">
      <a className="text-sm text-muted-foreground" href={hrefOf({ screen: 'words' })}>{t('word.back')}</a>
      <div className="flex flex-col gap-1">
        <h1 className="flex items-center gap-2 text-2xl font-extrabold">{summary.word.lemma}</h1>
        {summary.meaning !== null && <p className="whitespace-pre-wrap">{summary.meaning}</p>}
        <p className="text-sm text-muted-foreground">{t('word.stats', { spots: summary.spots, lookups: summary.lookups, last: date(summary.lastLookupAt) })}</p>
      </div>
      {forms.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted-foreground">{t('word.forms')}</span>
          {forms.map((form) => <Badge key={form} variant="outline">{form}</Badge>)}
        </div>
      )}
      {dictionary.map((entry) => (
        <div key={entry.wordKey} className="flex flex-col gap-1" data-meng-dictionary={entry.wordKey}>
          <h2 className="font-medium">{entry.wordKey}{entry.phonetic !== null && <span className="ml-2 text-muted-foreground">{entry.phonetic}</span>}</h2>
          {entry.translation !== null && <p>{entry.translation}</p>}
          {entry.senses.map((sense, i) => <p key={i} className="text-sm"><span className="text-muted-foreground">{sense.pos}</span> {sense.terms.join(', ')}</p>)}
          {entry.definitions.map((definition, i) => (
            <p key={i} className="text-sm">
              <span className="text-muted-foreground">{definition.pos}</span> {definition.gloss}
              {definition.example !== null && <span className="block text-muted-foreground italic">{definition.example}</span>}
            </p>
          ))}
        </div>
      ))}
      <Separator />
      <h2 className="font-medium">{t('word.lookups')}</h2>
      <ItemGroup className="gap-2">
        {lookups.items.map((lookup) => <LookupRow key={lookup.id} lookup={lookup} action={<LookupActions lookup={lookup} onDone={changed} />} />)}
      </ItemGroup>
      <PagedFooter list={lookups} empty={t('word.empty')} />
    </section>
  );
}
