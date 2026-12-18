import { parseArgs } from 'node:util';
import { deflateSync } from 'node:zlib';
import type { Store } from '@meng/core';
import { quotaKeyOf } from '@meng/core/accounts';
import type { StoredReport } from '@meng/core/reports';
import type { Answer, DictionaryEntry, Entity, IgnoreRule, LemmaKey, Lookup, LookupId, PageRef, ReportDetail, ReportId, Rev, Timestamp, UserId, Word, WordKey } from '@meng/domain';
import { REPORT_LIMITS, WORD_STATUSES, captureOf, deriveKeys, lemmaKey, newLookupId } from '@meng/domain';
import { openSqliteStore } from '@meng/store-sqlite';

/** Usage: `bun tests/reads/seed.ts --db <file> --lookups 50000 [--lemmas 8000] [--big 50000] [--answered 0.95] [--page <url> --on-page 500] [--reports 24 [--long]]`.
 *  Seeds the vault of the Google identity 'tester', the account the fake Google signs in to by default.
 *  `--big N`: N of the `--lookups` lookups belong to the word 'big'.
 *  `--answered F`: the share of lookups that have an answer.
 *  `--page <url> --on-page N`: the first N lookups are on the web page `url`.
 *  `--reports N`: N reports for the admin page, from the last few days, half of them with screenshots; `--long` makes them as long as `REPORT_LIMITS` allows. */

export const TESTER = { provider: 'google', subject: 'tester' } as const;
export function testerOf(store: Store): UserId {
  return store.write((tx) => tx.accounts.findOrCreateUser(TESTER, quotaKeyOf(tx.accounts.quotaSalt(), TESTER), 'tester@example.test').user);
}

export function putEntities(store: Store, user: UserId, entities: Entity[]): void {
  for (let start = 0; start < entities.length; start += 1000) {
    store.write((tx) => {
      const vault = tx.vault(user);
      for (const entity of entities.slice(start, start + 1000)) {
        switch (entity.type) {
          case 'lookup': vault.putLookup(entity.value, { keys: deriveKeys(captureOf(entity.value)), raw: null, keptAt: entity.value.capturedAt }); break;
          case 'lookup.erased': vault.eraseLookup(entity.value); break;
          case 'word': vault.putWord(entity.value); break;
          case 'dictionary': vault.putDictionary(entity.value); break;
          case 'ignore': vault.putIgnoreRule(entity.value); break;
        }
      }
    });
  }
}

export interface VaultShape { lookups: number; lemmas: number; big: number; answered?: number; onPage?: { url: string; lookups: number } }
export const BIG = lemmaKey('big');
const T0 = Date.UTC(2024, 0, 1);
const SPAN_MS = 2 * 365 * 86_400_000;
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
const SYLLABLES = ['ba', 'ch', 'đi', 'kh', 'lo', 'mư', 'ng', 'ph', 'qu', 'ră', 'so', 'th', 'tr', 'vê', 'xu', 'yê', 'an', 'em', 'ôi', 'ưu'];
const nameOf = (rank: number): string => {
  let name = '';
  for (let n = rank + SYLLABLES.length; n > 0; n = Math.floor(n / SYLLABLES.length)) name += SYLLABLES[n % SYLLABLES.length];
  return name;
};
const filler = (words: number, next: () => number): string =>
  Array.from({ length: words }, () => SYLLABLES[Math.floor(next() * SYLLABLES.length)] + SYLLABLES[Math.floor(next() * SYLLABLES.length)]).join(' ');

