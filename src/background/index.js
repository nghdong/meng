import { lookupWord } from "./dictionary.js";
import { buildPrompt, streamExplain } from "./claude.js";
import { addLookup, deleteLookup, listByPage, listByWord } from "../lib/db.js";
import { meaningOf, parseWordAnswer } from "../lib/answer.js";
import { getSettings } from "../lib/settings.js";
import { formatUsage } from "../lib/usage.js";
import "../lib/match.js";

const { groupKey, normalizeUrl, sameSelector } = globalThis.MengMatch;

// Bấm icon extension → mở side panel. Trang lịch sử mở từ side panel.
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

// Content script mở port "lookup", gửi một yêu cầu {mode, text, context, selector, force}.
// Background trả về song song dict (tra từ) và (ai_word* | ai_delta*) → ai_done | ai_skipped | error;
// saved luôn đến cuối cùng.
// ai_word (tra từ): {data: các mục đã tách hoặc null, text: toàn bộ văn bản tới lúc đó}.
// ai_done: {usageText: dòng token và chi phí đã định dạng}.
// saved: {id}; thêm existing: true khi trùng hoàn toàn với chỗ đã tra: các tin trên là kết quả cũ, không có bản ghi mới.
// Chỗ đã tra mà chưa có kết quả Claude (lần trước lỗi hoặc chưa có key) thì tra mới, trừ khi lúc này cũng không gọi được Claude.
// Dùng lại kết quả: store lookups là cache, từ điển theo từ, Claude theo từ + câu. force (nút "Tra lại") bỏ qua mọi cache.
//
// Tin một lượt:
//   content → background: page_records {pageUrl} → {records: [bản rút gọn, xem toView], gotoId};
//     unsave {id}; open_options; open_side_panel {id}
//   content → side panel: page_changed (số liệu trang vừa đổi)
//   side panel → content (frame 0): meng_state → {pageUrl, title, ignored, scanned, positions, counts};
//     meng_url → pageUrl; meng_focus {key}; meng_nav {key, dir} → {index, total}; meng_goto {id}
//
// Không qua message: chrome.storage.local giữ lookupsRev (bản ghi đổi), ignoreList, underlineAll, snapToWord, panelFocus
// (hover "Chi tiết" chọn sẵn mục trong side panel); chrome.storage.session giữ pendingGoto (cuộn tới sau khi mở trang).
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "lookup") return;
  port.onMessage.addListener((req) => handleLookup(port, req));
});

// Trùng hoàn toàn với chỗ đã tra. Bản ghi cũ không có selector thì so chữ và câu.
function sameSpot(r, { text, context, selector }) {
  if (r.selector && selector) return sameSelector(r.selector, selector);
  return r.text === text && r.context?.sentence === context.sentence;
}

const wordMsg = (text) => ({ type: "ai_word", data: parseWordAnswer(text), text });

function sendSavedAi(send, r, usageText) {
  send(r.mode === "word" ? wordMsg(r.ai) : { type: "ai_delta", text: r.ai });
  send({ type: "ai_done", usageText });
}

// Gửi lại kết quả đã lưu theo đúng giao thức, popup không cần biết đây là kết quả cũ.
// skipReason: lý do lúc này không gọi Claude, dùng khi bản ghi không có kết quả Claude.
function replay(send, r, skipReason) {
  if (r.mode === "word") send({ type: "dict", data: r.dictionary });
  if (r.ai) sendSavedAi(send, r, "Kết quả đã lưu, không gọi API");
  else send({ type: "ai_skipped", reason: skipReason });
  send({ type: "saved", id: r.id, existing: true });
}

