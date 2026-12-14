import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportImageTypeOf } from '../src/index.ts';

const bytes = (...values: number[]): Uint8Array => new Uint8Array([...values, ...new Array(16).fill(0)]);

test('an image type comes from its first bytes, whatever its name says', () => {
  assert.equal(reportImageTypeOf(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), 'image/png');
  assert.equal(reportImageTypeOf(bytes(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg');
  assert.equal(reportImageTypeOf(bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61)), 'image/gif');
  assert.equal(reportImageTypeOf(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50)), 'image/webp');
  assert.equal(reportImageTypeOf(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45)), null, 'a WAV file is RIFF too');
  assert.equal(reportImageTypeOf(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(reportImageTypeOf(new Uint8Array()), null);
});
