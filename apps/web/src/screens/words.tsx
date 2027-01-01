import { useEffect, useRef, useState } from 'react';
import { IconButton } from '@meng/ui/components/icon-button';
import { ChevronRight, Search, X } from 'lucide-react';
import type { WordQuery } from '@meng/domain';
import type { MessageKey } from '@meng/ui/i18n';
import { numberText } from '@meng/ui/i18n';
import type { WordsView } from '../route.ts';
import { hrefOf, replaceRoute } from '../route.ts';
import { HELD, HowTo, Lead, PagedFooter, Said, Sheet, Waiting, dayWord } from '../show.tsx';
import { useT } from '../locale.tsx';
import { usePaged, useWeb } from '../use.ts';
import { SEGMENT } from '@meng/ui/lib/segment';

const SORTS: Array<[WordQuery['sort'], MessageKey]> = [['recent', 'web.sort.recent'], ['most_looked', 'web.sort.most'], ['alpha', 'web.sort.alpha']];
const PAGE = 50;
const SEARCH_PAUSE_MS = 400;

/** The vault. Each word is one row: the word, its meaning, how often and when. The rest waits on the word's own page.
 *  No status shows here, nor anything about reviewing, until review exists (Đông, 17/12/2026). */
export function WordsScreen({ view }: { view: WordsView }) {
  const { meng } = useWeb();
  const t = useT();
  const { search, sort } = view;
  const box = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(search);
  const show = (next: Partial<WordsView>) => replaceRoute({ screen: 'words', search, sort, ...next });
  /** The search this screen put in the URL. Any other one came from outside (a tab, Back), so the box follows it. */
  const sent = useRef(search);
  const find = (text: string) => {
    sent.current = text;
    if (text !== search) show({ search: text });
  };
  const latest = useRef(find);
  latest.current = find;
  useEffect(() => {
    const timer = setTimeout(() => latest.current(typed.trim()), SEARCH_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  useEffect(() => {
    if (search === sent.current) return;
    sent.current = search;
    setTyped(search);
  }, [search]);

  const words = usePaged(hrefOf({ screen: 'words', search, sort }), PAGE, (cursor, limit) => meng.words({
    cursor, limit, sort, ...(search === '' ? {} : { search }),
  }), { screen: 'words' });
  const settled = !words.loading && words.error === null && words.items.length === 0;
  const waiting = words.stale && words.items.length > 0;
  const vaultEmpty = settled && search === '';

  return (
    <section data-meng-screen="words" className="flex flex-col gap-6">
      <Lead title={t('web.words.title')}>{t('web.words.lead')}</Lead>
      {!vaultEmpty && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative min-w-56 flex-1">
            <span className="sr-only">{t('words.search')}</span>
            <span className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center text-ink-muted *:col-start-1 *:row-start-1">
              <Search size={16} className={`transition-opacity duration-150 ${waiting ? 'opacity-0 delay-200' : ''}`} aria-hidden />
              {waiting && <Waiting />}
            </span>
            <input ref={box} type="search" placeholder={t('web.words.search')} value={typed} onChange={(event) => setTyped(event.target.value)} data-meng-search
              className="h-9 w-full rounded-lg border border-field-line bg-surface pr-9 pl-9 text-sm transition-[border-color,box-shadow] outline-none pointer-coarse:h-11 pointer-coarse:text-base placeholder:text-ink-muted focus-visible:border-ink focus-visible:ring-3 focus-visible:ring-halo [&::-webkit-search-cancel-button]:hidden" />
            {typed !== '' && (
              <IconButton size="icon-sm" label={t('web.words.clear')} onClick={() => { setTyped(''); find(''); box.current?.focus(); }} data-meng-search-clear
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-md text-ink-muted">
                <X />
              </IconButton>
            )}
          </label>
          <div role="radiogroup" aria-label={t('words.sort')} className={SEGMENT.group} data-meng-sort={sort}>
            {SORTS.map(([value, label]) => (
              <button key={value} type="button" role="radio" aria-checked={sort === value} onClick={() => show({ sort: value })} data-meng-sort-option={value}
                className={SEGMENT.fieldItem}>
                {t(label)}
              </button>
            ))}
          </div>
        </div>
      )}
      {words.items.length > 0 && (
        <Sheet data="words">
          <div data-meng-words-list aria-busy={words.stale} className={HELD}>
            {words.items.map(({ word, lookups, lastLookupAt, meaning }) => (
              <a key={word.lemma} href={hrefOf({ screen: 'word', lemma: word.lemma })} data-meng-word={word.lemma}
                className="group flex items-center gap-3 border-t border-hair-soft px-3.5 py-2.5 transition-colors first:border-t-0 hover:bg-cream focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ink">
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-sm leading-5 font-medium">{word.lemma}</span>
                  {meaning !== null && <span className="truncate text-[13px] leading-[18px] text-ink-soft">{meaning}</span>}
                </span>
                <span className="grid shrink-0 justify-items-end gap-0.5 text-xs leading-4 text-ink-muted">
                  <span className="font-medium text-ink-soft">{lookups === 1 ? t('web.words.once') : t('web.words.times', { n: numberText(t, lookups) })}</span>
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
