import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Capture, LookupId, Timestamp } from '@meng/domain';
import { REPORT_LIMITS } from '@meng/domain';
import { SNAPSHOT_CHARS, skeletonOf, snapshotOf } from '../src/content/snapshot.ts';
import type { ReportOpening } from '../src/protocol.ts';
import type { Facts } from '../src/pages/report-state.ts';
import { translator } from '@meng/ui/i18n';
import { PLAIN_OPENING, sayOf, detailsOf, draftOf, hostOf, itemsOf, picksOf, previewOf } from '../src/pages/report-state.ts';

/** Just enough of the DOM for `skeletonOf`: elements with a class, text nodes, parents and children. */
interface Fake { nodeType: number; tagName: string; data: string; parentElement: Fake | null; childNodes: Fake[]; textContent: string; getAttribute(name: string): string | null }
function el(tag: string, className: string | null, ...children: Array<Fake | string>): Fake {
  const node: Fake = {
    nodeType: 1, tagName: tag.toUpperCase(), data: '', parentElement: null, childNodes: [],
    get textContent() { return node.childNodes.map((child) => child.textContent).join(''); },
    getAttribute: (name) => (name === 'class' ? className : name === 'onclick' ? 'steal()' : null),
  };
  node.childNodes = children.map((child) => (typeof child === 'string' ? textNode(child) : child));
  for (const child of node.childNodes) child.parentElement = node;
  return node;
}
function textNode(data: string): Fake {
  return { nodeType: 3, tagName: '', data, parentElement: null, childNodes: [], textContent: data, getAttribute: () => null };
}

test('the skeleton shows the tags around the selection, marks where it starts and ends, and drops every attribute but class', () => {
  const word = textNode('Message length');
  const list = el('ul', 'specs', el('li', null, el('p', null, word)), el('li', null, el('p', null, 'File size', el('br', null), ' limit')));
  el('body', null, el('main', null, list));
  const html = skeletonOf({ commonAncestorContainer: word as never, startContainer: word as never, startOffset: 8, endContainer: word as never, endOffset: 14 });
  assert.equal(html, '<main><ul class="specs"><li><p>Message ⟦length⟧</p></li><li><p>File size<br> limit</p></li></ul></main>');
  assert.doesNotMatch(html, /onclick|steal/);
});

test('a long block is cut to SNAPSHOT_CHARS around the selection, and scripts are left out', () => {
  const word = textNode('needle');
  const before = 'a'.repeat(1000);
  const block = el('div', 'x  y', el('script', null, 'secret()'), before, el('b', null, word), 'z'.repeat(1000));
  el('body', null, block);
  const html = skeletonOf({ commonAncestorContainer: word as never, startContainer: word as never, startOffset: 0, endContainer: word as never, endOffset: 6 });
  assert.ok(html.length <= SNAPSHOT_CHARS + 2, `${html.length}`);
  assert.match(html, /⟦needle⟧/);
  assert.ok(html.startsWith('…') && html.endsWith('…'));
  assert.doesNotMatch(html, /secret/);
});

test('a snapshot keeps what was selected and what Meng snapped it to', () => {
  const capture: Capture = {
    id: '01900000-0000-7000-8000-000000000001' as LookupId, text: 'lengthFile', page: { kind: 'web', url: 'https://x.test/a', title: 'A' }, capturedAt: 1 as Timestamp,
    context: { sentence: 'Message lengthFile size limit', paragraph: '', before: '', after: '' }, anchor: { exact: 'lengthFile', prefix: 'Message ', suffix: ' size' },
  };
  const word = textNode('length');
  el('body', null, el('p', null, word));
  const range = { commonAncestorContainer: word, startContainer: word, startOffset: 0, endContainer: word, endOffset: 6, toString: () => 'length' };
  const snap = snapshotOf(capture, range as never, 'https://x.test/a');
  assert.deepEqual([snap.selected, snap.snapped, snap.sentence, snap.url], ['length', 'lengthFile', 'Message lengthFile size limit', 'https://x.test/a']);
});

