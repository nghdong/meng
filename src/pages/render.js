// Phần dựng giao diện dùng chung cho trang lịch sử, cài đặt và side panel.
import { parseWordAnswer } from "../lib/answer.js";

export function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function highlight(sentence, word) {
  const frag = document.createDocumentFragment();
  const i = sentence.toLowerCase().indexOf(word.toLowerCase());
  if (i < 0) {
    frag.append(sentence);
    return frag;
  }
  frag.append(sentence.slice(0, i), el("mark", null, sentence.slice(i, i + word.length)), sentence.slice(i + word.length));
  return frag;
}

export function sentenceQuote(r) {
  const quote = el("blockquote");
  quote.append(highlight(r.context.sentence, r.text));
  return quote;
}

// Tra từ: hiện theo mục (Nghĩa / Giải thích / Dịch câu, bản ghi cũ có thêm Nghĩa khác); bản ghi cũ hơn hoặc dịch đoạn thì nguyên văn.
function aiBlock(r) {
  const data = r.mode === "word" ? parseWordAnswer(r.ai) : null;
  if (!data) return el("div", "ai", r.ai);
  const box = el("div", "ai-parsed");
  if (data.meaning) box.append(el("div", "ai-meaning", data.meaning));
  if (data.note) box.append(el("div", "hint", data.note));
  if (data.sentence) box.append(el("div", "ai-sentence", data.sentence));
  if (data.senses.length) {
    const ul = el("ul", "senses");
    for (const s of data.senses) {
      const li = el("li");
      if (s.pos) li.append(el("em", "pos", s.pos), " ");
      li.append(s.meaning);
      ul.append(li);
    }
    box.append(ul);
  }
  return box;
}

export const senseLine = (s) => `${s.pos}: ${s.terms.slice(0, 4).join(", ")}`;

// Phần chung của thẻ lịch sử và chi tiết side panel: câu trả lời, lỗi, câu ngữ cảnh.
export function recordBody(r) {
  const frag = document.createDocumentFragment();
  if (r.ai) frag.append(aiBlock(r));
  if (r.error) frag.append(el("div", "error", "Lỗi AI: " + r.error));
  if (r.mode === "word" && r.context?.sentence) frag.append(sentenceQuote(r));
  return frag;
}
