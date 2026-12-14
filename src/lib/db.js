// Lưu lịch sử tra trong IndexedDB. Dùng chung cho background và các trang của extension.
// Store `lookups` cũng là cache: từ điển dùng lại theo từ, kết quả Claude dùng lại khi cùng từ và cùng câu.
//
// Bản ghi lookup:
// { id, createdAt, mode: "word"|"paragraph", text,
//   pageUrl: string,                       // URL đã chuẩn hoá (normalizeUrl), khoá theo trang
//   word: string|undefined,                // text viết thường, chỉ có ở chế độ tra từ
//   root: string,                          // "Từ gốc" Claude trả về, rỗng nếu chưa có
//   selector: { exact, prefix, suffix }|null, // kiểu TextQuoteSelector, trên văn bản ghép của trang;
//                                          // bản ghi cũ không có thì tìm lại bằng context.sentence
//   reusedFrom: number|undefined,          // id bản ghi đã lấy lại kết quả Claude (không gọi API)
//   dictionary: {...}|null, ai: string, aiModel: string, error: string,
//   prompt: { model, system, user }|null,   // nguyên văn gửi Claude
//   usage: { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens }|null,
//   context: { url, title, sentence, paragraph, before, after } }

import "./match.js";

const { normalizeUrl } = globalThis.MengMatch;

const DB_NAME = "meng";
const DB_VERSION = 2;
const STORE = "lookups";

const wordKey = (text) => text.toLowerCase().trim();
const wordOf = (r) => (r.mode === "word" ? wordKey(r.text) : undefined);

let connection = null; // Promise của kết nối dùng chung; service worker bị tắt thì mất cùng nó

function open() {
  return (connection ||= new Promise((resolve, reject) => {
    const reset = () => (connection = null);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      if (e.oldVersion < 1) {
        const created = req.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
        created.createIndex("createdAt", "createdAt");
        created.createIndex("text", "text");
      }
      if (e.oldVersion < 2) {
        const store = req.transaction.objectStore(STORE);
        store.createIndex("pageUrl", "pageUrl");
        store.createIndex("word", "word");
        store.openCursor().onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (!cursor) return;
          const r = cursor.value;
          cursor.update({ ...r, pageUrl: normalizeUrl(r.context?.url), word: wordOf(r) });
          cursor.continue();
        };
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = reset;
      // Đóng ngay để không chặn lần nâng phiên bản ở context khác.
      db.onversionchange = () => {
        db.close();
        reset();
      };
      resolve(db);
    };
    req.onerror = () => {
      reset();
      reject(req.error);
    };
  }));
}

function run(mode, fn) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
      })
  );
}

// Báo cho content script và side panel biết bản ghi đã đổi. pageUrl null nghĩa là có thể đổi ở mọi trang.
const touched = (pageUrl) => chrome.storage.local.set({ lookupsRev: { at: Date.now(), pageUrl } });

const newestFirst = (rows) => rows.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);

export async function addLookup(record) {
  const pageUrl = normalizeUrl(record.context?.url);
  const id = await run("readwrite", (s) =>
    s.add({ createdAt: Date.now(), pageUrl, word: wordOf(record), ...record })
  );
  await touched(pageUrl);
  return id;
}

export async function deleteLookup(id) {
  const record = await run("readwrite", (s) => {
    const req = s.get(id);
    s.delete(id);
    return req;
  });
  await touched(record?.pageUrl ?? null);
}

export async function deleteByPage(pageUrl) {
  await run("readwrite", (s) => {
    const req = s.index("pageUrl").openKeyCursor(IDBKeyRange.only(pageUrl));
    req.onsuccess = () => {
      if (!req.result) return;
      s.delete(req.result.primaryKey);
      req.result.continue();
    };
    return req;
  });
  await touched(pageUrl);
}

export async function deleteAll() {
  await run("readwrite", (s) => s.clear());
  await touched(null);
}

export const listLookups = () => run("readonly", (s) => s.getAll()).then(newestFirst);

export const listByPage = (pageUrl) =>
  run("readonly", (s) => s.index("pageUrl").getAll(pageUrl)).then(newestFirst);

export const listByWord = (text) =>
  run("readonly", (s) => s.index("word").getAll(wordKey(text))).then(newestFirst);