const SAY = sayOf(translator('en'));
const FACTS: Facts = {
  version: '0.2.1', channel: 'store', browser: 'Google Chrome 143.0 · macOS 15.2 · arm', locale: 'vi', screen: '1512×982',
  account: { kind: 'user', email: 'linh@example.test' }, funds: { used: 37, limit: 1000, daily: true }, keys: [], sync: { at: Date.UTC(2026, 11, 14, 13, 2), changes: 0, lookups: 0 },
  errors: [{ code: 'provider_unavailable', at: Date.UTC(2026, 11, 14, 13, 2), surface: 'popup' }],
};
const FROM_POPUP: ReportOpening = {
  from: 'popup', kind: 'bug', error: FACTS.errors[0]!, url: 'https://vnexpress.net/a-1.html?utm=x',
  spot: { at: Date.UTC(2026, 11, 14, 13, 1), selected: 'length', snapped: 'lengthFile', sentence: 'Message lengthFile', anchor: null, html: '<p>⟦length⟧</p>', url: 'https://vnexpress.net/a-1.html?utm=x' },
  lookup: null,
};

test('by default the report carries the version, how the user looks up and the error log, never the page or the spot', () => {
  const picked = picksOf(FROM_POPUP);
  const keys = detailsOf(FROM_POPUP, FACTS, picked, true, SAY).map((line) => line.key);
  assert.deepEqual(keys, ['opened_from', 'meng', 'browser', 'interface', 'account', 'lookup_with', 'sync', 'errors']);
  assert.deepEqual(itemsOf(FROM_POPUP, picked), ['app', 'account', 'errors', 'spot', 'host']);
});

test('the page goes as its host, or whole only when asked; the spot only when picked; nothing at all when sharing is off', () => {
  const picked = { ...picksOf(FROM_POPUP), spot: true, host: true };
  const lines = Object.fromEntries(detailsOf(FROM_POPUP, FACTS, picked, true, SAY).map(({ key, value }) => [key, value]));
  assert.equal(lines.page, 'vnexpress.net');
  assert.equal(lines.html, '<p>⟦length⟧</p>');
  assert.equal(lines.snapped, 'lengthFile');
  assert.equal(Object.fromEntries(detailsOf(FROM_POPUP, FACTS, { ...picked, url: true }, true, SAY).map(({ key, value }) => [key, value])).page, FROM_POPUP.url);
  assert.deepEqual(detailsOf(FROM_POPUP, FACTS, picked, false, SAY), []);
  assert.deepEqual(itemsOf(FROM_POPUP, picked), ['app', 'account', 'errors', 'spot', 'host', 'url']);
});

test('a key is never sent: only the names of the providers', () => {
  const lines = detailsOf(PLAIN_OPENING, { ...FACTS, keys: ['google', 'anthropic'] }, picksOf(PLAIN_OPENING), true, SAY);
  assert.deepEqual(lines.find((line) => line.key === 'lookup_with')?.value, 'personal keys: google, anthropic (keys not sent)');
});

test('"Meng giải thích chưa đúng" attaches the word and sentence at once', () => {
  const opening: ReportOpening = { ...PLAIN_OPENING, from: 'panel', kind: 'answer', lookup: { text: 'ledger', sentence: 'One ledger for every shop.', meaning: 'sổ cái' } };
  const picked = picksOf(opening);
  assert.equal(picked.lookup, true);
  const lines = Object.fromEntries(detailsOf(opening, FACTS, picked, true, SAY).map(({ key, value }) => [key, value]));
  assert.deepEqual([lines.word, lines.word_sentence, lines.meng_said], ['ledger', 'One ledger for every shop.', 'sổ cái']);
});

test('the preview shows every field the draft sends, and values stay within REPORT_LIMITS', () => {
  const long = { ...FROM_POPUP, spot: { ...FROM_POPUP.spot!, sentence: 'x'.repeat(REPORT_LIMITS.detailValue + 50) } };
  const details = detailsOf(long, FACTS, { ...picksOf(long), spot: true }, true, SAY);
  assert.ok(details.every(({ value }) => value.length <= REPORT_LIMITS.detailValue));
  const shots = [{ name: 'a.png', type: 'image/png' as const, data: 'iVBO', bytes: 2048 }];
  const draft = draftOf('bug', '  Popup không hiện  ', 'linh@example.test', details, shots);
  assert.equal(draft.message, 'Popup không hiện');
  const raw = previewOf(draft, shots, { label: () => null, kind: (one) => one, empty: '(empty)' });
  for (const { key } of draft.details) assert.match(raw, new RegExp(`^${key} `, 'm'));
  assert.match(raw, /^images\s+a\.png \(2 KB\)$/m);
  assert.match(raw, /^reply_to\s+linh@example\.test$/m);
});

