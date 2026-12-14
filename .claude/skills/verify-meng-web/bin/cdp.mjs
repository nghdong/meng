// The three CDP calls agent-browser has no command for. It never evaluates script in a page or a worker.
//   bun cdp.mjs <cdp-port> load <extension-dir>     Extensions.loadUnpacked; prints {"id":"<extension id>"}
//   bun cdp.mjs <cdp-port> targets                  one line per target: <type> <url>
//   bun cdp.mjs <cdp-port> shot <url-part> <out.png> Page.captureScreenshot of the page target whose URL contains <url-part> (the side panel is not in `tab list`)
import { writeFileSync } from 'node:fs';

const [port, command, ...rest] = process.argv.slice(2);
const base = `http://127.0.0.1:${port}`;

function connect(url) {
  const socket = new WebSocket(url);
  let seq = 0;
  const waiting = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const entry = waiting.get(message.id);
    if (entry === undefined) return;
    waiting.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  };
  const open = new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  return {
    async send(method, params = {}) {
      await open;
      const id = ++seq;
      socket.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
    },
    close: () => socket.close(),
  };
}

if (command === 'load') {
  const version = await (await fetch(`${base}/json/version`)).json();
  const browser = connect(version.webSocketDebuggerUrl);
  try {
    console.log(JSON.stringify(await browser.send('Extensions.loadUnpacked', { path: rest[0] })));
  } catch (error) {
    console.error(`cdp: loadUnpacked failed: ${error.message}`);
    process.exitCode = 4;
  }
  browser.close();
} else if (command === 'targets') {
  for (const target of await (await fetch(`${base}/json/list`)).json()) console.log(target.type, target.url);
} else if (command === 'shot') {
  const [part, out] = rest;
  const target = (await (await fetch(`${base}/json/list`)).json()).find((one) => one.type === 'page' && one.url.includes(part));
  if (target === undefined) {
    console.error(`cdp: no page target whose URL contains ${part}`);
    process.exit(2);
  }
  const page = connect(target.webSocketDebuggerUrl);
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(data, 'base64'));
  console.log(`cdp: wrote ${out}`);
  page.close();
} else {
  console.error('usage: cdp.mjs <cdp-port> load <dir> | targets | shot <url-part> <out.png>');
  process.exit(1);
}