export function vaultEntities(shape: VaultShape): Entity[] {
  const next = random(0x5eed);
  const entities: Entity[] = [];
  let rev = 0;
  const push = (entity: Entity) => entities.push(entity);
  const nextRev = (): Rev => ++rev as Rev;
  const normal = shape.lookups - shape.big;
  const weights = Array.from({ length: shape.lemmas }, (_, i) => 1 / (i + 1));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const plan: LemmaKey[] = [];
  for (const [i, weight] of weights.entries()) for (let n = Math.max(1, Math.round((weight / total) * normal)); n > 0 && plan.length < normal; n--) plan.push(lemmaKey(nameOf(i)));
  while (plan.length < normal) plan.push(lemmaKey(nameOf(Math.floor(next() * shape.lemmas))));
  for (let i = 0; i < shape.big; i++) plan.push(BIG);
  for (let i = plan.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [plan[i], plan[j]] = [plan[j], plan[i]];
  }
  const forms = new Set<WordKey>();
  const onPage = (i: number, drawn: PageRef): PageRef =>
    (shape.onPage !== undefined && i < shape.onPage.lookups ? { kind: 'web', url: shape.onPage.url, title: 'Trang đo' } : drawn);
  const pages: PageRef[] = Array.from({ length: 2000 }, (_, i) =>
    (i % 10 === 0 ? { kind: 'pdf', fingerprint: `fp${i}`, url: null, title: `Tài liệu ${i}`, pageIndex: i % 7 } : { kind: 'web', url: `https://bao.example/bai-${i}?utm_source=feed`, title: `Bài báo ${i}` }));
  for (const [i, lemma] of plan.entries()) {
    const at = (T0 + Math.floor((i / plan.length) * SPAN_MS)) as Timestamp;
    const id: LookupId = newLookupId(at);
    const isBig = lemma === BIG;
    const passage = next() < 0.05 && !isBig;
    const form = passage ? '' : next() < 0.7 ? lemma : `${lemma}${['s', 'ed', 'ing'][Math.floor(next() * 3)]}`;
    const text = passage ? filler(12, next) : form;
    const sentence = `${filler(8, next)} ${text} ${filler(8, next)} câu ${Math.floor(next() * 40)}.`;
    const paragraph = `${filler(40, next)} ${sentence} ${filler(40, next)}`;
    const answer: Answer | null = next() >= (shape.answered ?? 0.95) ? null : passage
      ? { kind: 'passage', contract: 'passage@1', translation: filler(30, next), sections: [{ key: 'notes', label: 'Ghi chú', text: filler(60, next) }] }
      : { kind: 'word', contract: 'word@1', meaning: `nghĩa của ${form}`, lemma, sections: [{ key: 'explanation', label: 'Giải thích', text: filler(60, next) }, { key: 'example', label: 'Ví dụ', text: filler(30, next) }] };
    const base = {
      id, capturedAt: at, committedAt: (at + 500) as Timestamp, text, context: { sentence, paragraph, before: filler(25, next), after: filler(25, next) },
      page: onPage(i, pages[Math.floor(next() * pages.length)]!), anchor: { exact: text, prefix: filler(4, next), suffix: filler(4, next) }, answer, aiError: null,
      receipt: answer === null ? null : { payer: 'personal_quota', provider: 'anthropic', model: 'claude-haiku-5-5', usage: { input: 900, output: 300, cacheRead: 0, cacheWrite: 0 }, costMicroUsd: 120 },
      reusedFrom: null, rev: nextRev(), hidden: next() < 0.03 && !isBig,
    } as const;
    const lookup: Lookup = passage ? { ...base, mode: 'passage', lemma: null } : { ...base, mode: 'word', lemma };
    push({ type: 'lookup', value: lookup });
    if (next() < 0.01 && !isBig) push({ type: 'lookup.erased', value: { id, rev: nextRev(), erasedAt: (at + 1000) as Timestamp } });
    if (!passage) forms.add(form as WordKey);
  }
  for (let i = 0; i < shape.lemmas; i += 2) {
    push({ type: 'word', value: { lemma: lemmaKey(nameOf(i)), rev: nextRev(), status: WORD_STATUSES[i % 3] } satisfies Word });
  }
  for (const form of forms) {
    push({ type: 'dictionary', value: {
      wordKey: form, rev: nextRev(), sources: ['google_gtx'], translation: `dịch ${form}`, phonetic: `/${form}/`,
      senses: [{ pos: 'verb', terms: [form] }], definitions: [], fetchedAt: T0 as Timestamp,
    } satisfies DictionaryEntry });
  }
  for (let i = 0; i < 40; i++) {
    push({ type: 'ignore', value: { scope: i % 2 === 0 ? 'host' : 'page', value: i % 2 === 0 ? `host${i}.example` : `https://bao.example/bai-${i}`, subdomains: i % 4 === 0, ignored: i % 3 !== 0, rev: nextRev() } satisfies IgnoreRule });
  }
  return entities;
}

