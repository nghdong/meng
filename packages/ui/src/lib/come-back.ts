/** Coming back to a tab and its window at once is two events. */
const SETTLE_MS = 120;
/** Calls `run` when the reader comes back to this page, from another tab or from another window: a page in a window beside the other one was never hidden,
 *  so its `visibilitychange` never comes. Returns what stops it. */
export function onComeBack(run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const back = () => {
    clearTimeout(timer);
    if (document.visibilityState === 'visible') timer = setTimeout(run, SETTLE_MS);
  };
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', back);
    window.removeEventListener('focus', back);
  };
}
