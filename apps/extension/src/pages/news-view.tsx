import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRight, Check, ChevronLeft, ChevronRight, ExternalLink, FileText, Mail, X } from 'lucide-react';
import { Button } from '@meng/ui/components/button';
import { Emphasis } from '@meng/ui/components/emphasis';
import { Mascot } from '@meng/ui/components/mascot';
import type { Translate } from '@meng/ui/i18n';
import { altShortcut } from '@meng/ui/i18n';
import type { Feature, FeatureId } from '@meng/ui/whats-new';
import { DEMO_CSS, DEMO_HTML, FEATURES, NEWS_URL, OLDER, latestRelease } from '@meng/ui/whats-new';
import type { NewsState } from '../news.ts';
import { newsOf, untried } from '../news.ts';
import type { ContentRequest } from '../protocol.ts';
import { KEYS, readNews } from '../storage.ts';

/** What this device knows of the news, kept current while the panel is open: the background writes it, the panel only reads it. */
export function useNews(): NewsState | null {
  const [news, setNews] = useState<NewsState | null>(null);
  useEffect(() => {
    void readNews().then(setNews, () => {});
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && KEYS.news in changes) setNews(newsOf(changes[KEYS.news]!.newValue));
    };
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, []);
  return news;
}

export const sendNews = (request: ContentRequest): void => void chrome.runtime.sendMessage(request).catch(() => {});

/** The keys Chrome holds for Meng's commands on this machine, which the reader may have changed. Until Chrome answers, each system's own default. */
function useKeys(): Record<'look-up' | 'quick-lookup', string> {
  const mac = /mac/i.test(navigator.platform);
  const [keys, setKeys] = useState({ 'look-up': altShortcut('M'), 'quick-lookup': mac ? '⌘⇧1' : 'Ctrl+Shift+1' });
  useEffect(() => {
    void chrome.commands.getAll().then((all) => setKeys((now) => {
      const of = (name: string): string | undefined => all.find((one) => one.name === name)?.shortcut;
      return { 'look-up': of('look-up') ?? now['look-up'], 'quick-lookup': of('quick-lookup') ?? now['quick-lookup'] };
    }), () => {});
  }, []);
  return keys;
}

function KeyCap({ feature, keys, t }: { feature: Feature; keys: Record<'look-up' | 'quick-lookup', string>; t: Translate }) {
  if (feature.key === 'm') {
    return <span className="inline-grid size-[22px] place-items-center rounded-[6px] bg-red-deep font-page text-xs leading-none font-extrabold text-white" aria-label={t('news.key.m')}>M</span>;
  }
  if (feature.key === null) return null;
  const key = keys[feature.key.command];
  // A key the reader took away is not shown: the sentence still says how.
  if (key === '') return null;
  return <kbd className="inline-block rounded-md border border-b-2 border-[#d8c9b0] bg-surface px-1.5 font-sans text-xs leading-[18px] font-bold whitespace-nowrap text-ink">{key}</kbd>;
}

function how(t: Translate, feature: Feature, cap: ReactNode): ReactNode {
  const [before, after] = t(feature.how, { key: '\u0000' }).split('\u0000');
  return after === undefined ? before : <>{before}{cap}{after}</>;
}

/** "Thử ngay": the practice page or video in a new tab, the quick lookup window, or Meng PDF. Using it is what marks it tried, not this click. */
function tryFeature(feature: Feature): void {
  const go = feature.try;
  if (go === null) return;
  if (go === 'quick') return sendNews({ type: 'open_quick' });
  if (go === 'pdf') return void chrome.tabs.create({ url: chrome.runtime.getURL('viewer.html') });
  void chrome.tabs.create({ url: go.url });
}

function FeatureCard({ t, feature, keys, tried }: { t: Translate; feature: Feature; keys: Record<'look-up' | 'quick-lookup', string>; tried: boolean }) {
  const demo = DEMO_HTML[feature.id as Exclude<FeatureId, 'fields'>];
  const cap = <KeyCap feature={feature} keys={keys} t={t} />;
  return (
    <button type="button" onClick={() => tryFeature(feature)} data-meng-news-feature={feature.id}
      className="group block w-full cursor-pointer overflow-hidden rounded-xl border border-hair bg-surface text-left transition-[border-color,scale] duration-150 ease-out hover:border-ink-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink active:scale-[0.99]">
      {/* The pictures are fixed markup from the shared list, the same the landing shows; no reader text goes into them. */}
      <span className="block" dangerouslySetInnerHTML={{ __html: demo }} />
      <span className="block px-3 pt-2.5 pb-3">
        <span className="flex items-center gap-2 text-base leading-[22px] font-extrabold">{t(feature.title)}<span className="ml-auto">{cap}</span></span>
        <span className="mt-0.5 block text-sm leading-[19px] text-ink-soft">{how(t, feature, cap)}</span>
        <span className="mt-2.5 flex items-center gap-2">
          <span className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-secondary px-3 text-[13px] font-bold text-secondary-foreground transition-colors group-hover:bg-sunk-hover">{t('news.try')}<ArrowRight className="size-3.5" /></span>
          {tried && <span className="inline-flex h-[22px] items-center gap-1 rounded-full bg-jade-soft px-2 text-xs font-bold text-jade" data-meng-news-tried><Check className="size-3" />{t('news.tried')}</span>}
        </span>
      </span>
    </button>
  );
}

