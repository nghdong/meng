import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  Answer, Capture, Digest, Entity, LemmaKey, LoggedChange, Lookup, LookupDraft, LookupId, Receipt, Rev, Timestamp, WordKey,
} from '../src/index.ts';
import {
  DIGEST_MODULUS, ERRORS, actionsFor, captureOf, deriveKeys, draftToImportEntity, entityBytes, entityStamp, isLone, moveDigest, newChangeId, newLookupId, nextDay, refOf,
  revOf, toImportEntity,
} from '../src/index.ts';

const at = 1763800000000 as Timestamp;
const capture: Capture = {
  id: '0196a3b2-0000-7000-8000-000000000001' as LookupId,
  text: 'ran',
  context: { sentence: 'The dog ran home.', paragraph: 'The dog ran home.', before: 'The dog ', after: ' home.' },
  page: { kind: 'web', url: 'https://example.com/a', title: 'A' },
  anchor: { exact: 'ran', prefix: 'The dog ', suffix: ' home' },
  capturedAt: at,
};
const answer: Answer = { kind: 'word', contract: 'word@1', meaning: 'chạy', lemma: 'run' as LemmaKey, sections: [] };
const receipt: Receipt = { payer: 'byok', provider: 'anthropic', model: 'haiku', usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: null };
const lookup: Lookup = {
  ...capture, mode: 'word', committedAt: (at + 5) as Timestamp, answer, aiError: null, receipt, reusedFrom: null, rev: 3 as Rev, hidden: true, lemma: 'run' as LemmaKey,
};

test('UUIDv7 ids carry their time, version and variant, and sort by time', () => {
  const id = newLookupId(at);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(parseInt(id.replace(/-/g, '').slice(0, 12), 16), at);
  assert.ok(newChangeId(at) < newChangeId((at + 1) as Timestamp));
  assert.notEqual(newLookupId(at), newLookupId(at));
});

test('captureOf gives back the capture a lookup was made from', () => {
  assert.deepEqual(captureOf(lookup), capture);
  assert.deepEqual(deriveKeys(captureOf(lookup)), deriveKeys(capture));
});

test('refOf and revOf name every entity type, and a tombstone stays in the lookup family', () => {
  const rev = 9 as Rev;
  const entities: [Entity, ReturnType<typeof refOf>][] = [
    [{ type: 'lookup', value: lookup }, { family: 'lookup', id: capture.id }],
    [{ type: 'lookup.erased', value: { id: capture.id, rev, erasedAt: at } }, { family: 'lookup', id: capture.id }],
    [{ type: 'word', value: { lemma: 'run' as LemmaKey, rev, status: 'known' } }, { family: 'word', lemma: 'run' as LemmaKey }],
    [{ type: 'dictionary', value: { wordKey: 'ran' as WordKey, rev, sources: [], translation: null, phonetic: null, senses: [], definitions: [], fetchedAt: at } }, { family: 'dictionary', wordKey: 'ran' as WordKey }],
    [{ type: 'ignore', value: { scope: 'host', value: 'example.com', subdomains: true, ignored: true, rev } }, { family: 'ignore', scope: 'host', value: 'example.com' }],
  ];
  assert.equal(revOf(entities[0]![0]), 3);
  for (const [entity, ref] of entities) {
    assert.deepEqual(refOf(entity), ref, entity.type);
    if (entity.type !== 'lookup') assert.equal(revOf(entity), rev, entity.type);
  }
});

test('moveDigest adds and removes stamps modulo 2^48', () => {
  const a = entityStamp({ family: 'word', lemma: 'run' as LemmaKey }, 1 as Rev);
  const b = entityStamp({ family: 'word', lemma: 'walk' as LemmaKey }, 2 as Rev);
  const zero = 0 as Digest;
  const both = moveDigest(moveDigest(zero, null, a), null, b);
  assert.equal(both, (a + b) % DIGEST_MODULUS);
  assert.equal(moveDigest(both, a, null), b);
  assert.equal(moveDigest(moveDigest(both, b, null), a, null), 0);
  assert.equal(moveDigest(zero, a, null), DIGEST_MODULUS - a);
  const replaced = moveDigest(both, a, entityStamp({ family: 'word', lemma: 'run' as LemmaKey }, 5 as Rev));
  assert.ok(replaced >= 0 && replaced < DIGEST_MODULUS);
});

test('toImportEntity drops rev and committedAt, and a tombstone has no import form', () => {
  const imported = toImportEntity({ type: 'lookup', value: lookup });
  assert.ok(imported?.type === 'lookup');
  assert.equal('rev' in imported.value, false);
  assert.equal('committedAt' in imported.value, false);
  assert.equal(imported.value.lemma, 'run');
  assert.equal(imported.value.hidden, true);
  assert.equal(toImportEntity({ type: 'lookup.erased', value: { id: capture.id, rev: 1 as Rev, erasedAt: at } }), null);
  assert.deepEqual(toImportEntity({ type: 'word', value: { lemma: 'run' as LemmaKey, rev: 1 as Rev, status: 'known' } }), { type: 'word', value: { lemma: 'run', status: 'known' } });
  assert.deepEqual(
    toImportEntity({ type: 'ignore', value: { scope: 'page', value: 'https://example.com/a', subdomains: false, ignored: true, rev: 4 as Rev } }),
    { type: 'ignore', value: { scope: 'page', value: 'https://example.com/a', subdomains: false, ignored: true } },
  );
});

