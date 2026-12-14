import type { AuthDriver, DeviceSecrets } from '@meng/client/extension';

export const FAKE_REDIRECT = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/';

export function fakeAuthDriver(options: { fetch: typeof fetch; as?: string; held?: DeviceSecrets; whileOpen?: (url: string) => Promise<void> }): AuthDriver & {
  held: DeviceSecrets; as: string; windows: string[]; whileOpen: ((url: string) => Promise<void>) | null;
} {
  const driver = {
    held: options.held ?? { origin: '', grant: null, guestToken: null },
    as: options.as ?? 'tester',
    windows: [] as string[],
    whileOpen: options.whileOpen ?? null,
    async authorize(url: string): Promise<{ code: string }> {
      const opened = new URL(url);
      opened.searchParams.set('redirect_uri', FAKE_REDIRECT);
      opened.searchParams.set('login_hint', driver.as);
      driver.windows.push(opened.toString());
      await driver.whileOpen?.(opened.toString());
      let at = opened.toString();
      for (let hops = 0; hops < 5; hops++) {
        if (at.startsWith(FAKE_REDIRECT)) {
          const code = new URL(at).searchParams.get('code');
          if (code === null) throw new Error(`the sign-in window closed without a code: ${new URL(at).searchParams.get('error') ?? 'no error'}`);
          return { code };
        }
        const response = await options.fetch(at, { redirect: 'manual' });
        const next = response.headers.get('location');
        if (response.status !== 302 || next === null) throw new Error(`the sign-in window stopped at ${response.status}: ${await response.text()}`);
        at = new URL(next, at).toString();
      }
      throw new Error('the sign-in window redirected too many times');
    },
    secrets: {
      read: async (): Promise<DeviceSecrets> => ({ ...driver.held }),
      write: async (patch: Partial<DeviceSecrets>): Promise<void> => { Object.assign(driver.held, patch); },
      clearGrant: async (grant: string): Promise<void> => { if (driver.held.grant?.id === grant) driver.held.grant = null; },
    },
  };
  return driver;
}
