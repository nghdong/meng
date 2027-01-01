import type { ReactNode } from 'react';
import type { Locale, Translate } from '@meng/ui/i18n';
import { cn } from '@meng/ui/lib/utils';

const NUMBER_LOCALES: Record<Locale, string> = { vi: 'vi-VN', en: 'en-US' };
export const numberOf = (t: Translate, n: number): string => n.toLocaleString(NUMBER_LOCALES[t.locale]);
export const timeOf = (t: Translate, at: number): string => new Date(at).toLocaleTimeString(t.locale === 'vi' ? 'vi-VN' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
/** An amount Meng counted in micro USD. `cents`: with both decimals, for a sum that goes down as the person looks words up. */
export const usdOf = (t: Translate, micro: number, cents = false): string =>
  t('web.held.cap.usd', { amount: (micro / 1_000_000).toLocaleString(NUMBER_LOCALES[t.locale], { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 }) });

export const Count = ({ n }: { n: number }) => <span className="grid size-5 shrink-0 place-items-center rounded-md border border-hair bg-well text-[11px] font-medium text-ink-soft tabular-nums">{n}</span>;
/** What is left of a day's lookups or of a month's money: the number, what it is out of, and the bar, red when little is left. */
export function Left({ n, max, value, of, label }: { n: number; max: number; value: string; of: string; label: string }) {
  const share = max <= 0 ? 0 : Math.max(0, Math.min(1, n / max));
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-2" data-meng-left={n}>
        <span className="text-4xl leading-9 font-semibold tracking-[-0.02em] tabular-nums">{value}</span>
        <span className="text-sm font-medium text-ink-soft">{of}</span>
      </div>
      <div role="img" aria-label={label} className="h-1.5 overflow-hidden rounded-full bg-sunk">
        <span className={cn('block h-full rounded-full', max > 0 && share < 0.05 ? 'bg-red' : 'bg-amber')} style={{ width: `${Math.round(share * 100)}%` }} />
      </div>
    </>
  );
}

export const ROW_BUTTON = 'flex w-full items-center gap-3 px-3.5 py-2.5 text-left outline-none hover:bg-cream focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset';
export const RowIcon = ({ open = false, children }: { open?: boolean; children: ReactNode }) => (
  <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg border [&_svg]:size-4', open ? 'border-yellow bg-yellow text-on-yellow' : 'border-hair bg-well text-ink-soft')}>{children}</span>
);
export const RowText = ({ title, sub }: { title: string; sub: ReactNode }) => (
  <span className="min-w-0 flex-1">
    <span className="block text-sm leading-5 font-medium">{title}</span>
    <span className="block text-[13px] leading-[18px] text-ink-soft">{sub}</span>
  </span>
);
