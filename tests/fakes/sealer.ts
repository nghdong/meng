import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { KeySealer } from '@meng/core/held';
import { sealedForBytes } from '@meng/server';

/** Seals with a key written here, so it protects nothing: for tests and the dev server only. It refuses a ciphertext of another owner, as Cloud KMS does. */
const KEY = Buffer.alloc(32, 'a key of the fake sealer');
export const FAKE_KMS_KEY = 'projects/fake/locations/local/keyRings/dev/cryptoKeys/held-keys';
export function fakeSealer(): KeySealer {
  return {
    async seal(secret, owner) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', KEY, iv).setAAD(sealedForBytes(owner));
      const text = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), text]);
    },
    async open(sealed, owner) {
      const bytes = Buffer.from(sealed);
      const decipher = createDecipheriv('aes-256-gcm', KEY, bytes.subarray(0, 12)).setAAD(sealedForBytes(owner)).setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}