async function handleLookup(port, { mode, text, context, selector, force }) {
  let closed = false;
  port.onDisconnect.addListener(() => (closed = true));
  const send = (msg) => !closed && port.postMessage(msg);

  const settings = await getSettings();
  const wantAi = mode === "paragraph" || settings.aiForWords;
  const skipReason = !wantAi ? "off" : !settings.apiKey ? "no_key" : null;

  if (!force) {
    const onPage = await listByPage(normalizeUrl(context.url));
    const same = onPage.find((r) => sameSpot(r, { text, context, selector }) && (r.ai || skipReason));
    if (same) return replay(send, same, skipReason);
  }

  // prompt: nguyên văn gửi Claude; usage: số token vào/ra (để debug).
  const record = {
    mode, text, context, selector, root: "",
    dictionary: null, ai: "", aiModel: "", error: "", prompt: null, usage: null,
  };
  const sameWord = mode === "word" && !force ? await listByWord(text) : [];

  // Từ điển và Claude độc lập nhau: chạy song song để Claude không phải chờ nguồn từ điển chậm.
  const cachedDict = sameWord.find((r) => r.dictionary)?.dictionary;
  const dictDone =
    mode === "word" &&
    Promise.resolve(cachedDict || lookupWord(text)).then((data) => {
      record.dictionary = data;
      send({ type: "dict", data });
    });

  const cachedAi = sameWord.find((r) => r.ai && r.context?.sentence === context.sentence);
  if (!wantAi) {
    send({ type: "ai_skipped", reason: "off" });
  } else if (cachedAi) {
    record.ai = cachedAi.ai;
    record.aiModel = cachedAi.aiModel;
    record.root = cachedAi.root;
    record.reusedFrom = cachedAi.id;
    sendSavedAi(send, cachedAi, "Dùng lại kết quả đã lưu, không gọi Claude");
  } else if (!settings.apiKey) {
    send({ type: "ai_skipped", reason: "no_key" });
  } else {
    try {
      record.prompt = buildPrompt({ mode, text, context });
      record.aiModel = record.prompt.model;
      // Tra từ: gửi bản đã tách mục (ai_word) sau mỗi mảnh để popup hiển thị theo khối.
      const onDelta =
        mode === "word"
          ? (_, full) => !closed && send(wordMsg(full))
          : (delta) => send({ type: "ai_delta", text: delta });
      const result = await streamExplain(record.prompt, settings, onDelta);
      record.ai = result.text;
      record.usage = result.usage;
      if (mode === "word") record.root = (parseWordAnswer(result.text)?.root || "").toLowerCase();
      send({ type: "ai_done", usageText: formatUsage(result.usage) });
    } catch (err) {
      record.error = err.message;
      if (err.usage) record.usage = err.usage;
      send({ type: "error", message: err.message });
    }
  }

  await dictDone;

  // Lưu cả khi AI lỗi (giữ prompt và lỗi để debug).
  if (record.dictionary || record.prompt || record.ai) {
    const id = await addLookup(record);
    send({ type: "saved", id });
  }
}

// Bản rút gọn gửi cho content script: đủ để gạch chân và hiện hover mà không cần hỏi lại.
function toView(r) {
  return {
    id: r.id,
    mode: r.mode,
    text: r.text,
    key: groupKey(r),
    root: r.root || "",
    selector: r.selector || null,
    sentence: r.context?.sentence || "",
    meaning: meaningOf(r) || r.ai,
    translation: r.dictionary?.translation || "",
    phonetic: r.dictionary?.phonetic || "",
    senses: (r.dictionary?.senses || []).slice(0, 3),
  };
}

async function pageRecords(pageUrl) {
  const rows = await listByPage(pageUrl);
  const { pendingGoto } = await chrome.storage.session.get("pendingGoto");
  const match = pendingGoto?.pageUrl === pageUrl;
  if (match) await chrome.storage.session.remove("pendingGoto");
  return { records: rows.reverse().map(toView), gotoId: match ? pendingGoto.id : null };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "page_records") {
    pageRecords(msg.pageUrl).then(sendResponse);
    return true;
  }
  // Xoá nhanh bản ghi vừa lưu (nút "Bỏ lưu" trên popup).
  if (msg?.type === "unsave") {
    deleteLookup(msg.id).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg?.type === "open_options") {
    chrome.runtime.openOptionsPage();
  }
  // Mở trước mọi await: sidePanel.open chỉ chạy trong lúc còn thao tác của người dùng.
  if (msg?.type === "open_side_panel") {
    chrome.sidePanel.open({ tabId: sender.tab.id });
    chrome.storage.local.set({ panelFocus: { id: msg.id, at: Date.now() } });
  }
});