test('draftToImportEntity carries each kind of result, with no lemma and not hidden', () => {
  const explained: LookupDraft = { capture, result: { kind: 'explained', raw: 'x', contract: 'word@1', answer, receipt } };
  const reused: LookupDraft = { capture, result: { kind: 'reused', from: '0196a3b2-0000-7000-8000-000000000009' as LookupId, answer } };
  const none: LookupDraft = { capture: { ...capture, text: 'The dog ran home.' }, result: { kind: 'none', aiError: 'offline' } };
  const passageAnswer: LookupDraft = { capture, result: { kind: 'explained', raw: 'x', contract: 'passage@1', answer: { kind: 'passage', contract: 'passage@1', translation: 't', sections: [] }, receipt } };

  const [a, b, c, d] = [explained, reused, none, passageAnswer].map(draftToImportEntity);
  assert.ok(a?.type === 'lookup' && b?.type === 'lookup' && c?.type === 'lookup' && d?.type === 'lookup');
  assert.deepEqual([a.value.answer, a.value.receipt, a.value.reusedFrom, a.value.aiError, a.value.mode], [answer, receipt, null, null, 'word']);
  assert.deepEqual([b.value.answer, b.value.receipt, b.value.reusedFrom, b.value.aiError], [answer, null, '0196a3b2-0000-7000-8000-000000000009', null]);
  assert.deepEqual([c.value.answer, c.value.receipt, c.value.aiError, c.value.mode], [null, null, 'offline', 'passage']);
  assert.equal(d.value.mode, 'passage', 'the mode follows the contract that answered the lookup');
  const punctuation = draftToImportEntity({ capture: { ...capture, text: '\u2026,' }, result: { kind: 'none', aiError: null } });
  assert.equal(punctuation.type === 'lookup' && punctuation.value.mode, 'passage', 'text with no letter or digit has no word key, so it is a passage');
  for (const entity of [a, b, c, d]) {
    assert.equal(entity.value.lemma, null);
    assert.equal(entity.value.hidden, false);
    assert.equal(entity.value.id, capture.id);
    assert.equal('committedAt' in entity.value, false);
  }
});

test('without an answer, draftToImportEntity takes the mode that deriveKeys gives the capture', () => {
  for (const text of ['Ran', 'The dog ran home.', '\u2026,', `a${' '.repeat(40)}b`, 'e\u0301'.repeat(40), 'one two three four']) {
    const draft = draftToImportEntity({ capture: { ...capture, text }, result: { kind: 'none', aiError: null } });
    assert.equal(draft.type === 'lookup' && draft.value.mode, deriveKeys({ ...capture, text }).mode, JSON.stringify(text));
  }
});

test('the lookups of the next day open at the next midnight UTC', () => {
  assert.equal(nextDay(Date.UTC(2027, 0, 1, 23, 59)), Date.UTC(2027, 0, 2));
  assert.equal(nextDay(Date.UTC(2027, 0, 1)), Date.UTC(2027, 0, 2));
});

test('actionsFor reads ERRORS, and an unknown code asks for a retry', () => {
  assert.deepEqual(actionsFor('quota_exhausted'), ERRORS.quota_exhausted.actions);
  assert.deepEqual(actionsFor('forbidden'), []);
  assert.deepEqual(actionsFor('a_code_from_a_newer_server'), ['retry']);
  assert.deepEqual(actionsFor('toString'), ['retry']);
  assert.deepEqual(actionsFor('__proto__'), ['retry']);
});

test('entityBytes is 128 plus the UTF-8 length of the JSON and of raw, and a tombstone is 128', () => {
  const word: Entity = { type: 'word', value: { lemma: 'đường' as LemmaKey, rev: 1 as Rev, status: 'learning' } };
  assert.equal(entityBytes(word), 128 + new TextEncoder().encode(JSON.stringify(word.value)).length);
  assert.ok(entityBytes(word) > 128 + JSON.stringify(word.value).length, 'counts bytes, not characters');
  assert.equal(entityBytes({ type: 'lookup.erased', value: { id: capture.id, rev: 1 as Rev, erasedAt: at } }), 128);
  const change: LoggedChange = { id: newChangeId(at), at, kind: 'lookup.erase', lookupId: capture.id, actor: { kind: 'user', client: 'web' } };
  assert.equal(entityBytes(change), 128 + JSON.stringify(change).length);
  assert.ok(entityBytes({ type: 'lookup', value: lookup }) > entityBytes({ type: 'lookup.erased', value: { id: capture.id, rev: 1 as Rev, erasedAt: at } }));
  assert.equal(entityBytes({ type: 'lookup', value: lookup }, 'ễ'), entityBytes({ type: 'lookup', value: lookup }) + 3, 'raw adds its UTF-8 length');
  assert.equal(entityBytes({ type: 'lookup', value: lookup }, null), entityBytes({ type: 'lookup', value: lookup }));
});

test('a word was looked up alone when its sentence holds nothing beside it', () => {
  const lone = (text: string, sentence: string): boolean => isLone({ text, context: { ...capture.context, sentence } });
  for (const [text, sentence] of [['ambition', 'ambition'], ['Give up', 'Give up!'], ['fire', '“Fire!”'], ['café', 'cafe\u0301'], ['ran', '']] as const) assert.ok(lone(text, sentence), sentence);
  for (const [text, sentence] of [['ran', 'Ran home.'], ['ran', 'The dog ran home.'], ['ran', 'ran ran'], ['ran', '跑']] as const) assert.ok(!lone(text, sentence), sentence);
});
