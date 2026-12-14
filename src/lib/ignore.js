// Ignore list trong chrome.storage.local, để content script đọc trực tiếp không cần background.
// Hai mức: pages (URL đã chuẩn hoá) và hosts (hostname). isIgnored nằm ở match.js vì content script cũng cần.

const EMPTY = { hosts: [], pages: [] };

export const getIgnoreList = () => chrome.storage.local.get({ ignoreList: EMPTY }).then((s) => s.ignoreList);

const save = (ignoreList) => chrome.storage.local.set({ ignoreList });

export async function addIgnore(kind, value) {
  const list = await getIgnoreList();
  if (!list[kind].includes(value)) await save({ ...list, [kind]: [...list[kind], value] });
}

export async function removeIgnore(kind, value) {
  const list = await getIgnoreList();
  await save({ ...list, [kind]: list[kind].filter((v) => v !== value) });
}
