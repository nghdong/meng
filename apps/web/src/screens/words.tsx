import { useEffect, useState } from 'react';
import { ChevronRight, Search, X } from 'lucide-react';
import type { WordQuery } from '@meng/domain';
import type { MessageKey } from '@meng/ui/i18n';
import { numberText } from '@meng/ui/i18n';
import { hrefOf } from '../route.ts';
import { HowTo, Lead, PagedFooter, Said, Sheet, dayWord } from '../show.tsx';
import { useT } from '../locale.tsx';
import { usePaged, useWeb } from '../use.ts';

const SORTS: Array<[WordQuery['sort'], MessageKey]> = [['recent', 'web.sort.recent'], ['most_looked', 'web.sort.most'], ['alpha', 'web.sort.alpha']];
const PAGE = 50;
const SEARCH_PAUSE_MS = 400;

/** The vault. Each word is one row: the word, its meaning, how often and when. The rest waits on the word's own page.
 *  No status shows here, nor anything about reviewing, until review exists (Đông, 17/12/2026). */
export function WordsScreen() {
  const { meng } = useWeb();
  const t = useT();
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
  const settled = !words.loading && words.error === null && words.items.length === 0;
  const vaultEmpty = settled && search === '';

  return (
    <section data-meng-screen="words" className="flex flex-col gap-6">
      <Lead title={t('web.words.title')}>{t('web.words.lead')}</Lead>
      {!vaultEmpty && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative min-w-56 flex-1">
            <span className="sr-only">{t('words.search')}</span>
            <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted" aria-hidden />
            <input type="search" placeholder={t('web.words.search')} value={typed} onChange={(event) => setTyped(event.target.value)} data-meng-search
              className="h-10 w-full rounded-lg border border-field-line bg-surface pr-9 pl-9 text-[15px] outline-none pointer-coarse:h-11 pointer-coarse:text-base placeholder:text-ink-muted focus-visible:border-ink focus-visible:ring-3 focus-visible:ring-ink/10 [&::-webkit-search-cancel-button]:hidden" />
            {typed !== '' && (
              <button type="button" aria-label={t('web.words.clear')} onClick={() => { setTyped(''); setSearch(''); }} data-meng-search-clear
                className="absolute top-1/2 right-1.5 grid size-7 -translate-y-1/2 cursor-pointer place-items-center rounded-md text-ink-muted hover:bg-sunk hover:text-ink">
                <X size={14} />
              </button>
            )}
          </label>
          <div role="radiogroup" aria-label={t('words.sort')} className="flex rounded-lg bg-sunk p-0.5" data-meng-sort={sort}>
            {SORTS.map(([value, label]) => (
              <button key={value} type="button" role="radio" aria-checked={sort === value} onClick={() => setSort(value)} data-meng-sort-option={value}
                className="h-9 cursor-pointer rounded-md px-3 text-sm font-bold whitespace-nowrap pointer-coarse:h-11 text-ink-soft transition-colors outline-none hover:text-ink aria-checked:bg-surface aria-checked:text-ink aria-checked:shadow-[0_1px_2px_rgba(31,11,5,0.08)]">
                {t(label)}
              </button>
            ))}
          </div>
        </div>
      )}
      {words.items.length > 0 && (
        <Sheet data="words">
          <div data-meng-words-list>
            {words.items.map(({ word, lookups, lastLookupAt, meaning }) => (
              <a key={word.lemma} href={hrefOf({ screen: 'word', lemma: word.lemma })} data-meng-word={word.lemma}
                className="group flex items-center gap-4 border-t border-hair-soft px-4 py-3 transition-colors first:border-t-0 hover:bg-cream focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ink">
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-base leading-[22px] font-extrabold">{word.lemma}</span>
                  {meaning !== null && <span className="truncate text-sm leading-5 text-ink-soft">{meaning}</span>}
                </span>
                <span className="grid shrink-0 justify-items-end gap-0.5 text-xs leading-4 text-ink-muted">
                  <span className="font-bold text-ink-soft">{lookups === 1 ? t('web.words.once') : t('web.words.times', { n: numberText(t, lookups) })}</span>
                  <span>{dayWord(t, lastLookupAt)}</span>
                </span>
                <ChevronRight size={16} className="shrink-0 text-ink-muted transition-transform group-hover:translate-x-0.5" aria-hidden />
              </a>
            ))}
          </div>
        </Sheet>
      )}
      {vaultEmpty && <Said pose="normal" title={t('web.words.emptyTitle')} data="words"><HowTo /></Said>}
      {settled && search !== '' && (
        <Said pose="think" title={t('web.words.noMatchTitle', { q: search })} data="no-match">
          <p>{t('web.words.noMatchBody')}</p>
        </Said>
      )}
      <PagedFooter list={words} />
    </section>
  );
}
