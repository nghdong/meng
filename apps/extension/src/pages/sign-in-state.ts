/** Where one sign-in started on an extension page stands, and the pace at which its card moves on. No React here, so tests can read it. */

/** Where one sign-in started on this page stands. `confirm` before anything opens, when the account would keep fewer lookups than the
 *  device holds. `opening` until Chrome shows the window, `google` while the user picks an account,
 *  `connecting` from Google's yes to the end of the first sync. */
export type SignIn =
  | { kind: 'idle' }
  | { kind: 'confirm'; brought: number; kept: number }
  | { kind: 'opening' | 'google' | 'connecting'; since: number; brought: number }
  | { kind: 'done'; email: string | null; brought: number; kept?: number }
  | { kind: 'refused'; email: string | null }
  | { kind: 'failed'; code: string; extensionId: string | null };

/** How many of a guest's lookups on this device an account that keeps only `kept` would erase at sign-in. 0 when nothing is lost. */
export function lostAtSignIn(session: 'none' | 'active' | 'expired', drafts: number, kept: number | undefined): number {
  return session === 'none' && kept !== undefined && kept > 0 && drafts > kept ? drafts - kept : 0;
}

export const signingIn = (state: SignIn): state is Extract<SignIn, { since: number }> => state.kind === 'opening' || state.kind === 'google' || state.kind === 'connecting';

/** The card never moves on faster than a reader can follow: each waiting step shows at least `STEP_MS`, and the last one, bringing the
 *  words up, `BRING_MS` with a bar that fills. The work itself does not wait; only the card catches up. An error shows at once. */
export const STEP_MS = 600;
export const BRING_MS = 1_400;
const ORDER = ['opening', 'google', 'connecting', 'done'] as const;

/** What the card shows next while `real` is where the sign-in truly is, `shown` what the card shows since `since`.
 *  `wait`: how long to keep showing `shown` first. The card walks the steps in order, so a sign-in that ends in one second still
 *  passes through every step. */
export function pace(shown: SignIn, since: number, real: SignIn, now: number): { next: SignIn; wait: number } {
  const from = ORDER.indexOf(shown.kind as typeof ORDER[number]);
  const to = ORDER.indexOf(real.kind as typeof ORDER[number]);
  if (from === -1 || to === -1 || from === to || from > to) return { next: real, wait: 0 };
  const wait = Math.max(0, since + (shown.kind === 'connecting' ? BRING_MS : STEP_MS) - now);
  const step = ORDER[from + 1];
  if (step === 'done' || step === real.kind) return { next: real, wait };
  return { next: { kind: step, since: now + wait, brought: 'brought' in real ? real.brought : 0 }, wait };
}
