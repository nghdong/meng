import { createContext, useContext } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button } from '@meng/ui/components/button';
import { useT } from '../locale.tsx';

/**
 * Whether the admin page shows emails in full. The page starts with them hidden, so an owner who shows the page to others
 * leaks no address, and every load starts hidden again. Outside the admin page nothing provides it, so emails stay hidden.
 */
export const EmailsShown = createContext(false);

/** `nguyen@gmail.com` → `n***@g***.com`: the first letter of each part and the last label, enough to tell rows apart, not to name anyone. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 0) return `${first(email)}***`;
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  return `${first(email.slice(0, at))}***@${dot <= 0 ? '***' : `${first(domain)}***${domain.slice(dot)}`}`;
}
const first = (text: string): string => Array.from(text)[0] ?? '';

/** An email as the admin page shows it: in full only once the owner asked. */
export function useEmail(): (email: string) => string {
  const shown = useContext(EmailsShown);
  return shown ? (email) => email : maskEmail;
}

export function EmailsToggle({ shown, onChange }: { shown: boolean; onChange: (shown: boolean) => void }) {
  const t = useT();
  return (
    <Button variant="ghost" size="sm" aria-pressed={shown} onClick={() => onChange(!shown)} data-meng-emails={shown ? 'shown' : 'hidden'}>
      {shown ? <EyeOff /> : <Eye />}{t(shown ? 'admin.emails.hide' : 'admin.emails.show')}
    </Button>
  );
}