export function seedVault(file: string, shape: VaultShape): UserId {
  const store = openSqliteStore(file);
  try {
    const user = testerOf(store);
    putEntities(store, user, vaultEntities(shape));
    return user;
  } finally {
    store.close();
  }
}

/** A small PNG that looks like a screenshot of an article: a bar, lines of text and a red mark, in the colors of `tone`. */
export function screenshotPng(width: number, height: number, tone: number): Uint8Array {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  const paint = (x0: number, y0: number, w: number, h: number, rgb: [number, number, number]) => {
    for (let y = Math.max(0, y0); y < Math.min(height, y0 + h); y++) {
      for (let x = Math.max(0, x0); x < Math.min(width, x0 + w); x++) rows.set(rgb, y * (width * 3 + 1) + 1 + x * 3);
    }
  };
  paint(0, 0, width, height, [250, 247, 242]);
  paint(0, 0, width, 36, [40 + tone * 20, 44, 52]);
  for (let line = 0; line * 22 + 64 < height - 20; line++) paint(32, 64 + line * 22, width - 64 - ((line * 37 + tone * 53) % 160), 10, [205, 200, 192]);
  paint(120 + tone * 40, 108, 90, 14, [200, 35, 40]);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]));
}
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const APP: ReportDetail[] = [
  { key: 'meng', value: '0.4.0 (Chrome Web Store)' }, { key: 'browser', value: 'Chrome 158 · macOS' }, { key: 'interface', value: 'Tiếng Việt · 1512×982' },
];
const SAMPLES: Array<Pick<StoredReport, 'kind' | 'message' | 'replyTo' | 'details'> & { shots: number; user: boolean }> = [
  {
    kind: 'bug', user: false, shots: 1, replyTo: null, message: 'Bôi đen chữ trong khung chat của Google Meet thì không thấy chấm M. Tải lại trang thì lại được.',
    details: [{ key: 'opened_from', value: 'panel' }, ...APP, { key: 'account', value: 'Khách' }, { key: 'lookup_with', value: 'Lượt của Meng: 12 / 30' }, { key: 'errors', value: 'Không có lỗi nào trong 24 giờ qua' }],
  },
  {
    kind: 'answer', user: true, shots: 0, replyTo: 'hocsinh.lop11@example.test', message: 'Chữ "bank" ở câu này là bờ sông, Meng lại giải thích là ngân hàng.',
    details: [
      { key: 'opened_from', value: 'panel' }, ...APP, { key: 'account', value: 'Tài khoản' }, { key: 'lookup_with', value: 'Lượt của Meng hôm nay: 41 / 1000' },
      { key: 'word', value: 'bank' }, { key: 'word_sentence', value: 'They had a picnic on the bank of the river.' }, { key: 'meng_said', value: '**ngân hàng**: nơi gửi và vay tiền' },
    ],
  },
  { kind: 'idea', user: true, shots: 0, replyTo: 'co.giao.anh@example.test', message: 'Cho mình xuất danh sách từ ra Anki được không? Lớp mình đang ôn bằng Anki.', details: [] },
  {
    kind: 'bug', user: true, shots: 3, replyTo: null,
    message: 'Mở file PDF bài giảng thì trang 3 bị trắng.\nCác trang khác vẫn đọc và tra được.\n\nMình gửi kèm 3 ảnh chụp.',
    details: [
      { key: 'opened_from', value: 'pdf' }, ...APP, { key: 'account', value: 'Tài khoản' }, { key: 'sync', value: 'Lần cuối 09:12Z · 0 thay đổi chờ · 0 lượt tra chờ' },
      { key: 'errors', value: '2026-12-18 08:59Z  Meng PDF  internal\n2026-12-18 09:01Z  Meng PDF  internal' },
      { key: 'selected', value: 'photosynthesis' }, { key: 'snapped', value: 'photosynthesis' }, { key: 'sentence', value: 'Plants make food by photosynthesis.' },
      { key: 'anchor', value: '…make food by ⟦photosynthesis⟧. They need…' }, { key: 'html', value: '<div class="textLayer"><span>Plants make food by </span><span>photosynthesis</span>' },
      { key: 'looked_up_at', value: '2026-12-18 09:00Z' }, { key: 'page', value: 'PDF' },
    ],
  },
  {
    kind: 'bug', user: false, shots: 0, replyTo: 'ban.doc@example.test', message: '',
    details: [{ key: 'opened_from', value: 'popup' }, ...APP, { key: 'account', value: 'Khách' }, { key: 'errors', value: '2026-12-18 07:40Z  popup  provider_unavailable' }],
  },
];

