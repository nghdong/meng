import { getSettings, saveSettings } from "../lib/settings.js";
import { addIgnore, getIgnoreList, removeIgnore } from "../lib/ignore.js";
import { el } from "./render.js";

const $ = (id) => document.getElementById(id);

const s = await getSettings();
$("apiKey").value = s.apiKey;
$("aiForWords").checked = s.aiForWords;
$("underlineAll").checked = s.underlineAll;
$("snapToWord").checked = s.snapToWord;

$("save").onclick = async () => {
  await saveSettings({
    apiKey: $("apiKey").value.trim(),
    aiForWords: $("aiForWords").checked,
    underlineAll: $("underlineAll").checked,
    snapToWord: $("snapToWord").checked,
  });
  $("status").textContent = "Đã lưu.";
  setTimeout(() => ($("status").textContent = ""), 1500);
};

function ignoreRow(kind, value) {
  const li = el("li", null, value);
  const remove = el("button", "link", "Bỏ");
  remove.onclick = async () => {
    await removeIgnore(kind, value);
    renderIgnore();
  };
  li.append(" ", remove);
  return li;
}

async function renderIgnore() {
  const list = await getIgnoreList();
  $("hosts").replaceChildren(...list.hosts.map((v) => ignoreRow("hosts", v)));
  $("pages").replaceChildren(...list.pages.map((v) => ignoreRow("pages", v)));
}

$("addHost").onsubmit = async (e) => {
  e.preventDefault();
  const host = $("host").value.trim().toLowerCase();
  if (!host) return;
  await addIgnore("hosts", host);
  $("host").value = "";
  renderIgnore();
};

renderIgnore();
