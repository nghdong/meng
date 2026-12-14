// node panel.mjs <cổng CDP> '<js>'  — chạy trong đúng target side panel thật
const [port, expression] = process.argv.slice(2);
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const t = list.find((x) => x.url.includes("sidepanel.html"));
if (!t) { console.log("NO PANEL TARGET"); process.exit(1); }
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const call = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const m = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
console.log(m.result?.exceptionDetails ? JSON.stringify(m.result.exceptionDetails.exception?.description) : (typeof m.result?.result?.value === "string" ? m.result.result.value : JSON.stringify(m.result?.result?.value)));
ws.close();
