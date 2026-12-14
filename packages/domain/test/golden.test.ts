import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Capture, EntityRef, LookupKeys, PageRef, Rev } from '../src/index.ts';
import { KEYS_VERSION, deriveKeys, entityStamp, isLemmaKey, lemmaKey, pageKeyOf, wordKey } from '../src/index.ts';

interface Vectors {
  keysVersion: number;
  names: { name: string; text: string; wordKey: string; lemmaKey: string }[];
  pages: { name: string; page: PageRef; pageKey: string }[];
  captures: { name: string; capture: Capture; keys: LookupKeys }[];
  stamps: { name: string; ref: EntityRef; rev: Rev; stamp: number }[];
}
const vectors = JSON.parse(readFileSync(new URL('./golden-vectors.json', import.meta.url), 'utf8')) as Vectors;
const byName = <T extends { name: string }>(list: T[], name: string): T => {
  const found = list.find((item) => item.name === name);
  assert.ok(found, `vector "${name}" exists`);
  return found;
};

const referenceStamp = (family: string, key: string, rev: number) =>
  createHash('sha256').update(`${family}\n${key}\n${rev}`).digest().readUIntBE(0, 6);

test('the vectors are for the current key rules', () => {
  assert.equal(vectors.keysVersion, KEYS_VERSION);
});

test('wordKey and lemmaKey match every name vector', () => {
  for (const vector of vectors.names) {
    assert.equal(wordKey(vector.text), vector.wordKey, vector.name);
    assert.equal(lemmaKey(vector.text), vector.lemmaKey, vector.name);
  }
});

test('a curly apostrophe gives the same word key as a straight one', () => {
  assert.equal(wordKey(byName(vectors.names, 'curly apostrophe').text), wordKey(byName(vectors.names, 'straight apostrophe').text));
  const curly = deriveKeys(byName(vectors.captures, 'curly apostrophe word').capture);
  const straight = deriveKeys(byName(vectors.captures, 'straight apostrophe word in the same sentence').capture);
  assert.ok(curly.mode === 'word' && straight.mode === 'word');
  assert.equal(curly.wordKey, straight.wordKey);
});

test('a key is its own key, and every case and canonical form of a text has the same key', () => {
  for (const vector of vectors.names) assert.equal(lemmaKey(lemmaKey(vector.text)), lemmaKey(vector.text), vector.name);
  assert.equal(wordKey(byName(vectors.names, 'capital J and a combining caron compose after lowercasing').text), wordKey(byName(vectors.names, 'precomposed j with caron').text));
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
  const alphabet = ['A', 'é', 'e\u0301', '’', "'", ' ', '\t', '.', '-', 'Đ', 'े', '9', '\u00a0', 'ß', 'İ', 'J', 'H', '\u030c', '\u0331', '\u0301', 'Ϊ', '\u01f0', '\u0085', '\ufeff', '\u0001', '\u0002', '\u009f', '\u03a3', '\u0391'];
  for (let i = 0; i < 4000; i++) {
    const text = Array.from({ length: next() % 12 }, () => alphabet[next() % alphabet.length]).join('');
    const key = lemmaKey(text);
    assert.equal(lemmaKey(key), key, `idempotent ${JSON.stringify(text)}`);
    assert.equal(key, key.normalize('NFC'), `NFC ${JSON.stringify(text)}`);
    assert.equal(lemmaKey(text.toLowerCase()), key, `case ${JSON.stringify(text)}`);
    assert.equal(lemmaKey(text.normalize('NFD')), key, `NFD ${JSON.stringify(text)}`);
  }
});

test('no name key holds a control character, so U+0001 and U+0002 stay key separators', () => {
  for (let code = 0; code <= 0x9f; code = code === 0x1f ? 0x7f : code + 1) {
    const control = String.fromCodePoint(code);
    const key = wordKey(`a${control}b${control}`);
    assert.doesNotMatch(key, /\p{Cc}/u, `U+${code.toString(16).padStart(4, '0')}`);
    assert.equal(lemmaKey(key), key);
    const keys = deriveKeys({ ...byName(vectors.captures, 'word on a web page').capture, text: `ran${control}` });
    assert.ok(keys.mode === 'word' && keys.wordKey === wordKey(`ran${control}`) && keys.spotKey.split('\u0001').length === 2);
  }
});

