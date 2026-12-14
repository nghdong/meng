// Tra từ qua nguồn miễn phí, sắp theo chất lượng, dừng ở nguồn đầu tiên có kết quả.
// Các endpoint Google là nội bộ, không có SLA.

const FETCH_TIMEOUT_MS = 6000;

const GOOGLE_SOURCES = [
  { name: "google-gtx", client: "gtx", fields: "dt=t&dt=bd&dt=rm&dt=md" },
  { name: "google-dict-chrome-ex", client: "dict-chrome-ex", fields: "dt=t&dt=bd" },
];

function googleUrl({ client, fields }, q) {
  return (
    `https://translate.googleapis.com/translate_a/single?client=${client}&sl=en&tl=vi&hl=vi` +
    `&${fields}&dj=1&q=${encodeURIComponent(q)}`
  );
}

async function fetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function parseGoogle(data) {
  const sentences = data.sentences || [];
  const translation = sentences.map((s) => s.trans || "").join("").trim();
  const translit = sentences.find((s) => s.src_translit)?.src_translit || "";
  const senses = (data.dict || []).map((d) => ({
    pos: d.pos,
    terms: (d.terms || []).slice(0, 8),
  }));
  const definitions = (data.definitions || []).flatMap((d) =>
    (d.entry || []).slice(0, 3).map((e) => ({ pos: d.pos, gloss: e.gloss, example: e.example || "" }))
  );
  return { translation, translit, senses, definitions };
}

async function fromGoogle(text) {
  for (const src of GOOGLE_SOURCES) {
    try {
      const parsed = parseGoogle(await fetchJson(googleUrl(src, text)));
      if (parsed.translation) return { source: src.name, ...parsed };
    } catch (err) {
      console.warn(`[meng] ${src.name} lỗi:`, err.message);
    }
  }
  return null;
}

// Free Dictionary API: chỉ có nghĩa tiếng Anh, dùng để lấy IPA và định nghĩa bổ sung.
async function fromFreeDictionary(word) {
  if (!/^[a-zA-Z][a-zA-Z'-]*$/.test(word)) return null;
  try {
    const data = await fetchJson(
      "https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(word.toLowerCase())
    );
    const entry = Array.isArray(data) ? data[0] : null;
    if (!entry) return null;
    const ipa = entry.phonetic || entry.phonetics?.find((p) => p.text)?.text || "";
    const definitions = (entry.meanings || []).flatMap((m) =>
      (m.definitions || []).slice(0, 2).map((d) => ({
        pos: m.partOfSpeech,
        gloss: d.definition,
        example: d.example || "",
      }))
    );
    return { ipa, definitions };
  } catch {
    return null;
  }
}

export async function lookupWord(text) {
  const [google, free] = await Promise.all([fromGoogle(text), fromFreeDictionary(text)]);
  if (!google && !free) return null;
  // Free Dictionary trả IPA có sẵn "/…/", Google translit thì không: thống nhất một dạng.
  const phonetic = (free?.ipa || google?.translit || "").replace(/^\/|\/$/g, "");
  return {
    source: google?.source || "free-dictionary",
    translation: google?.translation || "",
    phonetic: phonetic && `/${phonetic}/`,
    senses: google?.senses || [],
    definitions: google?.definitions?.length ? google.definitions : free?.definitions || [],
  };
}
