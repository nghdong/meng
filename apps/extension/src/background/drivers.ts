import type { AuthDriver, DeviceSecrets, PrefsDriver } from '@meng/client/extension';
import type { MengError, RemoteConfig } from '@meng/domain';
import { KEYS, readByokKey, readConfig, readDevicePrefs, readSecrets } from '../storage.ts';

/** Where the sign-in stands while the window is open: `google` from the moment it opens, `connecting` once Google has given a code.
 *  Kept in `chrome.storage.session`, so an extension page can follow a sign-in it did not start. `at` tells a fresh step from a stale one. */
export interface SignInStep { step: 'google' | 'connecting'; at: number }
export const SIGN_IN_STEP = KEYS.signInStep;
/** Codes of a sign-in that failed before the token exchange. They are the extension's own, so they are not in `ERRORS`; readers already take an unknown code.
 *  `sign_in_cancelled`: the user closed the window or declined at Google, which is no fault. `extension_not_allowed`: the server's `MENG_EXTENSION_IDS` lacks this id. */
export const SIGN_IN_CODES = { cancelled: 'sign_in_cancelled', notAllowed: 'extension_not_allowed', failed: 'sign_in_failed' } as const;

/** `locale`: the interface language, which the server's pages around Google's own page speak.
 *  `reachable`: whether the server answers, asked when Chrome says the page could not load, since closing the window while it moves to the next page reads the same. */
export function chromeAuth(locale: () => Promise<string> = async () => 'vi', reachable: (origin: string) => Promise<boolean> = serverAnswers): AuthDriver {
  let tail: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task);
    tail = run.catch(() => {});
    return run;
  };
  const put = (secrets: DeviceSecrets): Promise<void> => chrome.storage.local.set({ [KEYS.secrets]: secrets });
  const step = (next: SignInStep['step']): Promise<void> =>
    Promise.resolve(chrome.storage?.session?.set({ [SIGN_IN_STEP]: { step: next, at: Date.now() } satisfies SignInStep })).catch(() => {});
  return {
    async authorize(url) {
      const opened = new URL(url);
      opened.searchParams.set('redirect_uri', chrome.identity.getRedirectURL());
      opened.searchParams.set('ui', await locale().catch(() => 'vi'));
      await step('google');
      const back = await chrome.identity.launchWebAuthFlow({ url: opened.toString(), interactive: true }).catch(async (error: unknown) => {
        const failed = windowFailed(error instanceof Error ? error.message : String(error));
        throw failed.code === 'offline' && await reachable(opened.origin).catch(() => false) ? { code: SIGN_IN_CODES.cancelled, message: failed.message } satisfies MengError : failed;
      });
      const code = back === undefined ? null : new URL(back).searchParams.get('code');
      if (code === null) throw closedWithout(back === undefined ? null : new URL(back).searchParams.get('error'));
      await step('connecting');
      return { code };
    },
    secrets: {
      read: () => inTurn(readSecrets),
      write: (patch) => inTurn(async () => put({ ...(await readSecrets()), ...patch })),
      clearGrant: (grant) => inTurn(async () => {
        const held = await readSecrets();
        if (held.grant?.id === grant) await put({ ...held, grant: null });
      }),
    },
  };
}

const serverAnswers = async (origin: string): Promise<boolean> => (await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(4000) })).ok;

/** Chrome rejects `launchWebAuthFlow` with "The user did not approve access." when the user closes the window, and with
 *  "Authorization page could not be loaded." when the server cannot be reached. Neither is a server fault, so neither is `internal`. */
export function windowFailed(message: string): MengError {
  if (/did not approve/i.test(message)) return { code: SIGN_IN_CODES.cancelled, message };
  if (/could not be loaded/i.test(message)) return { code: 'offline', message: `sign-in failed: ${message}` };
  return { code: SIGN_IN_CODES.failed, message };
}
/** The window came back with no code. `extension_not_allowed` names the id, so a self-hoster can add it to `MENG_EXTENSION_IDS`. */
export function closedWithout(error: string | null): MengError {
  const message = `the sign-in window closed without a code: ${error ?? 'no error'}`;
  if (error === SIGN_IN_CODES.notAllowed) return { code: SIGN_IN_CODES.notAllowed, message, detail: { extensionId: chrome.runtime?.id ?? '' } };
  if (error === 'access_denied') return { code: SIGN_IN_CODES.cancelled, message };
  return { code: SIGN_IN_CODES.failed, message };
}

export function chromePrefs(): PrefsDriver {
  return {
    read: readDevicePrefs,
    byokKey: readByokKey,
    config: {
      read: readConfig,
      write: (config: RemoteConfig | null) => (config === null ? chrome.storage.local.remove(KEYS.config) : chrome.storage.local.set({ [KEYS.config]: config })),
    },
  };
}
