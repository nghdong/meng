import type { Entity, LemmaKey, Lookup, Rev, Timestamp } from '@meng/domain';
import { LIMITS, lemmaKey, newLookupId } from '@meng/domain';

/** The pages the perf run opens, and the lookups seeded on them. Everything is drawn from one seeded generator, so two runs read the same pages and the same vault. */

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const ONSETS = ['b', 'br', 'c', 'ch', 'cl', 'd', 'dr', 'f', 'fl', 'g', 'gr', 'h', 'j', 'k', 'l', 'm', 'n', 'p', 'pl', 'pr', 'r', 's', 'sh', 'sl', 'st', 't', 'th', 'tr', 'v', 'w'];
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'ea', 'ou', 'ai', 'oo'];
const CODAS = ['', '', 'n', 'r', 's', 't', 'nd', 'st', 'ck', 'll', 'ng', 'm'];
/** English-looking words, the most common first. The first ones are short, as function words are. */
const VOCABULARY: string[] = (() => {
  const next = random(0xab1e);
  const words = new Set<string>(['the', 'of', 'and', 'to', 'in', 'is', 'that', 'it', 'was', 'for', 'on', 'are', 'with', 'as', 'they', 'be', 'at', 'one', 'have', 'this']);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  while (words.size < 4000) {
    const syllables = words.size < 300 ? 1 : 1 + Math.floor(next() * 3);
    let word = '';
    for (let i = 0; i < syllables; i++) word += pick(ONSETS) + pick(VOWELS) + (i === syllables - 1 ? pick(CODAS) : '');
    if (word.length >= 2) words.add(word);
  }
  return [...words];
})();
const zipf = (next: () => number): string => {
  const rank = Math.floor(Math.exp(next() * Math.log(VOCABULARY.length))) - 1;
  return VOCABULARY[Math.min(VOCABULARY.length - 1, Math.max(0, rank))]!;
};

