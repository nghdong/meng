// Renders the link preview images from share/index.html: bun apps/landing/src/share/render.mjs (needs Playwright).
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

const page = new URL('./index.html', import.meta.url).href;
const out = (name) => fileURLToPath(new URL(`../../${name}`, import.meta.url));
const browser = await chromium.launch();
const p = await browser.newPage({ viewport: { width: 1300, height: 1400 } });
await p.goto(page, { waitUntil: 'networkidle' });
await p.evaluate(() => document.fonts.ready);
for (const [id, name] of [['share', 'share.jpg'], ['lac', 'share-chim-lac.jpg']]) {
  await (await p.$(`#${id}`)).screenshot({ path: out(name), type: 'jpeg', quality: 86 });
  console.log(`rendered ${name}`);
}
await browser.close();