test('a lemma is valid only when it is its own key and has a letter or a digit', () => {
  for (const lemma of ['run', 'new york', "don't", '42', '\u0111\u01b0\u1eddng', '\u01f0', '\u0928\u092e\u0938\u094d\u0924\u0947']) assert.ok(isLemmaKey(lemma), lemma);
  for (const lemma of ['', ' ', '\u2026', 'Dog', ' dog', 'a  b', 'ran,', 'Don\u2019t', '\u0301', '\ufe0f', '\ufe0f\u20e3']) assert.ok(!isLemmaKey(lemma), JSON.stringify(lemma));
});

test('pageKeyOf matches every page vector', () => {
  for (const vector of vectors.pages) assert.equal(pageKeyOf(vector.page), vector.pageKey, vector.name);
});

test('tracking parameters and the fragment do not change the page key, a real parameter does', () => {
  const bare = pageKeyOf(byName(vectors.pages, 'web page with a real parameter').page);
  assert.equal(pageKeyOf(byName(vectors.pages, 'three utm parameters').page), bare);
  assert.equal(pageKeyOf(byName(vectors.pages, 'fbclid and a fragment').page), bare);
  assert.notEqual(pageKeyOf({ kind: 'web', url: 'https://example.com/article?id=8', title: '' }), bare);
});

test('one PDF reached from two URLs is one page', () => {
  assert.equal(pageKeyOf(byName(vectors.pages, 'pdf from the web').page), pageKeyOf(byName(vectors.pages, 'same pdf from disk').page));
  const web = deriveKeys(byName(vectors.captures, 'pdf from the web').capture);
  const disk = deriveKeys(byName(vectors.captures, 'same pdf from disk').capture);
  assert.deepEqual({ ...web, placeKey: null }, { ...disk, placeKey: null });
  assert.equal(web.placeKey, disk.placeKey);
});

test('without an anchor, a place on a PDF is the page key and the spot, not the page number', () => {
  const first = deriveKeys(byName(vectors.captures, 'anchorless word on pdf page 0').capture);
  const fifth = deriveKeys(byName(vectors.captures, 'anchorless word on pdf page 5, same sentence').capture);
  assert.equal(first.placeKey, fifth.placeKey);
});

test('deriveKeys matches every capture vector, and its pageKey is pageKeyOf of the page', () => {
  for (const vector of vectors.captures) {
    const keys = deriveKeys(vector.capture);
    assert.deepEqual(keys, vector.keys, vector.name);
    assert.equal(keys.pageKey, pageKeyOf(vector.capture.page), vector.name);
  }
});

test('an empty sentence gives a spot that matches no other lookup', () => {
  const first = deriveKeys(byName(vectors.captures, 'empty sentence hashes the lookup id').capture);
  const second = deriveKeys(byName(vectors.captures, 'another empty sentence does not share the spot').capture);
  assert.notEqual(first.spotKey, second.spotKey);
  assert.notEqual(first.placeKey, second.placeKey);
});

test('the same word in the same sentence shares a spot across pages, not a place', () => {
  const here = deriveKeys(byName(vectors.captures, 'word on a web page').capture);
  const there = deriveKeys(byName(vectors.captures, 'same word, same sentence, other page with utm and fbclid').capture);
  assert.equal(here.spotKey, there.spotKey);
  assert.notEqual(here.placeKey, there.placeKey);
});

test('entityStamp matches every stamp vector and the reference formula', () => {
  for (const vector of vectors.stamps) assert.equal(entityStamp(vector.ref, vector.rev), vector.stamp, vector.name);
});

test('entityStamp agrees with node:crypto across SHA-256 block boundaries and non-ASCII keys', () => {
  const pieces = ['a', 'é', '\u{1F600}', '\n', 'đ', 'z'];
  for (let length = 0; length < 260; length++) {
    const key = Array.from({ length }, (_, i) => pieces[(i * 7 + length) % pieces.length]).join('');
    for (const rev of [0, 1, 2 ** 47, 1763800000000]) {
      assert.equal(entityStamp({ family: 'word', lemma: lemmaKey(key) }, rev as Rev), referenceStamp('word', lemmaKey(key), rev), `length ${length}`);
    }
  }
});
