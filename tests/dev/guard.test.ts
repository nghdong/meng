import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refuseOutsideDev } from './guard.ts';

test('the dev server runs on a loopback origin outside production', () => {
  for (const url of ['http://localhost:8787', 'http://127.0.0.1:8787', 'http://[::1]:8787']) assert.doesNotThrow(() => refuseOutsideDev({}, url), url);
});

test('the dev server refuses a public origin', () => {
  for (const url of ['https://meng-app.nguyenhuydong.com', 'http://192.168.1.5:8787', 'http://localhost.example.org']) assert.throws(() => refuseOutsideDev({}, url), /MENG_PUBLIC_URL must be localhost/, url);
});

test('the dev server refuses NODE_ENV=production, even on localhost', () => {
  assert.throws(() => refuseOutsideDev({ NODE_ENV: 'production' }, 'http://localhost:8787'), /NODE_ENV=production/);
});
