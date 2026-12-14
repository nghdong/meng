// Server giả cho test end-to-end: phục vụ trang thử và giả lập các API.
// Chạy: node tests/manual/mock-server.mjs <file key.pem> <file cert.pem>
//   http://127.0.0.1:8770/...  trang thử trong tests/manual/site/
//   https://127.0.0.1:8771     giả Google Translate, Free Dictionary, Claude; ép Chromium trỏ về đây:
//     --host-resolver-rules=MAP translate.googleapis.com 127.0.0.1:8771,MAP api.dictionaryapi.dev 127.0.0.1:8771,MAP api.anthropic.com 127.0.0.1:8771
//     --ignore-certificate-errors
//   GET /__log     danh sách request API đã nhận (JSON); POST /__reset xoá log
//   /changing.html đổi nội dung sau POST /__change
//   POST /__fail   Claude trả lỗi 500 cho tới khi GET /__fail
import { createServer } from "node:http";
import { createServer as createTls } from "node:https";
import { HEADER } from "../../src/lib/answer.js";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "site");
const [keyFile, certFile] = process.argv.slice(2);
let log = [];
let changed = false;
let claudeFails = false;

const DICT = {
  bank: { trans: "ngân hàng", pos: "danh từ", terms: ["ngân hàng", "bờ", "đê"] },
};

function google(q) {
  const d = DICT[q.toLowerCase()] || { trans: `nghĩa của ${q}`, pos: "danh từ", terms: [`nghĩa của ${q}`] };
  return { sentences: [{ trans: d.trans, orig: q }], dict: [{ pos: d.pos, terms: d.terms }] };
}

function root(word) {
  if (/^ran$/i.test(word)) return "run";
  return word.toLowerCase().replace(/s$/, "");
}

function meaning(word, sentence) {
  if (/bank/i.test(word) && /river/i.test(sentence)) return "bờ sông";
  if (/bank/i.test(word)) return "ngân hàng";
  return `nghĩa của ${word} ở câu này`;
}

function claudeSse(res, user) {
  const word = user.match(/<selection>\s*([\s\S]*?)\s*<\/selection>/)?.[1] || "";
  const sentence = user.match(/Câu chứa từ: "([\s\S]*?)"/)?.[1] || "";
  const text = user.includes("Câu chứa từ")
    ? `${HEADER.meaning}: ${meaning(word, sentence)}\n${HEADER.root}: ${root(word)}\n${HEADER.note}: giả lập.\n${HEADER.sentence}: bản dịch giả lập.`
    : `Bản dịch giả lập của đoạn.`;
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
  ev({ type: "message_start", message: { usage: { input_tokens: 400, output_tokens: 1 } } });
  for (const chunk of text.match(/[\s\S]{1,20}/g)) {
    ev({ type: "content_block_delta", delta: { type: "text_delta", text: chunk } });
  }
  ev({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 60 } });
  res.end();
}

function api(req, res) {
  const url = new URL(req.url, "https://mock");
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "*");
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const host = req.headers.host;
    log.push({ host, path: url.pathname, q: url.searchParams.get("q"), at: Date.now() });
    if (url.pathname === "/v1/messages" && claudeFails) return res.writeHead(500).end('{"error":{"message":"mock"}}');
    if (url.pathname === "/v1/messages") return claudeSse(res, JSON.parse(body).messages[0].content);
    res.setHeader("content-type", "application/json");
    if (url.pathname.startsWith("/translate_a")) return res.end(JSON.stringify(google(url.searchParams.get("q"))));
    res.end(JSON.stringify([{ phonetic: "/mock/", meanings: [] }]));
  });
}

createTls({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, api).listen(8771, "127.0.0.1");

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  if (pathname === "/__log") return res.end(JSON.stringify(log));
  if (pathname === "/__reset") return (log = []), res.end("ok");
  if (pathname === "/__change") return (changed = req.method === "POST"), res.end("ok");
  if (pathname === "/__fail") return (claudeFails = req.method === "POST"), res.end("ok");
  const file = pathname === "/changing.html" && changed ? "changing-2.html" : pathname.startsWith("/spa") ? "spa.html" : pathname.slice(1);
  try {
    const content = await readFile(join(SITE, file));
    const type = extname(file) === ".html" ? "text/html; charset=utf-8" : "text/plain";
    res.writeHead(200, { "content-type": type }).end(content);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(8770, "127.0.0.1");
