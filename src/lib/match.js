// Logic thuần dùng chung: chuẩn hoá URL, nhóm từ theo gốc, tìm lại vị trí trên văn bản ghép của trang.
// Content script không import được module, nên file này là script thường gắn vào globalThis.MengMatch:
// manifest nạp nó như content script, còn background và các trang dùng `import "../lib/match.js"`.
(() => {
  const CONTEXT_CHARS = 32; // số ký tự prefix/suffix của selector
  const MIN_CONTEXT_MATCH = 8; // phải khớp từng này ký tự ngữ cảnh, tránh neo nhầm vào chỗ khác cùng chữ
  const WORD = "[\\p{L}\\p{N}]+(?:['’]\\p{L}+)?"; // một từ đơn: isPhrase và findOccurrences phải dùng cùng định nghĩa
  const WORD_ONLY = new RegExp(`^${WORD}$`, "u");
  const WORD_ALL = new RegExp(WORD, "gu");

  // Bỏ utm_* và #...; giữ các tham số còn lại (vd. ?v= của YouTube).
  function normalizeUrl(href) {
    try {
      const url = new URL(href);
      url.hash = "";
      for (const key of [...url.searchParams.keys()]) {
        if (/^utm_/i.test(key)) url.searchParams.delete(key);
      }
      return url.href;
    } catch {
      return href || "";
    }
  }

  function isIgnored(list, pageUrl) {
    if (!list || !pageUrl) return false;
    let host = "";
    try {
      host = new URL(pageUrl).hostname;
    } catch {}
    return (list.pages || []).includes(pageUrl) || (list.hosts || []).includes(host);
  }

  const isPhrase = (text) => !WORD_ONLY.test(text);

  // Chỉ chữ Latin: tiếng Trung, Nhật không có khoảng trắng nên cả cụm sẽ bị coi là một từ.
  const WORD_CHAR = /^[\p{Script=Latin}\p{M}\p{N}]$/u;
  const JOINER = /^['’\-\u2010\u2011]$/;

  // Mở [start, end) tới ranh giới từ khi mép nằm giữa một từ. Mép đã đúng ranh giới thì giữ nguyên:
  // bôi đúng "known" trong "well-known" hay "dog" trong "dog's" là cố ý. Đã mở thì đi qua dấu nối.
  // glued(i) trả false khi hai ký tự i - 1 và i không liền nhau trên màn hình.
  function snapToWord(text, start, end, glued = () => true) {
    const isWord = (i) => WORD_CHAR.test(text[i] ?? "");
    const inWord = (i) => isWord(i) || (JOINER.test(text[i] ?? "") && isWord(i - 1) && isWord(i + 1));
    let s = start;
    let e = end;
    if (isWord(s - 1) && inWord(s) && glued(s)) {
      while (inWord(s - 1) && glued(s)) s--;
    }
    if (inWord(e - 1) && isWord(e) && glued(e)) {
      while (inWord(e) && glued(e)) e++;
    }
    return { start: s, end: e };
  }

  const normText = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();

  // Quy tắc đuôi -s, -ed, -ing khi chưa có "Từ gốc". Bỏ cả "e" cuối để make và making cùng một khoá.
  function wordStem(word) {
    let w = word.toLowerCase().replace(/['’]s$/, "");
    const hasVowel = (s) => /[aeiouy]/.test(s);
    if (/i(es|ed)$/.test(w) && w.length > 4) {
      w = w.slice(0, -3) + "y";
    } else if (/(s|x|z|ch|sh)es$/.test(w) && w.length > 4) {
      w = w.slice(0, -2);
    } else if (/s$/.test(w) && !/(ss|us|is)$/.test(w) && w.length > 3) {
      w = w.slice(0, -1);
    } else if (!/eed$/.test(w)) {
      const m = w.match(/^(.+?)(ing|ed)$/);
      if (m && m[1].length >= 2 && hasVowel(m[1])) {
        w = m[1];
        if (w.length >= 4 && /([^aeiouylsz])\1$/.test(w)) w = w.slice(0, -1); // running → run
      }
    }
    return w.length >= 3 && w.endsWith("e") ? w.slice(0, -1) : w;
  }

  // Khoá nhóm của một lần tra. Dịch đoạn không gộp với gì, mỗi bản ghi là một nhóm.
  function groupKey({ id, mode, text, root }) {
    if (mode === "paragraph") return `para:${id}`;
    const base = normText(root || text);
    return isPhrase(base) ? base : wordStem(base);
  }

  // Khoá gộp ở trang lịch sử: từ theo groupKey, đoạn theo nguyên văn (gộp hoa thường và khoảng trắng).
  function historyKey(r) {
    return r.mode === "paragraph" ? `para:${normText(r.text)}` : groupKey(r);
  }

  // Gộp các lần tra cùng từ trong cùng câu thành một "chỗ". records: mới nhất trước, trả về cùng thứ tự.
  // best là bản đầy đủ nhất (có Claude > có từ điển > còn lại), bằng nhau thì lấy bản mới nhất.
  // Chỉ gộp khi đối chiếu được: tra từ có câu ngữ cảnh. Dịch đoạn và bản ghi không có câu đứng riêng.
  function collapseSpots(records) {
    const rank = (r) => (r.ai ? 2 : r.dictionary ? 1 : 0);
    const spots = new Map();
    for (const r of records) {
      const sentence = r.mode === "word" ? normText(r.context?.sentence || "") : "";
      const key = sentence ? `${normText(r.text)}|${sentence}` : `id:${r.id}`;
      const spot = spots.get(key);
      if (!spot) spots.set(key, { best: r, records: [r] });
      else {
        spot.records.push(r);
        if (rank(r) > rank(spot.best)) spot.best = r;
      }
    }
    return [...spots.values()];
  }

  // Lấy selector kiểu TextQuoteSelector từ văn bản ghép, tại [start, end).
  function makeSelector(text, start, end) {
    return {
      exact: text.slice(start, end),
      prefix: text.slice(Math.max(0, start - CONTEXT_CHARS), start),
      suffix: text.slice(end, end + CONTEXT_CHARS),
    };
  }

  const sameSelector = (a, b) => a.exact === b.exact && a.prefix === b.prefix && a.suffix === b.suffix;

  function commonSuffix(a, b) {
    let n = 0;
    while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
    return n;
  }

  function commonPrefix(a, b) {
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    return n;
  }

  // Tìm lại selector: chọn chỗ có ngữ cảnh khớp nhiều nhất; ngữ cảnh khớp quá ít thì coi như không còn.
  function findQuote(text, { exact, prefix, suffix }) {
    if (!exact) return null;
    const need = Math.min(MIN_CONTEXT_MATCH, prefix.length + suffix.length);
    let best = null;
    let bestScore = -1;
    for (let i = text.indexOf(exact); i !== -1; i = text.indexOf(exact, i + 1)) {
      const before = text.slice(Math.max(0, i - prefix.length), i);
      const after = text.slice(i + exact.length, i + exact.length + suffix.length);
      const score = commonSuffix(prefix, before) + commonPrefix(suffix, after);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best === null || bestScore < need ? null : { start: best, end: best + exact.length };
  }

  // Bản ghi cũ không có selector: tìm câu ngữ cảnh đã lưu, rồi tìm chữ trong câu đó.
  function findBySentence(text, word, sentence) {
    const clean = (sentence || "").replace(/…/g, "").trim();
    const at = clean ? text.indexOf(clean) : -1;
    if (at === -1) return null;
    const inner = clean.toLowerCase().indexOf(word.toLowerCase());
    return inner === -1 ? null : { start: at + inner, end: at + inner + word.length };
  }

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");

  // Duyệt mọi chỗ khớp các nhóm từ. groups: Map khoá → Set các dạng đã biết (chữ đã tra, Từ gốc).
  // Từ đơn khớp theo ranh giới từ, theo dạng đã biết hoặc theo quy tắc đuôi; cụm chỉ khớp nguyên cụm.
  // Là generator và thỉnh thoảng yield null để người gọi nhường luồng trên trang dài.
  function* findOccurrences(text, groups) {
    const forms = new Map(); // chữ thường → khoá, null là không khớp; nhớ cả kết quả tính đuôi vì từ lặp lại nhiều
    const phrases = [];
    for (const [key, set] of groups) {
      for (const form of set) {
        if (isPhrase(form)) phrases.push({ key, form });
        else forms.set(form, key);
      }
    }
    const stems = new Set([...groups.keys()].filter((k) => !isPhrase(k)));

    let n = 0;
    for (const m of text.matchAll(WORD_ALL)) {
      if (++n % 2000 === 0) yield null;
      const lower = m[0].toLowerCase();
      if (!forms.has(lower)) {
        const stem = wordStem(lower);
        forms.set(lower, stems.has(stem) ? stem : null);
      }
      const key = forms.get(lower);
      if (key !== null) yield { key, start: m.index, end: m.index + m[0].length };
    }
    for (const { key, form } of phrases) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(form)}(?![\\p{L}\\p{N}])`, "giu");
      for (const m of text.matchAll(re)) yield { key, start: m.index, end: m.index + m[0].length };
      yield null;
    }
  }

  // Bảng dạng từ của các nhóm, dựng từ danh sách bản ghi (chỉ tra từ, không tính dịch đoạn).
  function buildGroups(records) {
    const groups = new Map();
    for (const r of records) {
      if (r.mode !== "word") continue;
      const key = groupKey(r);
      if (!groups.has(key)) groups.set(key, new Set());
      const set = groups.get(key);
      set.add(normText(r.text));
      if (r.root) set.add(normText(r.root));
    }
    return groups;
  }

  globalThis.MengMatch = {
    normalizeUrl,
    isIgnored,
    snapToWord,
    wordStem,
    groupKey,
    historyKey,
    collapseSpots,
    makeSelector,
    sameSelector,
    findQuote,
    findBySentence,
    findOccurrences,
    buildGroups,
  };
})();
