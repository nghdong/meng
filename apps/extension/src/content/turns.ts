/** Work that stops at each `yield`, where the page may have its turn. */
export type Steps<T = void, Y = undefined> = Generator<Y, T, void>;
/** Does all of it in one go. */
export function finish<T>(steps: Steps<T, unknown>): T {
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}
/** How long Meng works on the page before it lets the page run. */
export const TURN_MS = 8;
/** The longest a page that is never idle keeps Meng waiting for its next turn. */
export const WAIT_MS = 100;
/** Runs `run` once the page has nothing else to do, or after `WAIT_MS`. Unlike `requestIdleCallback`, it does not wait for the next frame, and runs as soon in
 *  a tab that is not on show. */
export function nextTurn(run: () => void): void {
  let waits = true;
  const once = (): void => {
    if (!waits) return;
    waits = false;
    clearTimeout(timer);
    run();
  };
  const timer = setTimeout(once, WAIT_MS);
  void scheduler.postTask(once, { priority: 'background' });
}
