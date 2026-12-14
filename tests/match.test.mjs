// Test logic thuần trong src/lib/match.js và answer.js. Chạy: node tests/match.test.mjs
import assert from "node:assert/strict";
import "../src/lib/match.js";
import { parseWordAnswer } from "../src/lib/answer.js";

const {
  normalizeUrl, isIgnored, snapToWord, wordStem, groupKey, historyKey, collapseSpots, makeSelector, findQuote, findBySentence, findOccurrences, buildGroups,
} = globalThis.MengMatch;

// URL
assert.equal(normalizeUrl("https://a.com/p?utm_source=x&id=2&UTM_medium=y#top"), "https://a.com/p?id=2");
assert.equal(normalizeUrl("https://www.youtube.com/watch?v=abc&utm_campaign=z"), "https://www.youtube.com/watch?v=abc");
assert.equal(normalizeUrl("https://a.com/#/route"), "https://a.com/");
assert.equal(normalizeUrl(undefined), "");

// Ignore list
const ignore = { hosts: ["a.com"], pages: ["https://b.com/p"] };
assert.ok(isIgnored(ignore, "https://a.com/anything"));
assert.ok(isIgnored(ignore, "https://b.com/p"));
assert.ok(!isIgnored(ignore, "https://b.com/q"));
assert.ok(!isIgnored(ignore, "https://sub.a.com/"));
assert.ok(!isIgnored(null, "https://a.com/"));

// Quy tắc đuôi
for (const [a, b] of [
  ["run", "running"], ["bank", "banks"], ["make", "making"], ["bake", "baked"], ["study", "studies"],
  ["watch", "watches"], ["stop", "stopped"], ["fall", "falling"], ["add", "added"], ["use", "used"],
]) {
  assert.equal(wordStem(a), wordStem(b), `${a} ~ ${b}`);
}
for (const w of ["need", "bed", "king", "this", "class"]) assert.equal(wordStem(w).length >= 2, true, w);
assert.notEqual(wordStem("need"), wordStem("ne"));

// Khoá nhóm
assert.equal(groupKey({ mode: "word", text: "Banks" }), "bank");
assert.equal(groupKey({ mode: "word", text: "ran", root: "run" }), "run");
assert.equal(groupKey({ mode: "word", text: "Gave  Up", root: "" }), "gave up");
assert.equal(groupKey({ mode: "paragraph", id: 7, text: "x y" }), "para:7");

// Gộp lần tra cùng câu
const lookup = (id, sentence, extra) => ({ id, mode: "word", text: "lightweight", context: { sentence }, ...extra });
const S = "Issues integrate lightweight task tracking.";
const dict = { dictionary: { translation: "nhẹ" } };
const bestIds = (rows) => collapseSpots(rows).map((s) => s.best.id);
// Bản có Claude thắng dù cũ hơn hay mới hơn; bằng nhau thì lấy bản mới nhất.
assert.deepEqual(bestIds([lookup(2, S, { ai: "a" }), lookup(1, S, dict)]), [2]);
assert.deepEqual(bestIds([lookup(2, S, dict), lookup(1, S, { ai: "a" })]), [1]);
assert.deepEqual(bestIds([lookup(3, S, { ai: "b" }), lookup(2, S, { ai: "a" })]), [3]);
assert.deepEqual(bestIds([lookup(2, S, { error: "x" }), lookup(1, S, dict)]), [1]);
// Khoảng trắng và hoa thường không tạo chỗ mới; bản ghi gốc vẫn giữ đủ.
assert.equal(collapseSpots([lookup(2, S), lookup(1, `  ${S.toUpperCase()} `)])[0].records.length, 2);
// Khác câu hoặc khác dạng từ là chỗ khác, giữ thứ tự mới nhất trước.
assert.deepEqual(bestIds([lookup(3, "Khác."), lookup(2, S), lookup(1, S)]), [3, 2]);
assert.equal(collapseSpots([lookup(2, S, { text: "lighter" }), lookup(1, S)]).length, 2);
// Không có câu để đối chiếu thì không gộp; dịch đoạn cũng vậy.
assert.equal(collapseSpots([lookup(2, ""), { id: 1, mode: "word", text: "lightweight" }]).length, 2);
assert.equal(collapseSpots([{ id: 2, mode: "paragraph", text: "x", context: { sentence: S } }, { id: 1, mode: "paragraph", text: "x", context: { sentence: S } }]).length, 2);
assert.equal(historyKey({ mode: "word", text: "Banks" }), "bank");
assert.equal(historyKey({ mode: "paragraph", id: 7, text: " X  y" }), historyKey({ mode: "paragraph", id: 8, text: "x y" }));
assert.notEqual(historyKey({ mode: "paragraph", text: "bank" }), historyKey({ mode: "word", text: "bank" }));