/** "Có gì mới" beside the page: the release's new things, each a small looping picture, its key on this machine and one way to try it; then what the
 *  reader may have missed from before, and a link to every release on the landing. */
export function NewsView({ t, news, onBack }: { t: Translate; news: NewsState | null; onBack: () => void }) {
  const keys = useKeys();
  const release = latestRelease();
  const used = news?.used ?? {};
  const allTried = news !== null && untried(news).length === 0;
  return (
    <>
      <style>{DEMO_CSS}</style>
      <header className="relative z-20 flex h-14 flex-none items-center gap-2 border-b border-hair pr-3 pl-2" data-meng-news>
        <Button variant="ghost" size="icon" className="text-ink-soft" aria-label={t('news.back')} onClick={onBack} data-meng-news-back><ChevronLeft /></Button>
        <h1 className="text-[17px] leading-6 font-extrabold">{t('news.title')}</h1>
        <span className="inline-flex h-[22px] items-center rounded-full bg-yellow px-2 text-xs font-bold text-ink">{t('news.version', { version: release.version })}</span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-3 pb-5 *:flex-none" data-meng-panel-body>
        <div className="flex items-end gap-2.5">
          <Mascot pose="happy" size={56} />
          <p className="max-w-[264px] rounded-[16px_16px_16px_4px] border border-hair bg-surface px-3.5 py-2.5 text-sm leading-5 font-semibold text-ink">
            {allTried ? t('news.sayTried') : t('news.say', { count: release.features.length })}
          </p>
        </div>
        <div className="grid gap-2.5">
          {release.features.map((id) => <FeatureCard key={id} t={t} feature={FEATURES[id]} keys={keys} tried={used[id] !== undefined} />)}
        </div>
        <h2 className="mt-2 px-0.5 text-xs font-bold text-ink-muted">{t('news.maybe')}</h2>
        <div className="overflow-hidden rounded-xl border border-hair bg-surface">
          {OLDER.map((id) => {
            const feature = FEATURES[id];
            const icon = id === 'pdf' ? <FileText className="size-4" /> : <Mail className="size-4" />;
            const body = (
              <>
                <span className="grid size-[30px] flex-none place-items-center rounded-lg bg-sunk">{icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm leading-5 font-bold">{t(feature.title)}</span>
                  <span className="block text-[13px] leading-[17px] text-ink-soft">{t(feature.how)}</span>
                </span>
              </>
            );
            const row = 'flex w-full items-center gap-2.5 border-b border-hair-soft py-2 pr-2.5 pl-3 text-left last:border-b-0';
            return feature.try === null
              ? <div key={id} className={row} data-meng-news-older={id}>{body}</div>
              : (
                <button key={id} type="button" className={`${row} cursor-pointer hover:bg-cream focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink`} onClick={() => tryFeature(feature)} data-meng-news-older={id}>
                  {body}
                  {used[id] !== undefined && <span className="inline-flex h-[22px] flex-none items-center gap-1 rounded-full bg-jade-soft px-2 text-xs font-bold text-jade"><Check className="size-3" />{t('news.tried')}</span>}
                  <ChevronRight className="size-4 flex-none text-ink-muted" />
                </button>
              );
          })}
        </div>
        <a className="mt-1 inline-flex items-center gap-1.5 self-start px-0.5 text-sm font-bold text-ink underline decoration-ink-muted underline-offset-[3px] hover:text-red-deep" href={NEWS_URL} target="_blank" rel="noreferrer" data-meng-news-all>
          {t('news.allReleases')}<ExternalLink className="size-3.5" />
        </a>
      </div>
    </>
  );
}

/** While a release's news is unseen, the bird stands at the foot of the word list and names one new thing; "Xem" opens "Có gì mới", × lets it be. The
 *  lookup card says nothing meanwhile in this window: one place speaks at a time. */
export function NewsSay({ t, news, bird, onOpen }: { t: Translate; news: NewsState; bird: boolean; onOpen: () => void }) {
  const feature = untried(news).map((id) => FEATURES[id]).find((one) => one.say !== null);
  if (feature?.say == null) return null;
  return (
    <div className="meng-news-say mt-auto flex items-end gap-2.5 pt-4" data-meng-news-say={feature.id}>
      {bird && <Mascot pose="happy" size={56} />}
      <div className="min-w-0 flex-1 rounded-[16px_16px_16px_4px] border border-hair bg-surface px-3.5 py-2.5 text-sm leading-5 text-ink">
        <Emphasis text={t(feature.say)} />
        <span className="mt-2 flex items-center gap-1">
          <Button size="sm" variant="secondary" onClick={onOpen} data-meng-news-say-open>{t('news.see')}<ChevronRight data-icon="inline-end" /></Button>
          <Button size="icon-sm" variant="ghost" className="text-ink-soft" aria-label={t('news.later')} onClick={() => sendNews({ type: 'news_seen' })} data-meng-news-say-later><X /></Button>
        </span>
      </div>
    </div>
  );
}
