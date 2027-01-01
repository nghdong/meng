import type { KeySealer, SealedFor } from '@meng/core/held';

const KMS_URL = 'https://cloudkms.googleapis.com/v1';
export const TOKEN_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const KMS_MS = 5_000;
/** A token this close to its end is not used for one more call. */
const TOKEN_SPARE_MS = 60_000;

export const KMS_KEY_NAME = /^projects\/[^/\s]+\/locations\/[^/\s]+\/keyRings\/[^/\s]+\/cryptoKeys\/[^/\s]+$/;

/** Seals with a key that lives in Google Cloud KMS, signed in as the service account of the VM. The server never holds that key, so a copy of the data file
 *  opens nothing by itself. The owner and the vendor are authenticated with the ciphertext, so one moved to another account does not open. */
export function kmsSealer(keyName: string, transport: typeof fetch = fetch): KeySealer {
  let token: { value: string; until: number } | null = null;
  async function accessToken(signal: AbortSignal): Promise<string> {
    if (token !== null && Date.now() < token.until) return token.value;
    const answer = await transport(TOKEN_URL, { signal, redirect: 'error', headers: { 'metadata-flavor': 'Google' } });
    if (!answer.ok) throw new Error(`the metadata server answered ${answer.status}`);
    const { access_token: value, expires_in: seconds } = await jsonOf(answer, 'the metadata server') as { access_token: string; expires_in: number };
    token = { value, until: Date.now() + seconds * 1000 - TOKEN_SPARE_MS };
    return value;
  }
  async function call(verb: 'encrypt' | 'decrypt', body: Record<string, string>): Promise<Record<string, unknown>> {
    const signal = AbortSignal.timeout(KMS_MS);
    const answer = await transport(`${KMS_URL}/${keyName}:${verb}`, {
      method: 'POST', signal, redirect: 'error', headers: { authorization: `Bearer ${await accessToken(signal)}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    if (answer.status === 401) token = null;
    if (!answer.ok) throw new Error(`Cloud KMS ${verb} answered ${answer.status}`);
    return await jsonOf(answer, `Cloud KMS ${verb}`);
  }
  /** The answer's text stays out of every error, which goes to the log: a parser may quote what it could not read. */
  async function jsonOf(answer: Response, from: string): Promise<Record<string, unknown>> {
    try {
      return await answer.json() as Record<string, unknown>;
    } catch {
      throw new Error(`${from} answered something other than JSON`);
    }
  }
  const textOf = (answer: Record<string, unknown>, field: string): string => {
    const value = answer[field];
    if (typeof value !== 'string') throw new Error(`Cloud KMS answered without ${field}`);
    return value;
  };
  return {
    async seal(secret, owner) {
      const answer = await call('encrypt', { plaintext: Buffer.from(secret).toString('base64'), additionalAuthenticatedData: sealedForBytes(owner).toString('base64') });
      return Buffer.from(textOf(answer, 'ciphertext'), 'base64');
    },
    async open(sealed, owner) {
      const answer = await call('decrypt', { ciphertext: Buffer.from(sealed).toString('base64'), additionalAuthenticatedData: sealedForBytes(owner).toString('base64') });
      return Buffer.from(textOf(answer, 'plaintext'), 'base64').toString('utf8');
    },
  };
}
/** Stored ciphertexts open only with these exact bytes. */
export const sealedForBytes = ({ user, provider }: SealedFor): Buffer => Buffer.from(`meng held key 1\n${user}\n${provider}`);
