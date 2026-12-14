import { listLookups, deleteLookup, deleteByPage, deleteAll } from "../lib/db.js";
import { getHidden, setHidden } from "../lib/hidden.js";
import { meaningOf } from "../lib/answer.js";
import { formatUsage } from "../lib/usage.js";
import { el, recordBody, senseLine, sentenceQuote } from "./render.js";
import "../lib/match.js";

const { historyKey, collapseSpots } = globalThis.MengMatch;

const $ = (id) => document.getElementById(id);
let rows = [];
let groups = []; // [{ key, records, spots }], mỗi nhóm là một từ hoặc một đoạn; rows mới nhất trước nên nhóm cũng vậy
let hidden = new Set();
const cards = new Map(); // khoá nhóm → thẻ đã dựng, để lọc lại không phải dựng lại.

function buildGroups() {
  const map = new Map();
  for (const r of rows) {
    const key = historyKey(r);
    if (!map.has(key)) map.set(key, { key, records: [] });
    map.get(key).records.push(r);
  }
  for (const g of map.values()) g.spots = collapseSpots(g.records);
  return [...map.values()];
}

function pageLink(r) {
  const link = el("a", null, r.context?.title || r.context?.url || "");
  link.href = r.context?.url || "#";
  link.target = "_blank";
  return link;
}

function deleteButton(r) {
  const del = el("button", "link", "Xoá");
  del.onclick = async () => {
    await deleteLookup(r.id);
    await reload();
  };
  return del;
}

// Dòng thời gian, nguồn và nút xoá của một chỗ. Xoá chỉ xoá bản đang hiện vì bản ghi còn là cache Claude.
function metaLine({ best: r, records }) {
  const meta = el("div", "meta");
  meta.append(new Date(r.createdAt).toLocaleString("vi-VN"), " · ", pageLink(r), " · ", deleteButton(r));
  if (records.length > 1) meta.append(` · tra ${records.length} lần ở câu này`);
  return meta;
}

// Chỗ khác trong nhóm: chỉ nghĩa, câu ngữ cảnh và nguồn. Nghĩa có thể khác vì ngữ cảnh khác.
function olderRow(spot) {
  const r = spot.best;
  const row = el("div", "older");
  if (r.mode === "word") {
    row.append(el("div", null, meaningOf(r) || (r.error ? "Lỗi AI: " + r.error : "Chưa có nghĩa")));
    if (r.context?.sentence) row.append(sentenceQuote(r));
  }
  row.append(metaLine(spot));
  return row;
}

// Thẻ của một nhóm: hiện đầy đủ chỗ tra mới nhất, các chỗ khác gói trong "N lần tra trước".
function card({ key, spots }) {
  const [latest, ...older] = spots;
  const r = latest.best;
  const isHidden = hidden.has(key);
  const c = el("article", `card${isHidden ? " hidden-item" : ""}`);

  const top = el("div", "card-top");
  top.append(el("span", `tag ${r.mode}`, r.mode === "word" ? "Từ" : "Đoạn"));
  top.append(el("strong", "text", r.text));
  if (r.dictionary?.phonetic) top.append(el("span", "hint", r.dictionary.phonetic));
  if (older.length) top.append(el("span", "count", `${spots.length} lần`));
  if (isHidden) top.append(el("span", "hint", "đã ẩn"));
  c.append(top);

  if (r.dictionary?.translation) {
    const terms = r.dictionary.senses.map(senseLine).join(" · ");
    c.append(el("div", "dict", r.dictionary.translation + (terms ? `  (${terms})` : "")));
  }
  c.append(recordBody(r));

  if (r.usage) c.append(el("div", "tokens", `${r.aiModel} · ${formatUsage(r.usage)}`));

  if (r.prompt) {
    const details = el("details", "prompt");
    details.append(el("summary", null, "Prompt gửi đi"));
    details.append(el("div", "prompt-label", "system"), el("pre", null, r.prompt.system));
    details.append(el("div", "prompt-label", "user"), el("pre", null, r.prompt.user));
    c.append(details);
  }

  const meta = metaLine(latest);
  const hide = el("button", "link plain", isHidden ? "Bỏ ẩn" : "Ẩn");
  hide.title = isHidden ? "Hiện lại trong danh sách" : "Ẩn khỏi danh sách (vd. đã thuộc). Dữ liệu vẫn giữ.";
  hide.onclick = async () => {
    await setHidden(key, !isHidden);
    hidden = await getHidden();
    cards.delete(key);
    render();
  };
  meta.append(" · ", hide);
  c.append(meta);

  if (older.length) {
    const details = el("details", "older-list");
    details.append(el("summary", null, `${older.length} lần tra trước`));
    details.append(...older.map(olderRow));
    c.append(details);
  }
  return c;
}

