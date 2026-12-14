import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { pullPage } from '@meng/core';
import type { Entity, SyncCursor } from '@meng/domain';
import { revOf } from '@meng/domain';
import { capture, contentOf, draft, openServer, personal, userOf, vaultFor } from './harness.ts';

const passage = (n: number): ReturnType<typeof capture> => capture(`The dog ran home, and then it slept, part ${n}.`, `The dog ran home, and then it slept, part ${n}.`);

describe('Test 29: the UserId follows the identity', () => {
  test('an account the server lost in a restore comes back under the same UserId', () => {
    const dir = mkdtempSync(join(tmpdir(), 'meng-identity-'));
    try {
      const file = join(dir, 'meng.sqlite');
      const backup = join(dir, 'backup.sqlite');
      openServer({ file }).close();
      copyFileSync(file, backup);
      const before = openServer({ file });
      const first = before.signUp('alice');
      before.close();
      copyFileSync(backup, file);
      const restored = openServer({ file });
      assert.equal(restored.store.read.account(userOf(first)), null, 'the backup predates the account');
      assert.equal(userOf(restored.signUp('alice')), userOf(first));
      restored.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a deleted account comes back under a new UserId and the same QuotaKey, and a replica of the old one cannot be pushed into it', () => {
    const server = openServer();
    const first = server.signUp('alice');
    const old = vaultFor(server, first);
    assert.equal(old.commitDrafts([draft(capture(), 'none')]).verdicts[0]?.status, 'saved');
    server.store.write((tx) => tx.accounts.deleteUser(userOf(first)));
    const again = server.signUp('alice');
    assert.notEqual(userOf(again), userOf(first));
    assert.deepEqual(personal(again), personal(first));
    assert.equal(userOf(server.signUp('alice')), userOf(again));
    assert.throws(() => old.commitDrafts([draft(capture('walked', 'She walked.'), 'none')]), /no account/);
    assert.deepEqual(contentOf(server, again).entities, []);
  });
});

describe('pullPage', () => {
  test('pages by rev, puts the head on the last page only, and a page of exactly the limit is the last one', () => {
    const server = openServer();
    const alice = server.signUp('alice');
    const owner = userOf(alice);
    assert.deepEqual(pullPage(server.store.read, owner, null, 500), { entities: [], cursor: '0', more: false, head: { rev: 0, digests: contentOf(server, alice).head.digests } });
    vaultFor(server, alice).commitDrafts(Array.from({ length: 5 }, (_, i) => draft(passage(i), 'none')));
    const { head } = contentOf(server, alice);
    assert.deepEqual(pullPage(server.store.read, owner, null, 5), { entities: contentOf(server, alice).entities, cursor: String(head.rev), more: false, head });
    const seen: Entity[] = [];
    let cursor: SyncCursor | null = null;
    const shapes: Array<[number, boolean, boolean]> = [];
    for (let more = true; more && shapes.length < 10;) {
      const page = pullPage(server.store.read, owner, cursor, 2);
      seen.push(...page.entities);
      shapes.push([page.entities.length, page.more, page.head !== null]);
      cursor = page.cursor;
      more = page.more;
    }
    assert.deepEqual(shapes, [[2, true, false], [2, true, false], [1, false, true]]);
    assert.deepEqual(seen, contentOf(server, alice).entities);
    assert.equal(cursor, String(head.rev));
  });

  test('after a restore, a cursor past the head gets an empty last page with the head, not an error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'meng-sync-'));
    try {
      const file = join(dir, 'meng.sqlite');
      const before = openServer({ file });
      const alice = before.signUp('alice');
      vaultFor(before, alice).commitDrafts([draft(passage(1), 'none')]);
      before.close();
      copyFileSync(file, join(dir, 'backup.sqlite'));
      const later = openServer({ file });
      vaultFor(later, alice).commitDrafts([draft(passage(2), 'none'), draft(passage(3), 'none')]);
      const held = pullPage(later.store.read, userOf(alice), null, 500).cursor;
      later.close();
      copyFileSync(join(dir, 'backup.sqlite'), file);
      const restored = openServer({ file });
      const page = pullPage(restored.store.read, userOf(alice), held, 500);
      assert.deepEqual(page.entities, []);
      assert.equal(page.more, false);
      assert.ok(page.head !== null && page.head.rev < Number(held));
      assert.equal(page.cursor, held);
      assert.equal(revOf(contentOf(restored, alice).entities[0] as Entity), page.head.rev);
      restored.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a cursor that is not a rev is invalid_request', () => {
    const server = openServer();
    const owner = userOf(server.signUp('alice'));
    for (const bad of ['', 'abc', '-1', '1.5', '01', '99999999999999999999']) {
      assert.throws(() => pullPage(server.store.read, owner, bad as SyncCursor, 10), { code: 'invalid_request' }, bad);
    }
  });
});
