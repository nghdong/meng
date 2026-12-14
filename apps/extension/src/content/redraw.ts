export const QUIET_MS = 500;
export const LIMIT_MS = 3000;

export function createPacer(run: () => void, hidden: () => boolean): { changed(): void; shown(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let since = 0;
  let missed = false;
  const fire = (): void => {
    timer = null;
    if (hidden()) missed = true;
    else run();
  };
  const changed = (): void => {
    if (hidden()) {
      missed = true;
      return;
    }
    const now = Date.now();
    if (timer === null) since = now;
    else clearTimeout(timer);
    timer = setTimeout(fire, Math.min(QUIET_MS, Math.max(0, since + LIMIT_MS - now)));
  };
  return {
    changed,
    shown() {
      if (!missed) return;
      missed = false;
      changed();
    },
  };
}
