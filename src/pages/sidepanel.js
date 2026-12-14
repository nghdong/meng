// Side panel: liệt kê từ đã tra của trang đang mở, hoặc của mọi trang.
// Không xin quyền "tabs": URL và vị trí lấy từ content script của tab (giao thức ở src/background/index.js).
import { deleteLookup, listByPage, listLookups } from "../lib/db.js";
import { meaningOf } from "../lib/answer.js";
import { addIgnore, removeIgnore } from "../lib/ignore.js";
import { el, recordBody, senseLine } from "./render.js";
import "../lib/match.js";

const { groupKey, collapseSpots } = globalThis.MengMatch;

const $ = (id) => document.getElementById(id);
const { id: windowId } = await chrome.windows.getCurrent();

let tabId = null;
let page = null; // kết quả meng_state, null nếu tab không có content script (vd. chrome://)
let rows = [];
let view = "page";
let selected = null; // khoá nhóm đang mở chi tiết
const navInfo = new Map(); // khoá nhóm → "vị trí/tổng" sau lần ↑↓ gần nhất

const send = (msg, tab = tabId) => chrome.tabs.sendMessage(tab, msg, { frameId: 0 }).catch(() => null);

async function refresh() {
  page = tabId ? await send({ type: "meng_state" }) : null;
  rows = view === "all" ? await listLookups() : page ? await listByPage(page.pageUrl) : [];
  render();
}

let refreshTimer = null;
function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 80);
}

// ---------- Dữ liệu ----------

const clip = (text, cap) => (text.length <= cap ? text : text.slice(0, cap) + "…");

const meaningLine = (r) => meaningOf(r) || (r.ai && clip(r.ai, 80)) || "Chưa có nghĩa";

const onPage = (r) => r.pageUrl === page?.pageUrl;
// Biết chắc không còn trên trang chỉ khi trang đã quét (bị ignore thì không quét).
const isMissing = (r) => onPage(r) && !!page.scanned && !(r.id in page.positions);

function buildItems() {
  const items = new Map();
  for (const r of rows) {
    const key = groupKey(r);
    if (!items.has(key)) items.set(key, { key, label: r.root || r.text, records: [] });
    items.get(key).records.push(r);
  }
  const list = [...items.values()];
  for (const item of list) {
    item.at = Math.min(...item.records.map((r) => page?.positions[r.id] ?? Infinity));
    item.shown = collapseSpots(item.records).map((s) => s.best); // tra lại cùng câu chỉ hiện bản đầy đủ nhất
    item.count = page?.counts?.[item.key];
  }
  if (view === "page" && page?.scanned) list.sort((a, b) => a.at - b.at);
  return list;
}

// ---------- Hiển thị ----------

function pageBar() {
  const bar = $("pageBar");
  bar.replaceChildren();
  if (!page) {
    bar.append(el("span", "hint", "Không đọc được tab này. Tải lại trang nếu vừa cài Meng."));
    return;
  }
  bar.append(el("div", "page-title", page.title || page.pageUrl));
  const row = el("div", "actions");
  if (page.ignored) {
    const show = el("button", null, "Hiện lại đánh dấu");
    show.onclick = async () => {
      await removeIgnore("pages", page.pageUrl);
      await removeIgnore("hosts", hostOf(page.pageUrl));
    };
    row.append(el("span", "hint", "Đang ẩn đánh dấu"), show);
  } else {
    const hidePage = el("button", null, "Ẩn đánh dấu trang này");
    hidePage.onclick = () => addIgnore("pages", page.pageUrl);
    const hideHost = el("button", null, "Ẩn cả website");
    hideHost.onclick = () => addIgnore("hosts", hostOf(page.pageUrl));
    row.append(hidePage, hideHost);
  }
  bar.append(row);
}

const hostOf = (url) => new URL(url).hostname;

