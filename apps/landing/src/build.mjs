// Builds the two static pages of apps/landing from the files in src/:
//   index.tpl.html + parts/ -> index.html      (the landing)
//   chim-lac.tpl.html       -> chim-lac.html   (the chim Lạc story, served at /chim-lac)
//   co-gi-moi.tpl.html      -> co-gi-moi.html  (what is new, served at /co-gi-moi), from @meng/ui/whats-new as the extension's side panel (news.mjs)
// Run `bun apps/landing/src/build.mjs` after changing anything in src/, in packages/ui/src/whats-new.ts or in the news texts of MESSAGES. `--check` writes nothing and fails when a built page is stale.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LANDING, STORE, newsParts, readManifest } from './news.mjs';

const SRC = fileURLToPath(new URL('./', import.meta.url));
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFileSync(path, 'utf8');
const noMeta = (svg) => svg.replace(/<metadata>[\s\S]*?<\/metadata>\s*/g, '');

function fill(html, marks) {
  for (const [mark, text] of Object.entries(marks)) {
    if (!html.includes(mark)) throw new Error(`placeholder missing: ${mark}`);
    html = html.split(mark).join(text);
  }
  const left = html.match(/<!--(P:|MQ|KQ|ICONS|BAND|NEWS)[^>]*-->|\{\{[A-Z0-9]+\}\}/);
  if (left) throw new Error(`unfilled placeholder: ${left[0]}`);
  return html;
}

const band = (prefix) => read(`${SRC}drum-band.svg`).replace(/mg-band/g, prefix).trim();

function marquee(keys, vi, hiddenFrom) {
  let out = '';
  for (let r = 0; r < 4; r++) {
    out += keys.map((k, i) => `<span data-i18n="${k}"${r >= hiddenFrom ? ' aria-hidden="true"' : ''}>${vi[i]}</span>`).join('') + '\n    ';
  }
  return out.trim();
}

const news = newsParts(readManifest(ROOT));
/** The English of the news texts and the keys of this machine, for news.js; `<` is escaped so no text can close the script. */
const newsData = (en) => `window.MENG_NEWS_EN = ${JSON.stringify(en)};\nwindow.MENG_KEYS = ${JSON.stringify(news.keys)};`.replace(/</g, '\\u003c');

function landing() {
  const marks = {
    '<!--ICONS-->': read(`${SRC}parts/icons.svg`).trim(),
    '<!--MQ-->': marquee(['wn.marquee', 'mq1', 'mq2', 'mq3', 'mq4', 'mq5', 'mq6', 'mq7'], [LANDING.vi['wn.marquee'], 'Đã có trên Chrome Web Store', '0 đồng', 'Không quảng cáo', 'Không cần đăng ký', 'Giải thích bằng tiếng Việt', 'PDF cũng tra', 'Không phải gà con'], 1),
    '<!--NEWS-->': news.places,
    '<!--NEWSNAV-->': news.nav,
    '<!--NEWSMENU-->': news.menu,
    '<!--NEWSCSS-->': `<style>${news.css.trim()}</style>`,
    '<!--NEWSDATA-->': `<script>${newsData(news.homeEn)}</script>`,
    '<!--MQ2-->': marquee(['bq1', 'bq2', 'bq3', 'bq4', 'bq5'], ['0 đồng', 'Không gói Pro', 'Không “dùng thử 7 ngày”', 'Không quảng cáo', 'Không bắt đăng ký'], 0),
    '<!--KQ-->': marquee(['kq1', 'kq2', 'kq3', 'kq4', 'kq5'], ['Không cần key vẫn dùng được', 'Key giống mật khẩu Wi-Fi', 'Key nằm trên máy bạn', 'Gọi thẳng, không qua server Meng', 'Không tính lượt'], 0),
    '<!--BAND-->': band('l-band'),
  };
  for (const f of readdirSync(`${SRC}parts`).sort()) {
    if (f.endsWith('.html')) marks[`<!--P:${f.replace('.html', '')}-->`] = read(`${SRC}parts/${f}`).trim();
  }
  return fill(read(`${SRC}index.tpl.html`), marks);
}

