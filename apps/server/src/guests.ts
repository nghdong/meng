import type { Clock, GuestAllowance } from '@meng/core';
import { dayOf } from '@meng/core/billing';

/** An IPv6 /48 is often a single site, which can hand itself any /64 inside it. */
const WIDE = 1.5;

/** Holds the guests behind one address to `percent` of the units of the day that other networks have not used. So a class has plenty on a quiet day, and the
 *  more the pool is used, the less each network may take of what is left for newcomers. It makes the pool slow to drain, not impossible: someone with enough
 *  networks still drains it. The counts live in memory: no address is ever written down, and a
 *  restart forgets them. Only a lookup that goes to the AI adds to them, so the pool of the day bounds how many addresses there are. */
export function guestNetworks(clock: Clock, percent: number): (address: string) => GuestAllowance {
  let day = '';
  let used = new Map<string, number>();
  const today = (): Map<string, number> => {
    const now = dayOf(clock.now());
    if (day !== now) {
      day = now;
      used = new Map();
    }
    return used;
  };
  return (address) => {
    const shares: Array<[string, number]> = [[address, percent]];
    if (address.endsWith('::/64')) shares.push([`${address.split(':', 3).join(':')}::/48`, Math.min(100, percent * WIDE)]);
    return {
      fits: (units, left) => shares.every(([key, share]) => {
        const own = today().get(key) ?? 0;
        return (own + units) * 100 <= (own + left) * share;
      }),
      add(units, of) {
        const counts = today();
        if (of !== day) return;
        for (const [key] of shares) {
          const own = (counts.get(key) ?? 0) + units;
          if (own > 0) counts.set(key, own);
          else counts.delete(key);
        }
      },
    };
  };
}