/** Reports for the admin page, newest a few minutes ago. With `long`, each is as long as `REPORT_LIMITS` lets it be, with a word that cannot break. */
export function seedReports(store: Store, count: number, long: boolean, now: number = Date.now()): void {
  const next = random(0x4e90);
  const letters = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const shots = [0, 1, 2].map((tone) => screenshotPng(640, 400, tone));
  for (let start = 0; start < count; start += 200) {
    store.write((tx) => {
      for (let i = start; i < Math.min(count, start + 200); i++) {
        const sample = SAMPLES[i % SAMPLES.length]!;
        const id = `M-${Array.from({ length: 6 }, () => letters[Math.floor(next() * letters.length)]).join('')}` as ReportId;
        if (tx.reports.has(id)) continue;
        const word = 'Siêuđộtphákhôngthểngắtdòng'.repeat(12);
        const message = long ? `${word} **${filler(10, next)}**\n${'Một câu rất dài để kiểm tra trang quản trị. '.repeat(120)}`.slice(0, REPORT_LIMITS.message) : sample.message;
        const details = long && i < 3
          ? Array.from({ length: REPORT_LIMITS.details }, (_, n) => ({ key: n === 0 ? 'html' : `field_${n}`, value: `${word}${'<span class="x">chữ</span>'.repeat(200)}`.slice(0, REPORT_LIMITS.detailValue) }))
          : sample.details;
        const images = Array.from({ length: long ? REPORT_LIMITS.images : sample.shots }, (_, n) => ({
          type: 'image/png' as const, name: long ? `${'anh-chup-man-hinh-rat-dai-'.repeat(8)}${n + 1}.png`.slice(0, REPORT_LIMITS.imageName) : `anh-chup-${n + 1}.png`, bytes: shots[n % shots.length]!,
        }));
        const bytes = 256 + JSON.stringify([sample.kind, message, sample.replyTo, details]).length + images.reduce((sum, image) => sum + image.bytes.length, 0);
        const at = (now - 4 * 60_000 - i * 3 * 3_600_000 - Math.floor(next() * 3_600_000)) as Timestamp;
        tx.reports.add({ id, at, sender: sample.user ? 'u:seed' : `g:seed-${i}`, kind: sample.kind, message, replyTo: sample.replyTo, details, images }, bytes);
      }
    });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    db: { type: 'string' }, lookups: { type: 'string', default: '50000' }, lemmas: { type: 'string' }, big: { type: 'string', default: '0' }, answered: { type: 'string', default: '0.95' },
    page: { type: 'string' }, 'on-page': { type: 'string', default: '0' }, reports: { type: 'string', default: '0' }, long: { type: 'boolean', default: false },
  } });
  if (values.db === undefined) throw new Error('usage: bun tests/reads/seed.ts --db <file> --lookups 50000 [--lemmas 8000] [--big 50000] [--answered 0.95]');
  const lookups = Number(values.lookups);
  const big = Number(values.big);
  if (!(big >= 0 && big <= lookups)) throw new Error('--big must be between 0 and --lookups');
  const lemmas = Number(values.lemmas ?? Math.max(1, Math.round((lookups - big) / 6)));
  const started = performance.now();
  const answered = Number(values.answered);
  const onPage = values.page === undefined ? undefined : { url: values.page, lookups: Number(values['on-page']) };
  const user = seedVault(values.db, { lookups, lemmas, big, answered, ...(onPage === undefined ? {} : { onPage }) });
  const reports = Number(values.reports);
  if (reports > 0) {
    const store = openSqliteStore(values.db);
    try { seedReports(store, reports, values.long); } finally { store.close(); }
  }
  console.log(JSON.stringify({ db: values.db, user, lookups, lemmas, big, answered, onPage, ms: Math.round(performance.now() - started) }));
}
