import { useEffect, useState } from 'react';
import type { WordQuery } from '@meng/domain';
import type { MessageKey } from '@meng/ui/i18n';
import { Field, FieldGroup, FieldLabel } from '@meng/ui/components/field';
import { Input } from '@meng/ui/components/input';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@meng/ui/components/item';
import { NativeSelect, NativeSelectOption } from '@meng/ui/components/native-select';
import { hrefOf } from '../route.ts';
import { PagedFooter, useDate } from '../show.tsx';
import { useT } from '../locale.tsx';
import { usePaged, useWeb } from '../use.ts';

const SORTS: Record<WordQuery['sort'], MessageKey> = { most_looked: 'words.sort.most_looked', recent: 'words.sort.recent', alpha: 'words.sort.alpha' };
const PAGE = 50;
const SEARCH_PAUSE_MS = 400;

export function WordsScreen() {
  const { meng } = useWeb();
  const t = useT();
  const date = useDate();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<WordQuery['sort']>('recent');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), SEARCH_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const words = usePaged(JSON.stringify([search, sort]), (cursor) => meng.words({
    cursor, limit: PAGE, sort, ...(search === '' ? {} : { search }),
  }));

  return (
    <section data-meng-screen="words" className="flex flex-col gap-4">
      <h1 className="text-xl font-extrabold">{t('words.title')}</h1>
      <FieldGroup className="flex-row flex-wrap items-end gap-3">
        <Field className="min-w-48 flex-1">
          <FieldLabel htmlFor="word-search">{t('words.search')}</FieldLabel>
          <Input id="word-search" type="search" placeholder={t('words.searchHint')} value={typed} onChange={(event) => setTyped(event.target.value)} data-meng-search />
        </Field>
        <Field className="w-auto">
          <FieldLabel htmlFor="word-sort">{t('words.sort')}</FieldLabel>
          <NativeSelect id="word-sort" value={sort} onChange={(event) => setSort(event.target.value as WordQuery['sort'])} data-meng-sort>
            {Object.entries(SORTS).map(([value, label]) => <NativeSelectOption key={value} value={value}>{t(label)}</NativeSelectOption>)}
          </NativeSelect>
        </Field>
      </FieldGroup>
      <ItemGroup className="gap-2">
        {words.items.map(({ word, spots, lookups, lastLookupAt, meaning }) => (
          <Item key={word.lemma} variant="outline" render={<a href={hrefOf({ screen: 'word', lemma: word.lemma })} data-meng-word={word.lemma} />}>
            <ItemContent className="min-w-0">
              <ItemTitle>{word.lemma}</ItemTitle>
              {meaning !== null && <ItemDescription>{meaning}</ItemDescription>}
            </ItemContent>
            <ItemActions className="text-xs text-muted-foreground">
              {t('words.row', { spots, lookups, last: date(lastLookupAt) })}
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
      <PagedFooter list={words} empty={t('words.empty')} />
    </section>
  );
}
