const [port, needle] = process.argv.slice(2);
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
console.log(list.filter(t=>t.type==='page').map(t=>t.url.slice(0,60)));
const t = list.find((x) => x.type==='page' && x.url.includes(needle));
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
ws.send(JSON.stringify({id:1,method:'Page.bringToFront'})); await new Promise(r=>ws.onmessage=r); ws.close(); console.log('front', t.url);
