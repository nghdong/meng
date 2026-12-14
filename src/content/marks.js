// Đánh dấu chỗ đã tra trên trang bằng CSS Custom Highlight API: không sửa DOM của trang.
// Nạp sẵn bản ghi của trang để hover không phụ thuộc service worker đang ngủ. Giao thức: src/background/index.js.
// Chỉ chạy ở frame trên cùng; iframe vẫn tra từ được nhưng không gạch chân.
(() => {
  const M = (window.__meng ||= {});
  const { normalizeUrl, isIgnored, findQuote, findBySentence, findOccurrences, buildGroups } = globalThis.MengMatch;

  const DEBOUNCE_MS = 500;
  const MAX_WAIT_MS = 3000;
  const FLASH_MS = 220;
  const HOVER_PAD = 3;
  const VISIBILITY = { checkVisibilityCSS: true, contentVisibilityAuto: true };

  let pageUrl = normalizeUrl(location.href);
  let ignored = false;
  let underlineAll = false;
  let records = [];
  let index = null;
  let regions = []; // chỗ đã tra: { record, start, end, range, hitRange }
  let occurrences = new Map(); // khoá nhóm → [{ start, end }], gồm cả chỗ đã tra
  let hoverables = []; // vùng hover được: chỗ đã tra và chỗ chưa tra đang hiển thị
  let focusKey = null;
  let navStart = null;
  let scanned = false;
  let loadToken = 0;
  let scanToken = 0;
  let activeScan = 0; // token của lượt quét đang chạy
  let scanDirty = false; // trang đổi lúc đang quét hoặc tab đang ẩn: cần quét lại
  let lastReport = "";

  if (window !== window.top) return;

  const alive = () => !!chrome.runtime?.id;

  // ---------- Vẽ ----------

  function setHighlight(name, ranges, priority) {
    if (!ranges.length) return CSS.highlights.delete(name);
    const hl = new Highlight(...ranges);
    hl.priority = priority;
    CSS.highlights.set(name, hl);
  }

  const span = (o) => `${o.start}:${o.end}`;

  function occurrenceRange(o) {
    return (o.range ||= index.range(o.start, o.end));
  }

  function paint() {
    setHighlight("meng-looked", regions.filter((r) => r.record.mode === "word").map((r) => r.range), 1);
    setHighlight("meng-para", regions.filter((r) => r.record.mode === "paragraph").map((r) => r.hitRange), 1);

    const taken = new Set(regions.map(span));
    const open = [];
    for (const [key, list] of occurrences) {
      if (!underlineAll && key !== focusKey) continue;
      for (const o of list) if (!taken.has(span(o)) && occurrenceRange(o)) open.push({ key, ...o });
    }
    setHighlight("meng-open", underlineAll ? open.map((o) => o.range) : [], 0);
    setHighlight("meng-focus", focusKey ? positions(focusKey).map(occurrenceRange).filter(Boolean) : [], 2);
    if (!positions(focusKey).some((o) => o.start === navStart)) setHighlight("meng-current", [], 3);

    hoverables = [
      ...regions.map((r) => ({ ...r, kind: "looked" })),
      ...open.map((o) => ({ ...o, kind: "open", hitRange: o.range })),
    ];
  }

  function clearMarks() {
    regions = [];
    occurrences = new Map();
    hoverables = [];
    index = null;
    for (const name of ["meng-looked", "meng-para", "meng-open", "meng-focus", "meng-current", "meng-flash"]) {
      CSS.highlights.delete(name);
    }
  }

  // ---------- Quét trang ----------

  function anchor(record) {
    if (record.selector) return findQuote(index.text, record.selector);
    return findBySentence(index.text, record.text, record.sentence);
  }

  async function scan() {
    const token = (activeScan = ++scanToken);
    const current = () => token === scanToken;
    const next = new M.TextIndex();
    if (!(await M.runIdle(next.steps(), current))) return;

    const found = new Map();
    function* findAll() {
      for (const hit of findOccurrences(next.text, buildGroups(records))) {
        if (!hit) yield;
        else {
          if (!found.has(hit.key)) found.set(hit.key, []);
          found.get(hit.key).push({ start: hit.start, end: hit.end });
        }
      }
    }
    if (!(await M.runIdle(findAll(), current))) return;

    index = next;
    regions = [];
    for (const record of records) {
      const at = anchor(record);
      const range = at && index.range(at.start, at.end);
      if (!range) continue;
      // Dịch đoạn chỉ đặt dấu ở ký tự cuối, không tô cả đoạn.
      const hitRange = record.mode === "paragraph" ? index.range(at.end - 1, at.end) : range;
      regions.push({ record, start: at.start, end: at.end, range, hitRange });
      if (record.mode === "word") {
        if (!found.has(record.key)) found.set(record.key, []);
        const list = found.get(record.key);
        if (!list.some((o) => o.start === at.start)) list.push({ start: at.start, end: at.end });
      }
    }
    for (const list of found.values()) list.sort((a, b) => a.start - b.start);
    occurrences = found;
    scanned = true;
    paint();
    report();
    activeScan = 0;
    if (scanDirty) scheduleScan();
  }

  // Báo side panel khi số liệu đổi, vd. trang tải thêm nội dung.
  function report() {
    const key = JSON.stringify(state());
    if (key === lastReport || !alive()) return;
    lastReport = key;
    chrome.runtime.sendMessage({ type: "page_changed" }).catch(() => {});
  }

  async function load() {
    const token = ++loadToken;
    pageUrl = normalizeUrl(location.href);
    scanned = false;
    if (!alive()) return;
    const stored = await chrome.storage.local.get({ ignoreList: null, underlineAll: false });
    if (token !== loadToken) return;
    ignored = isIgnored(stored.ignoreList, pageUrl);
    underlineAll = stored.underlineAll;
    let gotoId = null;
    if (ignored) {
      records = [];
    } else {
      const res = await chrome.runtime.sendMessage({ type: "page_records", pageUrl }).catch(() => null);
      if (token !== loadToken) return;
      records = res?.records || [];
      gotoId = res?.gotoId;
    }
    if (!records.length) {
      ++scanToken;
      stopObserving();
      clearMarks();
      scanned = !ignored; // bị ignore thì chưa quét, side panel hiện theo thời gian tra
      report();
      return;
    }
    startObserving();
    await scan();
    if (gotoId) goTo(gotoId);
  }

  // ---------- Theo dõi thay đổi ----------

  let debounce = null;
  let waitingSince = 0;

  // Lượt đang chạy thì để nó xong rồi quét lại: huỷ giữa chừng trên trang dài thay đổi liên tục thì không bao giờ xong.
  function rescan() {
    scanDirty = document.hidden || activeScan === scanToken;
    if (!scanDirty) scan();
  }

  function scheduleScan() {
    const now = Date.now();
    if (!waitingSince) waitingSince = now;
    clearTimeout(debounce);
    const wait = Math.min(DEBOUNCE_MS, Math.max(0, waitingSince + MAX_WAIT_MS - now));
    debounce = setTimeout(() => {
      waitingSince = 0;
      if (!checkUrl()) rescan();
    }, wait);
  }

  const hasText = (node) => !!node.textContent?.trim();

  const observer = new MutationObserver((list) => {
    const relevant = list.some(
      (m) => m.type === "characterData" || [...m.addedNodes, ...m.removedNodes].some(hasText)
    );
    if (relevant) scheduleScan();
  });

  function startObserving() {
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
  }

  function stopObserving() {
    observer.disconnect();
    clearTimeout(debounce);
    waitingSince = 0;
    scanDirty = false;
  }

  document.addEventListener("visibilitychange", () => {
    if (scanDirty) scheduleScan();
  });

  // SPA đổi URL: không có sự kiện riêng, nghe Navigation API và popstate.
  function checkUrl() {
    if (normalizeUrl(location.href) === pageUrl) return false;
    M.dismissPopup?.(); // nút M và popup thuộc về trang cũ
    setFocus(null);
    load();
    return true;
  }

  window.navigation?.addEventListener("currententrychange", checkUrl);
  window.addEventListener("popstate", checkUrl);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !alive()) return;
    const rev = changes.lookupsRev?.newValue;
    if (changes.ignoreList || changes.underlineAll || (rev && (!rev.pageUrl || rev.pageUrl === pageUrl))) load();
  });

  // ---------- Hover ----------

  function hitsRect(range, x, y) {
    for (const r of range.getClientRects()) {
      if (x >= r.left - HOVER_PAD && x <= r.right + HOVER_PAD && y >= r.top - HOVER_PAD && y <= r.bottom + HOVER_PAD) {
        return r;
      }
    }
    return null;
  }

  M.isActive = () => hoverables.length > 0;

  // Highlight không có sự kiện hover: lấy điểm chữ dưới chuột rồi so với các vùng.
  // Con trỏ ở lề vẫn trả về chữ gần nhất, nên phải xác nhận lại bằng khung của vùng.
  M.hitTest = (x, y) => {
    const caret = document.caretPositionFromPoint?.(x, y);
    if (caret?.offsetNode.nodeType !== Node.TEXT_NODE || caret.offsetNode.getRootNode() !== document) return null;
    const hits = [];
    for (const h of hoverables) {
      if (!h.hitRange?.startContainer.isConnected) continue;
      if (h.hitRange.comparePoint(caret.offsetNode, caret.offset) !== 0) continue;
      const rect = hitsRect(h.hitRange, x, y);
      if (rect) hits.push({ ...h, rect });
    }
    if (!hits.length) return null;
    // Vùng nhỏ nhất thắng; cùng vùng thì lấy lần tra mới nhất.
    hits.sort((a, b) => a.end - a.start - (b.end - b.start) || (b.record?.id || 0) - (a.record?.id || 0));
    const top = hits[0];
    if (top.kind === "open") return { ...top, ...openInfo(top) };
    return { ...top, alsoIn: overlapping(top) };
  };

  function overlapping(top) {
    const seen = new Set();
    return regions
      .filter((r) => r.start < top.end && r.end > top.start && span(r) !== span(top))
      .sort((a, b) => a.end - a.start - (b.end - b.start))
      .filter((r) => {
        return !seen.has(span(r)) && seen.add(span(r));
      })
      .map((r) => r.record);
  }

  function openInfo(o) {
    const group = records.filter((r) => r.key === o.key);
    return {
      text: index.text.slice(o.start, o.end),
      dict: group.find((r) => r.translation) || null,
    };
  }

  // ---------- Điều hướng từ side panel ----------

  function positions(key) {
    return occurrences.get(key) || [];
  }

  function isVisible(o) {
    const range = occurrenceRange(o);
    const el = range?.startContainer.parentElement;
    if (!el?.checkVisibility(VISIBILITY)) return false;
    return range.getClientRects().length > 0;
  }

  function flash(range) {
    let shown = 0;
    const step = () => {
      setHighlight("meng-flash", shown % 2 === 0 ? [range] : [], 4);
      if (++shown <= 3) setTimeout(step, FLASH_MS);
    };
    step();
  }

  function scrollToRange(range) {
    range.startContainer.parentElement.scrollIntoView({ block: "center", inline: "nearest" });
    // Khối dài: canh lại theo đúng dòng chứa chữ.
    const rect = range.getBoundingClientRect();
    window.scrollBy(0, rect.top + rect.height / 2 - window.innerHeight / 2);
    flash(range);
  }

  function setFocus(key) {
    focusKey = key;
    navStart = null;
    paint();
  }

  function setCurrent(o) {
    navStart = o.start;
    setHighlight("meng-current", [o.range], 3);
  }

  function step(key, dir) {
    if (key !== focusKey) setFocus(key);
    const list = positions(key).filter(isVisible);
    if (!list.length) return { index: 0, total: 0 };
    let i =
      dir > 0
        ? list.findIndex((o) => o.start > (navStart ?? -1))
        : list.findLastIndex((o) => o.start < (navStart ?? Infinity));
    if (i === -1) i = dir > 0 ? 0 : list.length - 1;
    const o = list[i];
    setCurrent(o);
    scrollToRange(o.range);
    return { index: i + 1, total: list.length };
  }

  function goTo(id) {
    const region = regions.find((r) => r.record.id === id);
    if (!region || !isVisible(region)) return;
    if (region.record.mode === "word") {
      if (region.record.key !== focusKey) setFocus(region.record.key);
      setCurrent(region);
    }
    scrollToRange(region.range);
  }

  function state() {
    // Một từ có thể xuất hiện hàng nghìn lần: hỏi theo phần tử cha, không dựng Range cho từng chỗ.
    const visibility = new Map();
    const shown = (o) => {
      const parent = index.segments[index.firstSegmentFrom(o.start)]?.node.parentElement;
      if (!parent) return false;
      if (!visibility.has(parent)) visibility.set(parent, parent.checkVisibility(VISIBILITY));
      return visibility.get(parent);
    };
    const taken = {};
    for (const r of regions) taken[r.record.id] = r.start;
    const counts = {};
    for (const [key, list] of occurrences) {
      const spots = new Set(regions.filter((r) => r.record.key === key).map(span));
      // Chữ bị ẩn không tính, như Ctrl+F; chỗ đã tra thì luôn tính.
      counts[key] = { looked: spots.size, total: list.filter((o) => spots.has(span(o)) || shown(o)).length };
    }
    return { pageUrl, title: document.title, ignored, scanned, positions: taken, counts };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg?.type) {
      case "meng_state":
        sendResponse(state());
        break;
      case "meng_url":
        sendResponse(pageUrl);
        break;
      case "meng_focus":
        setFocus(msg.key);
        break;
      case "meng_nav":
        sendResponse(step(msg.key, msg.dir));
        break;
      case "meng_goto":
        goTo(msg.id);
        break;
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && focusKey) setFocus(null);
  });

  load();
})();