// The narrator of the story is one SVG put together from the mascot poses, so its wings, tail, crest and eyes can move.
function group(svg, cls) {
  const m = svg.match(new RegExp(`<g class="${cls}"[^>]*>[\\s\\S]*?</g>`));
  if (!m) throw new Error(`missing group ${cls}`);
  return m[0];
}
function topPath(svg, start) {
  const m = svg.match(new RegExp(`<path d="${start}[^"]*"[^>]*/>`));
  if (!m) throw new Error(`missing path ${start}`);
  return m[0];
}
function rig() {
  const pose = (name) => noMeta(read(`${ROOT}img/chim-lac-${name}-m.svg`));
  const normal = pose('normal'), happy = pose('happy'), sleep = pose('sleep'), think = pose('think'), cheer = pose('cheer');
  let body = normal.slice(normal.indexOf('>') + 1, normal.lastIndexOf('</svg>')).replace(/normal-m-/g, 'cl-');
  const eyes = group(happy, 'b-eye-h') + group(sleep, 'b-eye-s') + group(think, 'b-eye').replace('class="b-eye"', 'class="b-eye-t"');
  if (!body.includes('<ellipse class="b-blush"')) throw new Error('missing blush');
  body = body.replace('<ellipse class="b-blush"', `${eyes}<ellipse class="b-blush"`);
  const ink = '#1f0b05', red = '#c62a1a';
  const madD = 'M126 132 q16 0 18 -18 M170 132 q-16 0 -18 -18 M126 162 q16 0 18 18 M170 162 q-16 0 -18 18';
  const mad = `<g class="b-mad"><path d="${madD}" fill="none" stroke="${ink}" stroke-width="24" stroke-linecap="round"/><path d="${madD}" fill="none" stroke="${red}" stroke-width="11" stroke-linecap="round"/></g>`;
  const sweat = `<g class="b-sweat"><path d="M486 150 q-26 40 0 54 q26 -14 0 -54z" fill="#c9ddf7" stroke="${ink}" stroke-width="11" stroke-linejoin="round"/><path d="M480 186 q-2 8 4 12" fill="none" stroke="#ffffff" stroke-width="6" stroke-linecap="round"/></g>`;
  return `<svg class="cl-rig" viewBox="48 48 524 524" aria-hidden="true" focusable="false"><g class="b-root">${body}${group(think, 'b-star')}</g>`
    + `<g class="b-rays">${topPath(cheer, 'M150 190')}</g><g class="b-zz">${topPath(sleep, 'M132 150')}</g>${mad}${sweat}</svg>`;
}

// Mascot v1 draws itself from its construction drawing, inline so each circle, line and part can be drawn in turn.
function v1build() {
  let s = noMeta(read(`${ROOT}../../assets/brand/chim-lac-construction.svg`));
  s = s.replace(/<title>[\s\S]*?<\/title>\s*/g, '');
  s = s.replace(/ id="([^"]+)"/g, ' id="v1-$1"');
  s = s.replace(/<(circle|line)(?= data-name)/g, '<$1 pathLength="1"');
  s = s.replace(/<path id="v1-/g, '<path pathLength="1" class="art" id="v1-');
  s = s.replace(/<svg[^>]*>/, '<svg class="cl-v1__b" viewBox="272 117 830 573" aria-hidden="true" focusable="false">');
  if ((s.match(/pathLength/g) || []).length < 60) throw new Error('the construction drawing changed shape');
  return s.trim();
}

function story() {
  return fill(read(`${SRC}chim-lac.tpl.html`), {
    '{{RIG}}': rig(),
    '{{BAND}}': band('cl-band'),
    '{{V1BUILD}}': v1build(),
  });
}

function whatsNew() {
  return fill(read(`${SRC}co-gi-moi.tpl.html`), {
    '<!--ICONS-->': read(`${SRC}parts/icons.svg`).trim(),
    '{{DEMOCSS}}': news.css.trim(),
    '{{HERO}}': news.hero,
    '{{RELEASES}}': news.page,
    '{{STORE}}': STORE,
    '{{DATA}}': newsData(news.pageEn),
  });
}

export function build() {
  return { 'index.html': landing(), 'chim-lac.html': story(), 'co-gi-moi.html': whatsNew() };
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  let stale = [];
  for (const [name, html] of Object.entries(build())) {
    const path = `${ROOT}${name}`;
    let old = '';
    try { old = read(path); } catch { /* not built yet */ }
    if (old === html) continue;
    if (check) stale.push(name);
    else { writeFileSync(path, html); console.log(`built ${name} (${html.length} bytes)`); }
  }
  if (stale.length) {
    console.error(`stale: ${stale.join(', ')}. Run bun apps/landing/src/build.mjs`);
    process.exit(1);
  }
}
