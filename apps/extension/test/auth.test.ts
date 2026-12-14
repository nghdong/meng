import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorText, translator } from '@meng/ui/i18n';
import { SIGN_IN_STEP, chromeAuth } from '../src/background/drivers.ts';
import { mengErrorOf } from '../src/background/hub.ts';

const withFlow = async (flow: (details: { url: string }) => Promise<string | undefined>, run: (steps: unknown[]) => Promise<void>) => {
  const held = (globalThis as { chrome?: unknown }).chrome;
  const steps: unknown[] = [];
  (globalThis as { chrome?: unknown }).chrome = {
    identity: { getRedirectURL: () => 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/', launchWebAuthFlow: flow },
    runtime: { id: 'pbkcmiabcdefghijklmnopabcdedfoe' },
    storage: { session: { set: async (items: Record<string, { step: string }>) => { steps.push(items[SIGN_IN_STEP]?.step); } } },
  };
  try { await run(steps); } finally { (globalThis as { chrome?: unknown }).chrome = held; }
};
const AUTHORIZE = 'https://meng.test/oauth/authorize?client=extension';
const failure = async (back: () => Promise<string | undefined>, up = false) => {
  let thrown: unknown;
  await withFlow(back, async () => { thrown = await chromeAuth(async () => 'vi', async () => up).authorize(AUTHORIZE).catch((error: unknown) => error); });
  return mengErrorOf(thrown);
};

test('each way the sign-in window ends has its own code, and none is internal', async () => {
  assert.equal((await failure(() => Promise.reject(new Error('The user did not approve access.')))).code, 'sign_in_cancelled');
  assert.equal((await failure(() => Promise.resolve('https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/?error=access_denied'))).code, 'sign_in_cancelled');
  assert.equal((await failure(() => Promise.reject(new Error('Authorization page could not be loaded.')))).code, 'offline');
  assert.equal((await failure(() => Promise.reject(new Error('Authorization page could not be loaded.')), true)).code, 'sign_in_cancelled', 'closed while the page moved on, and the server answers');
  assert.deepEqual(await failure(() => Promise.resolve('https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/?error=extension_not_allowed')), {
    code: 'extension_not_allowed', message: 'the sign-in window closed without a code: extension_not_allowed', detail: { extensionId: 'pbkcmiabcdefghijklmnopabcdedfoe' },
  });
  assert.equal((await failure(() => Promise.reject(new Error('Something else.')))).code, 'sign_in_failed');
});

test('the window asks for Meng pages in the interface language, and the step moves from google to connecting', async () => {
  let opened = '';
  await withFlow(async ({ url }) => { opened = url; return 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/?code=abc'; }, async (steps) => {
    assert.deepEqual(await chromeAuth(async () => 'en').authorize(AUTHORIZE), { code: 'abc' });
    assert.deepEqual(steps, ['google', 'connecting']);
  });
  const url = new URL(opened);
  assert.deepEqual([url.searchParams.get('ui'), url.searchParams.get('redirect_uri')], ['en', 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/']);
});

test('every sign-in code reads as its own sentence in both languages', () => {
  for (const locale of ['vi', 'en'] as const) {
    const t = translator(locale);
    const texts = ['sign_in_failed', 'sign_in_cancelled', 'extension_not_allowed'].map((code) => errorText(t, code));
    assert.equal(new Set(texts).size, 3);
    for (const text of texts) assert.doesNotMatch(text, /sign_in|extension_not/);
  }
});
