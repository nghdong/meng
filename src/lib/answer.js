// Tách câu trả lời của Claude (chế độ tra từ) thành các mục theo tiêu đề đầu dòng.
// Dùng được cả với văn bản đang stream dở: mục cuối có thể chưa đủ.

// wordPrompt (claude.js) dựng mẫu trả lời từ đây để prompt và parser luôn khớp.
// Prompt không còn yêu cầu "Nghĩa khác"; vẫn tách để hiện đúng bản ghi cũ trong lịch sử.
export const HEADER = { meaning: "Nghĩa", root: "Từ gốc", note: "Giải thích", sentence: "Dịch câu", senses: "Nghĩa khác" };
const KEY_OF = Object.fromEntries(Object.entries(HEADER).map(([key, header]) => [header, key]));
const HEADER_RE = new RegExp(`^(${Object.values(HEADER).join("|")})\\s*:\\s*(.*)$`);

// Trả về { meaning, root, note, sentence, senses: [{pos, meaning}] }, hoặc null nếu không có tiêu đề nào
// (vd. bản ghi cũ dạng "Dòng 1: …"): khi đó hiển thị nguyên văn.
export function parseWordAnswer(text) {
  const out = { meaning: "", root: "", note: "", sentence: "", senses: [] };
  let key = null;
  const lines = text.split("\n");
  // Đang stream: dòng cuối có thể là tiêu đề gõ dở ("Giải th"), bỏ qua để không dính vào mục trước.
  const last = lines[lines.length - 1].trim();
  if (last && Object.values(HEADER).some((h) => h.startsWith(last))) lines.pop();
  for (const raw of lines) {
    let line = raw.trim();
    const m = line.match(HEADER_RE);
    if (m) {
      key = KEY_OF[m[1]];
      line = m[2];
      if (key !== "senses") out[key] = "";
    }
    if (!key || !line) continue;
    if (key === "senses") addSense(out.senses, line);
    else out[key] += (out[key] ? " " : "") + line;
  }
  // Mới stream được nửa tiêu đề đầu tiên: trả mục rỗng thay vì hiện nguyên văn.
  return key || !lines.join("").trim() ? out : null;
}

// Nghĩa chính của bản ghi: Claude trước, rồi từ điển. Rỗng nếu chưa có (dịch đoạn và bản ghi cũ chỉ có nguyên văn r.ai).
export function meaningOf(r) {
  const parsed = r.mode === "word" && r.ai ? parseWordAnswer(r.ai) : null;
  return parsed?.meaning || r.dictionary?.translation || "";
}

function addSense(list, line) {
  line = line.replace(/^[-•*]\s*/, "");
  const i = line.indexOf(":");
  if (i > 0 && i < 20) list.push({ pos: line.slice(0, i).trim(), meaning: line.slice(i + 1).trim() });
  else list.push({ pos: "", meaning: line });
}
