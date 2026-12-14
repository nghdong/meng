import type { IdentityProvider } from '@meng/server';

export function fakeGoogle(): IdentityProvider {
  return {
    authorizeUrl: ({ state, redirectUri, loginHint }) => `${redirectUri}?${new URLSearchParams({ state, code: loginHint ?? 'tester' })}`,
    identify: async ({ code }) => ({ identity: { provider: 'google', subject: code }, email: `${code}@example.test` }),
  };
}