// Selector
const page = "The river bank was wet. The national bank was closed. Another bank opened.";
const at = page.indexOf("bank", 30);
const sel = makeSelector(page, at, at + 4);
assert.deepEqual(findQuote(page, sel), { start: at, end: at + 4 });
assert.deepEqual(findQuote("Lead text. " + page, sel), { start: at + 11, end: at + 15 });
assert.equal(findQuote("The word bank stands alone in a brand new text here.", sel), null);
assert.equal(findQuote("nothing here", sel), null);
assert.deepEqual(findQuote("only bank", { exact: "bank", prefix: "", suffix: "" }), { start: 5, end: 9 });
assert.deepEqual(findBySentence(page, "bank", "The national bank was closed."), { start: at, end: at + 4 });
assert.equal(findBySentence(page, "bank", "Gone sentence."), null);

// Tìm các chỗ khớp
function matches(text, records) {
  return [...findOccurrences(text, buildGroups(records))].filter(Boolean).map((m) => text.slice(m.start, m.end));
}
const run = { mode: "word", text: "run" };
assert.deepEqual(matches("Run a brunch, she runs; running ran.", [run]), ["Run", "runs", "running"]);
assert.deepEqual(matches("Run, she ran.", [{ mode: "word", text: "ran", root: "run" }]), ["Run", "ran"]);
assert.deepEqual(matches("give up, gave up, Gave  up, gives up", [{ mode: "word", text: "gave up" }]), ["gave up", "Gave  up"]);
assert.deepEqual(matches("rebank banks bank's", [{ mode: "word", text: "bank" }]), ["banks", "bank's"]);
assert.deepEqual(matches("paragraph text", [{ mode: "paragraph", id: 1, text: "paragraph text" }]), []);

// Mở tới ranh giới từ
function snapped(line, part) {
  const at = line.indexOf(part);
  const { start, end } = snapToWord(line, at, at + part.length);
  return line.slice(start, end);
}
for (const [line, part, want] of [
  ["the international order", "ternatio", "international"],
  ["the international order", "inter", "international"],
  ["the international order", "ational", "international"],
  ["the international order", "international", "international"], // đã đúng ranh giới
  ["international relations today", "ernational relat", "international relations"],
  ["we don't know", "do", "don't"],
  ["we don't know", "don'", "don't"],
  ["we don't know", "'t", "don't"],
  ["a well-known fact", "wel", "well-known"],
  ["a well-known fact", "ell", "well"], // mỗi mép xét riêng: mép cuối đã đúng ở dấu nối
  ["a well-known fact", "known", "known"], // mép đúng ở dấu nối là cố ý
  ["the dog's bone", "dog", "dog"],
  ["a state-of-the-art tool", "of", "of"],
  ["a state-of-the-art tool", "stat", "state-of-the-art"],
  ["the dogs' bones", "og", "dogs"], // dấu nháy cuối từ không phải dấu nối
  ["(hello) world", "ell", "hello"],
  ["nước Việt Nam", "iệ", "Việt"],
  ["nước Vie\u0323\u0302t Nam", "Vie", "Vie\u0323\u0302t"], // dấu tổ hợp
  ["bản 1234 mới", "23", "1234"],
  ["中文abc中文", "ab", "abc"],
  ["中文abc中文", "文a", "文abc"], // không mở sang chữ không phải Latin
  ["word", "word", "word"],
]) {
  assert.equal(snapped(line, part), want, `${line} / ${part}`);
}
const glue = "HomeAbout";
assert.deepEqual(snapToWord(glue, 0, 4, (i) => i !== 4), { start: 0, end: 4 }); // không dính trên màn hình
assert.deepEqual(snapToWord(glue, 0, 2, (i) => i !== 4), { start: 0, end: 4 });

// Từ gốc trong câu trả lời
const parsed = parseWordAnswer("Nghĩa: chạy\nTừ gốc: run\nGiải thích: x\nDịch câu: y");
assert.equal(parsed.root, "run");
assert.equal(parsed.meaning, "chạy");
assert.equal(parseWordAnswer("Nghĩa: chạy\nGiải thích: x").root, "");

console.log("ok");
