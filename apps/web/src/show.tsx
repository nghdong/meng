import type { ReactNode } from 'react';
import type { Answer, Lookup, PageRef, Timestamp } from '@meng/domain';
import { dateText, errorText } from '@meng/ui/i18n';
import { Alert, AlertDescription, AlertTitle } from '@meng/ui/components/alert';
import { Badge } from '@meng/ui/components/badge';
import { Button } from '@meng/ui/components/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@meng/ui/components/empty';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@meng/ui/components/item';
import { Spinner } from '@meng/ui/components/spinner';
import { useT } from './locale.tsx';
import type { Paged } from './use.ts';

export function ErrorNote({ code }: { code: string }) {
  const t = useT();
  return (
    <Alert variant="destructive" data-meng-error={code}>
      <AlertTitle>{errorText(t, code)}</AlertTitle>
      <AlertDescription>{t('failure.code', { code })}</AlertDescription>
    </Alert>
  );
}

export const useDate = (): ((at: Timestamp) => string) => {
  const t = useT();
  return (at) => dateText(t, at);
};

export function httpUrl(url: string | null): string | null {
  if (url === null) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

export function PageLink({ page }: { page: PageRef }) {
  const t = useT();
  const href = httpUrl(page.url);
  const title = page.title === '' ? (page.url ?? 'PDF') : page.title;
  const label = page.kind === 'pdf' ? t('page.pdf', { title, page: page.pageIndex + 1 }) : title;
  return href === null
    ? <span className="truncate">{label}</span>
    : <a className="truncate underline-offset-4 hover:underline" href={href} target="_blank" rel="noopener noreferrer">{label}</a>;
}

function answerText(answer: Answer | null): string | null {
  if (answer === null) return null;
  switch (answer.kind) {
    case 'word': return answer.meaning;
    case 'passage': return answer.translation;
    case 'unparsed': return answer.raw;
  }
}

export function LookupRow({ lookup, action }: { lookup: Lookup; action: ReactNode }) {
  const t = useT();
  const date = useDate();
  const answer = answerText(lookup.answer);
  const sections = lookup.answer !== null && lookup.answer.kind !== 'unparsed' ? lookup.answer.sections : [];
  return (
    <Item variant="outline" data-meng-lookup={lookup.id}>
      <ItemContent className="min-w-0">
        <ItemTitle>
          <span className="whitespace-pre-wrap">{lookup.text}</span>
          {lookup.mode === 'passage' && <Badge variant="secondary">{t('lookup.passage')}</Badge>}
          {lookup.hidden && <Badge variant="outline">{t('lookup.hidden')}</Badge>}
        </ItemTitle>
        {lookup.context.sentence !== '' && <ItemDescription className="line-clamp-none whitespace-pre-wrap">{lookup.context.sentence}</ItemDescription>}
        {answer !== null
          ? <p className="whitespace-pre-wrap">{answer}</p>
          : <p className="text-muted-foreground">{lookup.aiError === null ? t('lookup.noAnswer') : t('lookup.noAnswerBecause', { error: lookup.aiError })}</p>}
        {sections.map((section) => (
          <p key={section.key} className="whitespace-pre-wrap text-muted-foreground"><span className="font-medium">{section.label}:</span> {section.text}</p>
        ))}
        <p className="flex min-w-0 gap-2 text-xs text-muted-foreground">
          <span className="shrink-0">{date(lookup.capturedAt)}</span>
          <PageLink page={lookup.page} />
        </p>
      </ItemContent>
      <ItemActions>{action}</ItemActions>
    </Item>
  );
}

export function PagedFooter({ list, empty }: { list: Paged<unknown>; empty: string }) {
  const t = useT();
  if (list.error !== null) {
    return (
      <div className="flex flex-col items-start gap-2">
        <ErrorNote code={list.error} />
        <Button variant="outline" data-meng-retry onClick={list.items.length === 0 ? list.reload : list.more}>{t('action.retry')}</Button>
      </div>
    );
  }
  if (list.loading) return <div className="flex justify-center p-4"><Spinner /></div>;
  if (list.items.length === 0) {
    return <Empty><EmptyHeader><EmptyTitle>{t('list.empty')}</EmptyTitle><EmptyDescription>{empty}</EmptyDescription></EmptyHeader></Empty>;
  }
  if (list.next === null) return null;
  return <Button variant="outline" data-meng-more onClick={list.more}>{t('list.more')}</Button>;
}