function meaningRows(item) {
  const ul = el("ul", "meanings");
  const seen = new Set();
  for (const r of item.shown) {
    const status = isMissing(r) ? "Không còn trên trang" : onPage(r) ? "đã tra" : "";
    const meaning = meaningLine(r);
    const key = `${meaning}|${status}|${r.pageUrl}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const li = el("li", isMissing(r) ? "missing" : null, meaning);
    if (status) li.append(` · ${status}`);
    else {
      const link = el("a", null, clip(r.context?.title || r.pageUrl, 40));
      link.href = "#";
      link.onclick = (e) => {
        e.preventDefault();
        openRecord(r);
      };
      li.append(" · ", link);
    }
    ul.append(li);
  }
  if (item.count && item.count.total > item.count.looked) {
    ul.append(el("li", "open", `${item.count.total - item.count.looked} chỗ khác · chưa tra`));
  }
  return ul;
}

function navButtons(item) {
  const frag = document.createDocumentFragment();
  for (const [label, dir] of [["↑", -1], ["↓", 1]]) {
    const b = el("button", "nav", label);
    b.title = dir < 0 ? "Chỗ trước" : "Chỗ sau";
    b.onclick = async () => {
      if (selected !== item.key) select(item.key);
      const res = await send({ type: "meng_nav", key: item.key, dir });
      navInfo.set(item.key, res?.total ? `đang ở ${res.index}/${res.total}` : "không có chỗ nào đang hiện");
      render();
    };
    frag.append(b);
  }
  return frag;
}

function itemRow(item) {
  const box = el("article", `item${item.key === selected ? " open-item" : ""}`);
  box.dataset.key = item.key;
  const top = el("div", "item-top");
  const name = el("button", "word", clip(item.label, 60));
  name.onclick = () => {
    select(selected === item.key ? null : item.key);
    render();
  };
  top.append(name);
  if (item.count) top.append(el("span", "count", `${item.count.looked}/${item.count.total}`), navButtons(item));
  box.append(top);
  box.append(meaningRows(item));
  if (navInfo.has(item.key)) box.append(el("div", "hint", navInfo.get(item.key)));
  if (item.key === selected) box.append(...item.shown.map(detail));
  return box;
}

function detail(r) {
  const c = el("div", "detail");
  if (r.mode === "paragraph") c.append(el("div", "hint", clip(r.text, 200)));
  if (r.dictionary?.translation) {
    const top = el("div", "dict");
    top.append(r.dictionary.translation);
    if (r.dictionary.phonetic) top.append(" ", el("span", "hint", r.dictionary.phonetic));
    c.append(top);
    for (const s of r.dictionary.senses || []) {
      c.append(el("div", "hint", senseLine(s)));
    }
  }
  c.append(recordBody(r));

  const meta = el("div", "meta", new Date(r.createdAt).toLocaleString("vi-VN"));
  c.append(meta);
  const actions = el("div", "actions");
  if (isMissing(r)) {
    actions.append(el("span", "hint", "Không còn trên trang"));
  } else {
    const go = el("button", null, onPage(r) ? "Cuộn tới" : "Mở trang");
    go.onclick = () => openRecord(r);
    actions.append(go);
  }
  const del = el("button", "link", "Xoá");
  del.onclick = () => deleteLookup(r.id);
  actions.append(del);
  c.append(actions);
  return c;
}

function render() {
  pageBar();
  $("viewPage").classList.toggle("on", view === "page");
  $("viewAll").classList.toggle("on", view === "all");
  const list = buildItems();
  const empty = view === "page" ? "Chưa tra từ nào trên trang này." : "Chưa tra từ nào.";
  $("items").replaceChildren(...(list.length ? list.map(itemRow) : [el("p", "hint", empty)]));
}

// ---------- Thao tác ----------

function select(key) {
  selected = key;
  if (tabId) send({ type: "meng_focus", key });
}

const clearFocus = () => {
  if (tabId && selected) send({ type: "meng_focus", key: null });
};

// Trang đang mở ở tab nào đó thì chuyển sang tab ấy; chưa mở thì mở rồi để content script cuộn sau khi quét xong.
async function openRecord(r) {
  if (onPage(r)) {
    await send({ type: "meng_goto", id: r.id });
    return;
  }
  const tabs = await chrome.tabs.query({});
  const urls = await Promise.all(tabs.map((tab) => send({ type: "meng_url" }, tab.id)));
  const tab = tabs[urls.indexOf(r.pageUrl)];
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    await send({ type: "meng_goto", id: r.id }, tab.id);
    return;
  }
  await chrome.storage.session.set({ pendingGoto: { pageUrl: r.pageUrl, id: r.id } });
  await chrome.tabs.create({ url: r.context?.url || r.pageUrl });
}

function setTab(id) {
  if (id === tabId) return;
  clearFocus();
  tabId = id;
  selected = null;
  navInfo.clear();
  refresh();
}

async function focusRecord(id) {
  await refresh();
  const r = rows.find((x) => x.id === id);
  if (!r) return;
  select(groupKey(r));
  render();
  document.querySelector(`[data-key="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "start" });
}

$("viewPage").onclick = () => {
  view = "page";
  refresh();
};
$("viewAll").onclick = () => {
  view = "all";
  refresh();
};

chrome.tabs.onActivated.addListener((info) => {
  if (info.windowId === windowId) setTab(info.tabId);
});
chrome.tabs.onUpdated.addListener((id, info) => {
  if (id === tabId && info.status === "complete") refreshSoon();
});
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "page_changed" && sender.tab?.id === tabId) refreshSoon();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.lookupsRev || changes.ignoreList) refreshSoon();
  if (changes.panelFocus?.newValue) focusRecord(changes.panelFocus.newValue.id);
});
// Đóng panel thì bỏ tô sáng trên trang.
window.addEventListener("pagehide", clearFocus);

const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
tabId = active?.id || null;
await refresh();

// Mở panel bằng "Chi tiết" trên popup hover: chọn sẵn mục đó.
const { panelFocus } = await chrome.storage.local.get("panelFocus");
if (panelFocus && Date.now() - panelFocus.at < 5000) focusRecord(panelFocus.id);
