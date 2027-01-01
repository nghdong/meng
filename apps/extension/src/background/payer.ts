import type { GroupStatus, HeldKeyView } from '@meng/domain';
import { GROUP_FEATURE, HELD_KEY_FEATURE } from '@meng/domain';
import type { MessageKey, Translate } from '@meng/ui/i18n';
import type { PayerNote } from '../protocol.ts';

/** The payers Meng's server chooses between, in the order it tries them: the account's own key at Meng, the key of its group, Meng's lookups. */
const ORDER = ['held_key', 'group_key', 'personal_quota'] as const;
type ServerPayer = (typeof ORDER)[number];
const isServerPayer = (value: unknown): value is ServerPayer => (ORDER as readonly unknown[]).includes(value);

/** How the account's own AI at Meng and its group stood at `at`: only what the texts need, and no name of a person. `lead`: the account leads the group, so the
 *  group's key is its own. `spent`: the group has no lookups left today, for this member or for everyone. */
export interface PayerStatus {
  at: number;
  held: { state: string; pausedBy: string | null } | null;
  group: { name: string; lead: boolean; uses: boolean; state: string; spent: boolean } | null;
}
/** Kept in `chrome.storage.local` for the account signed in. `last`: who paid for its last lookup, by the server's choice. */
export interface PayerState { user: string; last: ServerPayer | null; status: PayerStatus | null }
export const payerStateOf = (stored: unknown): PayerState | null => {
  if (typeof stored !== 'object' || stored === null) return null;
  const { user, last, status } = stored as Partial<Record<keyof PayerState, unknown>>;
  if (typeof user !== 'string') return null;
  return { user, last: isServerPayer(last) ? last : null, status: typeof status === 'object' && status !== null ? status as PayerStatus : null };
};

export const statusOf = (held: HeldKeyView | null, group: GroupStatus | null, at: number): PayerStatus => {
  const joined = group?.joined ?? null;
  const led = group?.led ?? null;
  return {
    at,
    held: held === null ? null : { state: held.state, pausedBy: held.pausedBy },
    group: joined !== null ? { name: joined.name, lead: false, uses: joined.uses, state: joined.state, spent: joined.spentToday || joined.usedToday >= joined.perDay }
      : led !== null ? { name: led.name, lead: true, uses: false, state: led.state, spent: false } : null,
  };
};

/** Why the server left `from` for a payer after it. 'chosen': the person did it, or the group is gone, so the card says nothing: a person taken out of a group
 *  reads it on the options page. 'passing': nothing explains it, such as a vendor too busy for one lookup, so the next lookup may well be back. */
export function whyLeft(from: ServerPayer, { held, group }: PayerStatus): MessageKey | 'chosen' | 'passing' {
  if (from === 'held_key') {
    if (held === null) return 'chosen';
    switch (held.state) {
      case 'ready': return 'passing';
      case 'paused': return held.pausedBy === 'owner' ? 'chosen' : 'payer.why.ownPaused';
      case 'stopped': return 'payer.why.ownPaused';
      case 'capped': return 'payer.why.ownCapped';
      case 'day_full': return 'payer.why.ownDayFull';
      default: return 'payer.why.ownResting';
    }
  }
  if (from !== 'group_key') return 'passing';
  if (group === null || group.lead || !group.uses) return 'chosen';
  if (group.state === 'paused') return 'payer.why.groupPaused';
  if (group.state !== 'ready') return 'payer.why.groupResting';
  return group.spent ? 'payer.why.groupSpent' : 'passing';
}

/** How long a status read serves the tooltip: the name of a group may be another group's by then. Most accounts have neither a key nor a group. */
const FRESH_MS = { some: 3_600_000, none: 86_400_000 } as const;
const fresh = (status: PayerStatus, now: number): boolean => now - status.at < (status.held === null && status.group === null ? FRESH_MS.none : FRESH_MS.some);
/** Whether the status can be true while `payer` pays. */
const fits = (status: PayerStatus, payer: ServerPayer): boolean => {
  if (payer === 'held_key') return status.held !== null;
  return payer !== 'group_key' || (status.group !== null && !status.group.lead);
};

