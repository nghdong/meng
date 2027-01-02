import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { onComeBack } from '../src/lib/come-back.ts';

const page = (visibilityState: string) => Object.assign(new EventTarget(), { visibilityState });
const real = { document: globalThis.document, window: globalThis.window };
afterEach(() => {
  mock.timers.reset();
  Object.assign(globalThis, real);
});

test('coming back from another tab or from another window calls once, and leaving calls nothing', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const [document, window] = [page('visible'), new EventTarget()];
  Object.assign(globalThis, { document, window });
  let calls = 0;
  const stop = onComeBack(() => { calls++; });
  const settled = (): number => { mock.timers.tick(1_000); return calls; };

  window.dispatchEvent(new Event('focus'));
  assert.equal(settled(), 1, 'a window beside this one was left: this page was visible all along');
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(settled(), 1, 'leaving');
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
  assert.equal(settled(), 2, 'a tab and its window at once');
  window.dispatchEvent(new Event('focus'));
  stop();
  window.dispatchEvent(new Event('focus'));
  assert.equal(settled(), 2, 'stopped');
});