function cardFor(g) {
  if (!cards.has(g.key)) cards.set(g.key, card(g));
  return cards.get(g.key);
}

const matches = (r, q) =>
  [r.text, r.ai, r.dictionary?.translation, r.context?.sentence].some((v) => v?.toLowerCase().includes(q));

function render() {
  const q = $("q").value.trim().toLowerCase();
  const mode = $("filter").value;
  const showHidden = $("showHidden").checked;
  const shown = groups.filter(
    (g) =>
      (showHidden || !hidden.has(g.key)) &&
      (!mode || g.records[0].mode === mode) &&
      (!q || g.records.some((r) => matches(r, q)))
  );
  // Tra ở nhiều câu thường là từ chưa nhớ được; cùng số lần thì nhóm tra gần đây hơn đứng trước.
  if ($("sort").value === "count") shown.sort((a, b) => b.spots.length - a.spots.length);
  const hiddenCount = groups.filter((g) => hidden.has(g.key)).length;
  const sum = (k) => rows.reduce((n, r) => n + (r.usage?.[k] || 0), 0);
  const total = { input_tokens: sum("input_tokens"), output_tokens: sum("output_tokens") };
  const lookups = groups.reduce((n, g) => n + g.spots.length, 0);
  $("count").textContent =
    `${shown.length} / ${groups.length} mục · ${lookups} lần tra` +
    (hiddenCount ? ` · ${hiddenCount} đã ẩn` : "") +
    ` · Tổng: ${formatUsage(total)}`;
  $("list").replaceChildren(...shown.map(cardFor));
}

function renderPages() {
  const pages = new Map();
  for (const r of rows) {
    const page = pages.get(r.pageUrl) || { title: r.context?.title || r.pageUrl, count: 0 };
    pages.set(r.pageUrl, { ...page, count: page.count + 1 });
  }
  const chosen = $("page").value;
  $("page").replaceChildren(
    ...[...pages].map(([url, { title, count }]) => {
      const option = el("option", null, `${title} (${count})`);
      option.value = url;
      return option;
    })
  );
  if (pages.has(chosen)) $("page").value = chosen;
  $("deletePage").disabled = $("deleteAll").disabled = !rows.length;
}

async function reload() {
  [rows, hidden] = await Promise.all([listLookups(), getHidden()]);
  groups = buildGroups();
  cards.clear();
  render();
  renderPages();
}

$("q").oninput = render;
$("filter").onchange = render;
$("showHidden").onchange = render;
$("sort").onchange = render;
$("export").onclick = () => {
  const blob = new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" });
  const a = el("a");
  a.href = URL.createObjectURL(blob);
  a.download = `meng-history-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
};

$("deletePage").onclick = async () => {
  const url = $("page").value;
  const count = rows.filter((r) => r.pageUrl === url).length;
  if (!confirm(`Xoá hẳn ${count} mục của trang này? Không khôi phục được.`)) return;
  await deleteByPage(url);
  await reload();
};
$("deleteAll").onclick = async () => {
  if (!confirm(`Xoá hẳn toàn bộ ${rows.length} mục? Không khôi phục được.`)) return;
  await deleteAll();
  await reload();
};

await reload();