export interface PayerPort {
  /** A lookup was answered and `payer` paid for it. */
  paid(payer: string): Promise<PayerNote>;
  /** Every key on this device failed: what would pay if the person goes on without them. */
  next(): Promise<PayerNote>;
  forget(): Promise<void>;
}
export interface PayerDeps {
  /** The account signed in, or null. */
  user(): Promise<string | null>;
  features(): Promise<readonly string[]>;
  held(): Promise<HeldKeyView | null>;
  group(): Promise<GroupStatus>;
  read(): Promise<PayerState | null>;
  write(state: PayerState | null): Promise<void>;
  translate(): Promise<Translate>;
  now?: () => number;
}

export const NO_PAYER: PayerNote = { type: 'payer', who: null, notice: null, next: null };
const note = (said: Partial<PayerNote> = {}): PayerNote => ({ ...NO_PAYER, ...said });

export function createPayer(deps: PayerDeps): PayerPort {
  const now = deps.now ?? Date.now;
  /** One question at a time, so two tabs never both say that the payer changed. */
  let tail: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const run = tail.then(work);
    tail = run.catch(() => {});
    return run;
  };
  /** Null when the server could not say. A server without these features holds no key and no group. */
  const readStatus = async (): Promise<PayerStatus | null> => {
    try {
      const features = await deps.features();
      const [held, group] = await Promise.all([features.includes(HELD_KEY_FEATURE) ? deps.held() : null, features.includes(GROUP_FEATURE) ? deps.group() : null]);
      return statusOf(held, group, now());
    } catch {
      return null;
    }
  };
  return {
    paid: (payer) => inTurn(async () => {
      if (payer === 'byok') return note({ who: (await deps.translate())('payer.who.own') });
      const user = await deps.user();
      if (!isServerPayer(payer) || user === null) return note();
      const stored = await deps.read();
      const before: PayerState = stored?.user === user ? stored : { user, last: null, status: null };
      const worse = before.last !== null && ORDER.indexOf(payer) > ORDER.indexOf(before.last);
      const kept = before.status !== null && fresh(before.status, now()) && fits(before.status, payer) ? before.status : null;
      const read = worse || kept === null ? await readStatus() : kept;
      const why = !worse ? null : read === null ? 'passing' : whyLeft(before.last!, read);
      const status = read ?? before.status;
      // A change nothing explains is asked about again at the next lookup, so the last payer stays as it was.
      await deps.write({ user, last: why === 'passing' ? before.last : payer, status });
      const t = await deps.translate();
      const name = status?.group?.lead === false ? status.group.name : null;
      const who = payer === 'held_key' ? t('payer.who.own')
        : payer === 'group_key' ? (name === null ? t('payer.who.someGroup') : t('payer.who.group', { name }))
        : status === null || (status.held === null && status.group === null) ? null : t('payer.who.meng');
      const notice = why === null || why === 'chosen' || why === 'passing' ? null : t(payer === 'group_key' ? 'payer.now.group' : 'payer.now.meng', { why: t(why) });
      return note({ who, notice });
    }),
    next: () => inTurn(async () => {
      const user = await deps.user();
      const status = user === null ? null : await readStatus();
      if (user === null || status === null) return note();
      const stored = await deps.read();
      await deps.write({ user, last: stored?.user === user ? stored.last : null, status });
      const { held, group } = status;
      const t = await deps.translate();
      if (held?.state === 'ready') return note({ next: t('payer.use.own') });
      return note({ next: group !== null && !group.lead && group.uses && group.state === 'ready' && !group.spent ? t('payer.use.group') : null });
    }),
    forget: () => inTurn(() => deps.write(null)),
  };
}
