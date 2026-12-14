const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The dev server signs anyone in through the fake Google, so it must never answer on a public address or in a production environment.
 *  Throws when `NODE_ENV` is `production` or when `publicUrl` is not a loopback origin. */
export function refuseOutsideDev(env: Record<string, string | undefined>, publicUrl: string): void {
  if (env.NODE_ENV === 'production') throw new Error('the dev server signs anyone in with a fake Google; it refuses to run with NODE_ENV=production');
  const { hostname } = new URL(publicUrl);
  if (!LOOPBACK.has(hostname)) throw new Error(`the dev server signs anyone in with a fake Google; MENG_PUBLIC_URL must be localhost, got ${publicUrl}`);
}