test('the preview labels every field in the interface language, with no technical key left, and keeps the values as they travel', () => {
  const t = translator('vi');
  const opening: ReportOpening = { ...FROM_POPUP, spot: { ...FROM_POPUP.spot!, anchor: { exact: 'lengthFile', prefix: 'Message\n   ', suffix: '\n size' } } };
  const details = detailsOf(opening, FACTS, { ...picksOf(opening), spot: true, host: true }, true, sayOf(t));
  const draft = draftOf('bug', '', null, details, []);
  const text = previewOf(draft, [], { label: (key) => t.maybe(`report.field.${key}`), kind: (one) => t(`report.kind.${one}`), empty: t('report.field.empty') });
  for (const { key } of details) assert.doesNotMatch(text, new RegExp(`^${key}\\b`, 'm'), `${key} has a label`);
  assert.match(text, /^Loại\s+Mình gặp lỗi$/m);
  assert.match(text, /^Lời nhắn\s+\(để trống\)$/m);
  assert.match(text, /^Trình duyệt\s+Google Chrome 143/m);
  assert.match(text, /^Tài khoản\s+đã đăng nhập$/m);
  assert.match(text, /^Tra bằng\s+lượt của Meng · đã dùng 37\/1000 hôm nay$/m);
  assert.match(text, /^Lỗi gần đây\s+2026-12-14 13:02Z  popup tra từ  provider_unavailable$/m);
  assert.match(text, /^Vị trí\s+…Message ⟦lengthFile⟧ size…$/m, 'whitespace of the page is one space');
});

test('hostOf names a web host, a PDF and a local file without guessing', () => {
  assert.deepEqual([hostOf('https://a.b.vn/x?y'), hostOf('pdf:abc'), hostOf('file:///Users/me/a.pdf'), hostOf('not a url')], ['a.b.vn', 'PDF', 'file', null]);
});

test('the error log keeps the last 20 errors of the past 24 hours and drops what it cannot read', async () => {
  const { ERROR_LOG, errorLogOf } = await import('../src/storage.ts');
  const now = Date.UTC(2026, 11, 14, 12);
  const entries = Array.from({ length: 25 }, (_, n) => ({ code: `e${n}`, at: now - (25 - n) * 60_000, surface: 'popup' }));
  const old = { code: 'old', at: now - ERROR_LOG.ms - 1, surface: 'panel' };
  const kept = errorLogOf([old, 'junk', { code: 1 }, ...entries], now);
  assert.equal(kept.length, ERROR_LOG.size);
  assert.deepEqual([kept[0]!.code, kept.at(-1)!.code], ['e5', 'e24']);
  assert.deepEqual(errorLogOf(undefined, now), []);
});

test('a passage across a long article climbs from where it starts, and a walk that never reaches the selection gives nothing', () => {
  const first = textNode('start of the passage');
  const second = textNode('end of it');
  const article = el('article', null, el('p', null, 'x'.repeat(30_000)), el('p', null, first), el('p', null, second));
  el('body', null, article);
  const html = skeletonOf({ commonAncestorContainer: article as never, startContainer: first as never, startOffset: 0, endContainer: second as never, endOffset: 3 });
  assert.match(html, /^<p>⟦start of the passage<\/p>$/);
  const lost = textNode('elsewhere');
  const far = el('div', null, el('p', null, 'y'.repeat(25_000)), el('p', null, lost));
  el('body', null, el('main', null, far));
  assert.equal(skeletonOf({ commonAncestorContainer: far as never, startContainer: lost as never, startOffset: 0, endContainer: lost as never, endOffset: 9 }).includes('y'), false);
});
