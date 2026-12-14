// Chạy: node tests/claude-stream.test.mjs  (giả lập SSE, không gọi API thật)
import assert from "node:assert/strict";
import { buildPrompt, streamExplain } from "../src/background/claude.js";
import { estimateCostUsd, formatUsage } from "../src/lib/usage.js";
import { parseWordAnswer } from "../src/lib/answer.js";

const events = [
  { type: "message_start", message: { usage: { input_tokens: 412, output_tokens: 1, cache_read_input_tokens: 0 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Khả " } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "năng" } },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 57 } },
  { type: "message_stop" },
];
const sse = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
let sentBody;
globalThis.fetch = async (_url, opts) => {
  sentBody = JSON.parse(opts.body);
  // Cắt luồng thành mảnh nhỏ để thử việc ghép buffer.
  const bytes = new TextEncoder().encode(sse);
  return new Response(new ReadableStream({
    start(c) { for (let i = 0; i < bytes.length; i += 37) c.enqueue(bytes.slice(i, i + 37)); c.close(); },
  }), { status: 200 });
};

const prompt = buildPrompt({ mode: "word", text: "ability", context: { title: "T", paragraph: "P", sentence: "S ability." } });
assert.equal(prompt.model, "claude-haiku-5-5");
assert.match(prompt.user, /<selection>ability<\/selection>/);

const deltas = [];
const result = await streamExplain(prompt, { apiKey: "test" }, (d, full) => {
  deltas.push(d);
  assert.equal(full, deltas.join(""));
});
assert.equal(result.text, "Khả năng");
assert.equal(deltas.join(""), result.text);
assert.equal(result.usage.input_tokens, 412);
assert.equal(result.usage.output_tokens, 57);
assert.equal(sentBody.messages[0].content, prompt.user);
assert.equal(sentBody.system, prompt.system);
assert.ok(Math.abs(estimateCostUsd(result.usage) - (412 * 0.1 + 57 * 0.5) / 1e6) < 1e-12);
assert.equal(formatUsage({ input_tokens: 10000, output_tokens: 2000 }), "10000 token vào · 2000 token ra · ~$0.00200");
const parsed = parseWordAnswer("Nghĩa: chất vấn\nGiải thích: tên một skill.\nDịch câu: Tôi đã cập nhật.\nNghĩa khác:\n- động từ: thẩm vấn (nghi phạm)\ndanh từ: x");
assert.deepEqual(parsed, {
  meaning: "chất vấn",
  root: "", note: "tên một skill.", sentence: "Tôi đã cập nhật.",
  senses: [{ pos: "động từ", meaning: "thẩm vấn (nghi phạm)" }, { pos: "danh từ", meaning: "x" }],
});
assert.equal(parseWordAnswer("Dòng 1: cũ"), null);
console.log("ok", result.usage, estimateCostUsd(result.usage));
