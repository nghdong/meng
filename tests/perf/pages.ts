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

/** A page that keeps adding paragraphs, as a feed or a live blog does: one every `everyMs`, `times` times. The server's CSP refuses inline scripts, so the script is its own file. */
export function growing(base: Article, script: string, everyMs: number, times: number): { html: string; js: string } {
  const js = `(() => { let n = 0; const main = document.querySelector('article');
const t = setInterval(() => { const p = document.createElement('p'); p.textContent = 'Update ' + (++n) + ': ' + ${JSON.stringify(base.paragraphs[3] ?? '')}; main.append(p); if (n >= ${times}) clearInterval(t); }, ${everyMs}); })();\n`;
  return { html: base.html.replace('</body>', `<script src="${script}"></script></body>`), js };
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
