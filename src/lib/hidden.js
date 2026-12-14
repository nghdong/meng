// Mục đã ẩn ở trang lịch sử (vd. từ đã thuộc): danh sách khoá historyKey trong chrome.storage.local.
// Chỉ ẩn khỏi danh sách, bản ghi trong IndexedDB giữ nguyên vì store `lookups` cũng là cache kết quả Claude.
// Lần tra mới của cùng từ vẫn nằm trong mục đã ẩn, vì khoá theo từ chứ không theo bản ghi.

export const getHidden = () => chrome.storage.local.get({ hiddenKeys: [] }).then((s) => new Set(s.hiddenKeys));

export async function setHidden(key, hidden) {
  const keys = await getHidden();
  if (hidden) keys.add(key);
  else keys.delete(key);
  await chrome.storage.local.set({ hiddenKeys: [...keys] });
}
