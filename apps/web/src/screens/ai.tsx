import { useState } from 'react';
import { Button } from '@meng/ui/components/button';
import { Input } from '@meng/ui/components/input';
import { hrefOf } from '../route.ts';
import { useT } from '../locale.tsx';

/** The address an AI client adds as a connector, and how to add it. The connected AIs themselves are listed with the other sessions. */
export function AiScreen() {
  const t = useT();
  const address = `${window.location.origin}/mcp`;
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(address).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <section data-meng-screen="ai" className="flex flex-col gap-4">
      <h1 className="text-xl font-extrabold">{t('ai.title')}</h1>
      <p className="text-muted-foreground">{t('ai.intro')}</p>
      <div className="flex flex-col gap-2">
        <label htmlFor="meng-mcp-url" className="text-sm font-semibold">{t('ai.url')}</label>
        <div className="flex gap-2">
          <Input id="meng-mcp-url" readOnly value={address} onFocus={(event) => event.currentTarget.select()} data-meng-mcp-url />
          <Button onClick={copy} data-meng-copy>{copied ? t('ai.copied') : t('ai.copy')}</Button>
        </div>
      </div>
      <ol className="flex list-decimal flex-col gap-2 pl-5">
        <li>{t('ai.claude')}</li>
        <li>{t('ai.chatgpt')}</li>
        <li>{t('ai.consent')}</li>
      </ol>
      <p className="text-sm text-muted-foreground">{t('ai.sees')}</p>
      <p className="text-sm"><a className="underline" href={hrefOf({ screen: 'sessions' })}>{t('ai.manage')}</a></p>
    </section>
  );
}
