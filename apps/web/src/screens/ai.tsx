import { useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Copy, ShieldCheck } from 'lucide-react';
import { Button } from '@meng/ui/components/button';
import { hrefOf } from '../route.ts';
import { useT } from '../locale.tsx';
import { Chevron, Lead, Reveal } from '../show.tsx';
import { SEGMENT } from '@meng/ui/lib/segment';

type Client = 'claude' | 'chatgpt';

/** The address an AI client adds as a connector, and how to add it, in three steps. Only the chosen AI's steps show.
 *  The connected AIs themselves are listed with the other sessions. */
export function AiScreen() {
  const t = useT();
  const address = `${window.location.origin}/mcp`;
  const [copied, setCopied] = useState(false);
  const [client, setClient] = useState<Client>('claude');
  const [sees, setSees] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(address).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <section data-meng-screen="ai" className="flex flex-col gap-6">
      <Lead title={t('web.ai.title')}>{t('ai.intro')}</Lead>
      <ol className="grid gap-0 overflow-hidden rounded-xl border border-hair bg-surface shadow-xs">
        <Step n={1} title={t('web.ai.step1')}>
          <div className="flex flex-wrap gap-2">
            <label htmlFor="meng-mcp-url" className="sr-only">{t('ai.url')}</label>
            <input id="meng-mcp-url" readOnly value={address} onFocus={(event) => event.currentTarget.select()} data-meng-mcp-url
              className="h-9 min-w-60 flex-1 rounded-lg border border-field-line bg-paper px-3 font-mono text-sm transition-[border-color,box-shadow] outline-none pointer-coarse:text-base focus-visible:border-ink focus-visible:ring-3 focus-visible:ring-halo" />
            <Button size="lg" onClick={copy} data-meng-copy>{copied ? <Check /> : <Copy />}{copied ? t('ai.copied') : t('ai.copy')}</Button>
          </div>
        </Step>
        <Step n={2} title={t('web.ai.step2')}>
          <div role="radiogroup" aria-label={t('web.ai.step2')} className={`${SEGMENT.group} w-fit`}>
            {(['claude', 'chatgpt'] as const).map((name) => (
              <button key={name} type="button" role="radio" aria-checked={client === name} onClick={() => setClient(name)} data-meng-ai-client={name}
                className={SEGMENT.item}>
                {name === 'claude' ? 'Claude' : 'ChatGPT'}
              </button>
            ))}
          </div>
          <p className="text-ink-soft" data-meng-ai-steps={client}>{t(client === 'claude' ? 'ai.claude' : 'ai.chatgpt')}</p>
        </Step>
        <Step n={3} title={t('web.ai.step3')}>
          <p className="text-ink-soft">{t('ai.consent')}</p>
        </Step>
      </ol>
      <div className="rounded-xl border border-hair bg-surface shadow-xs">
        <button type="button" aria-expanded={sees} onClick={() => setSees(!sees)} data-meng-ai-sees
          className="flex w-full cursor-pointer items-center gap-2 px-3.5 py-2.5 text-left text-sm font-medium text-ink-soft outline-none hover:text-ink focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-ink">
          <ShieldCheck size={16} className="text-jade" aria-hidden />
          <span className="flex-1">{t('web.ai.sees')}</span>
          <Chevron open={sees} />
        </button>
        <Reveal open={sees}>
          <p className="border-t border-hair-soft px-3.5 py-2.5 text-ink-soft">{t('ai.sees')}</p>
        </Reveal>
      </div>
      <p className="text-sm text-ink-soft">
        <a className="font-medium text-ink underline underline-offset-4 decoration-hair hover:decoration-ink" href={hrefOf({ screen: 'sessions' })} data-meng-ai-manage>{t('ai.manage')}</a>
      </p>
    </section>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[24px_1fr] gap-x-3 border-t border-hair-soft px-3.5 py-3.5 first:border-t-0">
      <span className="grid size-6 place-items-center rounded-md border border-hair bg-well text-xs font-medium text-ink-soft tabular-nums" aria-hidden>{n}</span>
      <div className="grid gap-2.5">
        <h2 className="text-sm leading-6 font-medium">{title}</h2>
        {children}
      </div>
    </li>
  );
}