/** `paragraphs`: the text of each `p`, where the lookups are seeded. */
export interface Article { title: string; paragraphs: string[]; html: string }
/** `paragraphs` of 4 to 7 sentences. About one word in fifteen sits in a link, an `em` or a `strong`, and paragraphs sit in nested sections, as on a news site. */
export function article(paragraphs: number, seed = 0x1ead): Article {
  const next = random(seed);
  const texts: string[] = [];
  const blocks: string[] = [];
  for (let p = 0; p < paragraphs; p++) {
    const sentences: string[] = [];
    const marked: string[] = [];
    for (let s = 4 + Math.floor(next() * 4); s > 0; s--) {
      const words = Array.from({ length: 8 + Math.floor(next() * 13) }, () => zipf(next));
      words[0] = words[0]!.charAt(0).toUpperCase() + words[0]!.slice(1);
      sentences.push(`${words.join(' ')}.`);
      marked.push(`${words.map((word) => {
        const roll = next();
        return roll < 0.03 ? `<a href="#w">${word}</a>` : roll < 0.05 ? `<em>${word}</em>` : roll < 0.065 ? `<strong>${word}</strong>` : word;
      }).join(' ')}.`);
    }
    texts.push(sentences.join(' '));
    blocks.push(p % 12 === 0 ? `<h2>${sentences[0]!.slice(0, 40)}</h2><p>${marked.join(' ')}</p>` : `<p>${marked.join(' ')}</p>`);
  }
  const sections: string[] = [];
  for (let at = 0; at < blocks.length; at += 12) sections.push(`<section class="part"><div class="inner">${blocks.slice(at, at + 12).join('')}</div></section>`);
  const title = `A long read, ${paragraphs} paragraphs`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:17px/1.6 Georgia,serif;max-width:720px;margin:40px auto;padding:0 16px;color:#222}h2{font-size:22px}</style></head>
<body><header><nav><a href="#">Home</a> <a href="#">World</a> <a href="#">Science</a></nav></header><main><article><h1>${title}</h1>${sections.join('')}</article></main>
<footer><p>Footer text for the perf page.</p></footer></body></html>`;
  return { title, paragraphs: texts, html };
}

/** `base` as the pages that are hardest to read back: each word in an element of its own, and between two paragraphs a row of buttons and a time shown on hover. */
export function tangled(base: Article): Article {
  const row = '<div style="user-select:none"><button>Copy</button><button>Retry</button><span style="opacity:0">Today 7:32 AM</span></div>';
  const html = base.html.replace(/(<p>)(.*?)<\/p>/g, (_, open: string, inside: string) => `${open}${inside.split(/(<[^>]*>)/).map((part) => (part.startsWith('<') ? part : part.replace(/\S+/g, '<span><span>$&</span></span>'))).join('')}</p>${row}`);
  return { ...base, html };
}

/** A page that keeps adding paragraphs, as a feed or a live blog does: one every `everyMs`, `times` times. The server's CSP refuses inline scripts, so the script is its own file. */
export function growing(base: Article, script: string, everyMs: number, times: number): { html: string; js: string } {
  const js = `(() => { let n = 0; const main = document.querySelector('article');
const t = setInterval(() => { const p = document.createElement('p'); p.textContent = 'Update ' + (++n) + ': ' + ${JSON.stringify(base.paragraphs[3] ?? '')}; main.append(p); if (n >= ${times}) clearInterval(t); }, ${everyMs}); })();\n`;
  return { html: base.html.replace('</body>', `<script src="${script}"></script></body>`), js };
}

/** One frame of a page: from `src`, or written in place (`srcdoc`). */
export interface Frame { src?: string; srcdoc?: string; width: number; height: number }
/** `base` with `frames` set between its sections, the way a news page carries ads, a video player, an embedded post and a comments widget. */
export function framed(base: Article, frames: readonly Frame[]): string {
  const tags = frames.map(({ src, srcdoc, width, height }) => {
    const source = src !== undefined ? `src="${src}"` : `srcdoc="${(srcdoc ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`;
    return `<iframe ${source} width="${width}" height="${height}" style="display:block;border:0;margin:16px 0"></iframe>`;
  });
  let at = 0;
  const html = base.html.replace(/<\/section>/g, (end) => `${end}${tags.slice(at, (at += 3)).join('')}`);
  return html.replace('</article>', `${tags.slice(at).join('')}</article>`);
}
/** A small frame with a few words and a link, as an ad or a widget has. */
export function smallFrame(n: number): string {
  const next = random(0xad + n);
  const words = Array.from({ length: 6 + Math.floor(next() * 10) }, () => zipf(next)).join(' ');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Frame ${n}</title><style>body{margin:8px;font:14px sans-serif;background:#f4f4f4}</style></head>
<body><p><strong>Sponsored ${n}</strong> ${words}. <a href="#">Learn more</a></p></body></html>`;
}

/** A YouTube watch page, close enough for Meng's subtitles: a player with `getPlayerResponse` and a CC button that makes the player ask for its captions (the
 *  request carries a `pot`, as YouTube's does), the time shown under it, the title, the description and `comments` comments. `sentences`: the captions, one written
 *  English track cut into cues of a few words, two seconds each. `lookups` reads the text of the page the way the surface does. */
export function youtube(id: string, seconds: number, comments: number, seed = 0x7b0e): { html: string; js: string; captions(lang: 'en' | 'vi'): string; source: Article } {
  const next = random(seed);
  const sentence = (): string => {
    const words = Array.from({ length: 6 + Math.floor(next() * 12) }, () => zipf(next));
    words[0] = words[0]!.charAt(0).toUpperCase() + words[0]!.slice(1);
    return `${words.join(' ')}.`;
  };
  const cues: { from: number; text: string }[] = [];
  const said: string[] = [];
  while (cues.length * 2000 < seconds * 1000) {
    const one = sentence();
    said.push(one);
    const words = one.split(' ');
    for (let at = 0; at < words.length; at += 7) cues.push({ from: cues.length * 2000, text: words.slice(at, at + 7).join(' ') });
  }
  const written = Array.from({ length: comments }, () => Array.from({ length: 1 + Math.floor(next() * 3) }, sentence).join(' '));
  const title = 'A perf video with captions';
  const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} - YouTube</title>
<style>body{margin:0;font:14px Roboto,Arial,sans-serif;background:#fff;color:#0f0f0f}#primary{max-width:900px;margin:16px auto}
#movie_player{position:relative;width:854px;height:480px;background:#000;overflow:hidden}#movie_player video{width:100%;height:100%;display:block}
.ytp-chrome-bottom{position:absolute;left:12px;right:12px;bottom:0;height:48px;display:flex;justify-content:space-between;align-items:center;color:#fff}
.ytp-button{background:none;border:0;color:#fff;width:48px;height:48px}.ytp-caption-window-container{position:absolute;left:0;right:0;bottom:60px;text-align:center;color:#fff}
.comment{margin:12px 0}.author{font-weight:500}</style></head>
<body><div id="content"><div id="primary">
<div id="movie_player" class="html5-video-player"><video class="video-stream html5-main-video" src="/video.webm" muted playsinline preload="auto"></video>
<div class="ytp-caption-window-container"></div>
<div class="ytp-chrome-bottom"><div class="ytp-left-controls"><span class="ytp-time-current">0:00</span> / <span class="ytp-time-duration">${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}</span></div>
<div class="ytp-right-controls"><button class="ytp-subtitles-button ytp-button" aria-pressed="true">CC</button><button class="ytp-settings-button ytp-button">⚙</button></div></div></div>
<h1>${title}</h1><div id="description"><p>${escape(sentence())} ${escape(sentence())}</p></div>
<div id="comments">${written.map((text, n) => `<div class="comment"><div class="author">@viewer${n}</div><p>${escape(text)}</p></div>`).join('')}</div>
</div></div><script src="/player.js"></script></body></html>`;
  const js = `(() => {
const id = ${JSON.stringify(id)};
const player = document.getElementById('movie_player');
const video = player.querySelector('video');
player.getPlayerResponse = () => ({ videoDetails: { videoId: id, isLive: false }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [
  { baseUrl: '/api/timedtext?v=' + id + '&lang=en', languageCode: 'en', isTranslatable: true },
  { baseUrl: '/api/timedtext?v=' + id + '&lang=en&kind=asr', languageCode: 'en', kind: 'asr', isTranslatable: true },
] } } });
const cc = player.querySelector('.ytp-subtitles-button');
const shown = player.querySelector('.ytp-caption-window-container');
let cues = [];
const load = () => fetch('/api/timedtext?v=' + id + '&lang=en&pot=perf' + Date.now() + '&c=WEB&fmt=json3').then((r) => r.json()).then((body) => { cues = body.events; });
cc.addEventListener('click', () => {
  const on = cc.getAttribute('aria-pressed') !== 'true';
  cc.setAttribute('aria-pressed', String(on));
  if (!on) { shown.textContent = ''; return; }
  load();
});
// As on YouTube for a viewer who left captions on: the player asks for them as the page loads.
load();
const time = player.querySelector('.ytp-time-current');
video.addEventListener('timeupdate', () => {
  const t = Math.floor(video.currentTime);
  time.textContent = Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
  if (cc.getAttribute('aria-pressed') !== 'true') return;
  const ms = video.currentTime * 1000;
  const cue = cues.find((one) => ms >= one.tStartMs && ms < one.tStartMs + one.dDurationMs);
  const text = cue ? cue.segs[0].utf8 : '';
  if (shown.textContent !== text) shown.textContent = text;
});
})();
`;
  const captions = (lang: 'en' | 'vi'): string => JSON.stringify({
    events: cues.map(({ from, text }, n) => ({ tStartMs: from, dDurationMs: 2000, segs: [{ utf8: lang === 'en' ? text : `Câu dịch số ${n + 1}.` }] })),
  });
  return { html, js, captions, source: { title: `${title} - YouTube`, paragraphs: [...said, ...written], html } };
}

/** Lookups on `url`, `count` of them, spread over the article. Each is a rarer word (rank 200 and up), anchored the way the content script anchors a selection. */
export function lookupsOn(source: Article, url: string, count: number, firstRev: number, seed: number): Entity[] {
  const next = random(seed);
  const rare = new Set(VOCABULARY.slice(200));
  const spots: { paragraph: number; start: number; word: string }[] = [];
  for (const [paragraph, text] of source.paragraphs.entries()) {
    for (const match of text.matchAll(/[a-z]+/g)) if (rare.has(match[0])) spots.push({ paragraph, start: match.index, word: match[0] });
  }
  const chosen: typeof spots = [];
  const step = spots.length / Math.max(1, count);
  for (let i = 0; i < count && i * step < spots.length; i++) chosen.push(spots[Math.floor(i * step + next() * step * 0.5)] ?? spots[Math.floor(i * step)]!);
  const T0 = Date.UTC(2026, 10, 1);
  return chosen.map(({ paragraph, start, word }, i): Entity => {
    const text = source.paragraphs[paragraph]!;
    const end = start + word.length;
    const sentenceStart = text.lastIndexOf('. ', start) + 1;
    const sentenceEnd = text.indexOf('.', end);
    const sentence = text.slice(sentenceStart, sentenceEnd === -1 ? text.length : sentenceEnd + 1).trim();
    const at = (T0 + i * 60_000) as Timestamp;
    const lemma: LemmaKey = lemmaKey(word);
    const lookup: Lookup = {
      id: newLookupId(at), capturedAt: at, committedAt: (at + 500) as Timestamp, mode: 'word', lemma, text: word,
      context: { sentence, paragraph: text.slice(0, LIMITS.paragraph), before: text.slice(Math.max(0, start - 200), start), after: text.slice(end, end + 200) },
      page: { kind: 'web', url, title: source.title },
      anchor: { exact: word, prefix: text.slice(Math.max(0, start - LIMITS.anchorContext), start), suffix: text.slice(end, end + LIMITS.anchorContext) },
      answer: { kind: 'word', contract: 'word@1', meaning: `nghĩa của ${word}`, lemma, sections: [{ key: 'explanation', label: 'Giải thích', text: `${word} là một từ trong bài đo hiệu năng.` }] },
      aiError: null, receipt: null, reusedFrom: null, rev: (firstRev + i) as Rev, hidden: false,
    };
    return { type: 'lookup', value: lookup };
  });
}

const escapePdf = (text: string): string => text.replace(/[\\()]/g, (char) => `\\${char}`);
/** A text-only PDF of `pages` letter pages, 44 lines of Helvetica each, built by hand so the run needs no PDF library. */
export function pdf(pages: number, seed = 0x0bd5): Uint8Array {
  const next = random(seed);
  const objects: string[] = [];
  const add = (body: string): number => objects.push(body);
  const catalog = add('');
  const tree = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids: number[] = [];
  for (let p = 0; p < pages; p++) {
    const lines: string[] = [];
    for (let l = 0; l < 44; l++) lines.push(Array.from({ length: 11 + Math.floor(next() * 3) }, () => zipf(next)).join(' '));
    const stream = `BT /F1 11 Tf 14 TL 60 740 Td ${lines.map((line) => `(${escapePdf(line)}) '`).join(' ')} ET`;
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1] = `<< /Type /Pages /Kids [${kids.map((kid) => `${kid} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const [i, body] of objects.entries()) {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}
