// Bôi đen → hiện nút nhỏ → bấm để tra từ (≤ 3 từ) hoặc dịch đoạn; mép nằm giữa từ thì lúc bấm tự bôi hết từ.
// UI nằm trong Shadow DOM để không đụng CSS của trang.
// input và textarea không có Range: vùng chọn lấy từ value (pending.field), nút M đặt theo vị trí chuột.
(() => {
  if (window.__mengLoaded) return;
  window.__mengLoaded = true;

  const M = window.__meng;
  const MAX_SELECTION = 3000;
  const PARAGRAPH_CAP = 2000;
  const NEIGHBOR_CAP = 800;
  const PANEL_WIDTH = 380;
  const ALSO_IN_CAP = 48;
  const BLOCK_SELECTOR =
    "p,li,blockquote,dd,dt,td,th,h1,h2,h3,h4,h5,h6,figcaption,pre,article,section,div";

  // UI chỉ dựng khi cần lần đầu: script chạy ở mọi frame, kể cả iframe không bao giờ có selection.
  let host, trigger, panel;
  let pending = null; // { text, mode, rect, và range hoặc field: { el, start, end } }; ngữ cảnh chỉ lấy khi bấm nút M
  let port = null;
  let snapWords = true; // cài đặt "Tự bôi hết từ"
  let hover = null; // popup đang mở là popup hover: { kind, start, end, rect }

  function ensureUi() {
    if (host) return;
    host = document.createElement("meng-root");
    host.style.cssText = "all: initial; position: fixed; top: 0; left: 0; z-index: 2147483647;";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>${css()}</style><button class="trigger" hidden title="Tra với Meng">M</button><div class="panel" hidden></div>`;
    trigger = shadow.querySelector(".trigger");
    panel = shadow.querySelector(".panel");
    (document.body || document.documentElement).appendChild(host);

    trigger.addEventListener("mousedown", (e) => e.preventDefault()); // giữ selection
    trigger.addEventListener("click", () => {
      if (!pending) return;
      const selection = snapSelection(pending);
      hideTrigger();
      lookupRange(selection);
    });
  }

  // Chỉ đổi vùng bôi đen sau khi bấm M: người đang bôi để sao chép không bị đụng tới.
  function snapSelection(selection) {
    if (selection.field) return snapWords ? snapField(selection) : selection;
    const range = snapWords && M.snapRange(selection.range);
    if (!range) return selection;
    window.getSelection().setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
    const text = selectedText(range);
    return { text, mode: detectMode(text), range, rect: range.getBoundingClientRect() };
  }

  function snapField(selection) {
    const { el, start, end } = selection.field;
    const snapped = globalThis.MengMatch.snapToWord(el.value, start, end);
    if (snapped.start === start && snapped.end === end) return selection;
    el.setSelectionRange(snapped.start, snapped.end);
    const text = squeeze(el.value.slice(snapped.start, snapped.end));
    return { ...selection, text, mode: detectMode(text), field: { el, ...snapped } };
  }

  function lookupRange({ text, mode, range, rect, field }) {
    if (field) openPanel({ text, mode, rect, context: fieldContext(field, text), selector: null });
    else openPanel({ text, mode, rect, context: extractContext(range, text), selector: M.selectorFor(range) });
  }

  function dismiss() {
    if (!host) return;
    hideTrigger();
    closePanel();
  }

  // ---------- Bắt selection ----------

  document.addEventListener("mouseup", (e) => {
    if (e.composedPath().includes(host)) return;
    setTimeout(() => onSelectionDone(e), 10);
  });

  document.addEventListener("mousedown", (e) => {
    if (!e.composedPath().includes(host)) dismiss();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") dismiss();
  });

  // Selection có thể mất mà không có mousedown: trang tự đổi nội dung, Back trên SPA.
  document.addEventListener("selectionchange", () => {
    if (trigger && !trigger.hidden && !selectedText(window.getSelection())) hideTrigger();
  });

  M.dismissPopup = dismiss;

  chrome.storage.local.get({ snapToWord: true }).then((s) => (snapWords = s.snapToWord));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.snapToWord) snapWords = changes.snapToWord.newValue;
  });

  function squeeze(text) {
    return text.replace(/\s+/g, " ").trim();
  }

  // Chrome trả cả chữ bôi trong textarea ở đây, nên listener selectionchange dùng được cho hai trường hợp.
  function selectedText(selection) {
    return squeeze(selection.toString());
  }

  const lookable = (text) => text && text.length <= MAX_SELECTION && /[a-zA-Z]/.test(text);

  // Vùng bôi đen trong input/textarea đang focus. Không đọc ô mật khẩu; email, number không có selectionStart.
  function fieldSelection() {
    const el = document.activeElement;
    if (!el || !/^(INPUT|TEXTAREA)$/.test(el.tagName) || el.type === "password") return null;
    const { selectionStart: start, selectionEnd: end } = el;
    return start < end ? { el, start, end } : null;
  }

  // Không đo được chữ trong ô nhập, nên lấy dòng tại vị trí nhả chuột thay cho khung của selection.
  function pointerLine(e, el) {
    const half = (parseFloat(getComputedStyle(el).lineHeight) || 20) / 2;
    return { left: e.clientX, right: e.clientX, top: e.clientY - half, bottom: e.clientY + half };
  }

  function onSelectionDone(e) {
    const field = fieldSelection();
    if (field) {
      const text = squeeze(field.el.value.slice(field.start, field.end));
      if (!lookable(text)) return;
      const rect = pointerLine(e, field.el);
      pending = { text, mode: detectMode(text), field, rect };
      showTrigger(rect);
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const text = selectedText(sel);
    if (!lookable(text)) return;

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    // Nút M đặt cạnh dòng cuối có chữ của selection, không phải góc khung bao.
    const lines = [...range.getClientRects()].filter((r) => r.width > 1);
    const lastLine = lines[lines.length - 1] || rect;
    pending = { text, mode: detectMode(text), range: range.cloneRange(), rect };
    showTrigger(lastLine);
  }

  function detectMode(text) {
    const words = text.split(" ").length;
    return words <= 3 && text.length <= 40 && !/[.!?;:]/.test(text) ? "word" : "paragraph";
  }

  // ---------- Lấy ngữ cảnh ----------

  function blockOf(node) {
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    return el?.closest(BLOCK_SELECTOR) || document.body;
  }

  function cleanText(el) {
    return squeeze(el?.innerText || "");
  }

  function clip(text, cap, fromEnd = false) {
    if (text.length <= cap) return text;
    return fromEnd ? "…" + text.slice(-cap) : text.slice(0, cap) + "…";
  }

  function extractContext(range, selected) {
    // Lấy khối theo điểm đầu selection: triple-click hay kéo qua nhiều đoạn làm
    // commonAncestor thành cả <body>.
    const block = blockOf(range.startContainer);
    const endBlock = range.endOffset === 0 && range.endContainer !== range.startContainer
      ? block // triple-click: điểm cuối nằm ở đầu khối kế tiếp
      : blockOf(range.endContainer);
    const lastBlock = block.contains(endBlock) || endBlock.contains(block) ? block : endBlock;
    const paragraph = cleanText(block);

    // Vị trí selection trong đoạn, để cắt câu và căn giữa khi đoạn quá dài.
    let offset = paragraph.indexOf(selected);
    try {
      const pre = document.createRange();
      pre.selectNodeContents(block);
      pre.setEnd(range.startContainer, range.startOffset);
      const guess = pre.toString().replace(/\s+/g, " ").trimStart().length;
      const near = paragraph.indexOf(selected, Math.max(0, guess - 20));
      if (near !== -1) offset = near;
    } catch {}

    return buildContext({
      paragraph,
      offset,
      selected,
      before: neighborText(block, "previousElementSibling"),
      after: neighborText(lastBlock, "nextElementSibling"),
    });
  }

  // Trong ô nhập, đoạn là các dòng chứa vùng chọn, phần còn lại của value là ngữ cảnh trước và sau.
  function fieldContext({ el, start, end }, selected) {
    const value = el.value;
    const from = value.lastIndexOf("\n", start - 1) + 1;
    const newline = value.indexOf("\n", end);
    const to = newline === -1 ? value.length : newline;
    const paragraph = squeeze(value.slice(from, to));
    const guess = squeeze(value.slice(from, start)).length;
    const offset = Math.max(0, paragraph.indexOf(selected, Math.max(0, guess - 2)));
    return buildContext({
      paragraph,
      offset,
      selected,
      before: squeeze(value.slice(0, from)),
      after: squeeze(value.slice(to)),
    });
  }

  function buildContext({ paragraph, offset, selected, before, after }) {
    const sentence = sentenceAround(paragraph, offset, selected.length);
    if (paragraph.length > PARAGRAPH_CAP) {
      const start = Math.max(0, offset - PARAGRAPH_CAP / 2);
      paragraph = (start > 0 ? "…" : "") + paragraph.slice(start, start + PARAGRAPH_CAP) + "…";
    }

    return {
      url: location.href,
      title: document.title || cleanText(document.querySelector("h1")),
      sentence,
      paragraph,
      before: clip(before, NEIGHBOR_CAP, true),
      after: clip(after, NEIGHBOR_CAP),
    };
  }

  function sentenceAround(text, offset, length) {
    const head = text.slice(0, offset);
    const startMatch = [...head.matchAll(/[.!?]["')\]]?\s+/g)].pop();
    const start = startMatch ? startMatch.index + startMatch[0].length : 0;
    const tail = text.slice(offset + length);
    const endMatch = tail.match(/[.!?]["')\]]?(\s|$)/);
    const end = endMatch ? offset + length + endMatch.index + 1 : text.length;
    return clip(text.slice(start, end).trim(), 600);
  }

  const SKIP_TAGS = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|MENG-ROOT|NAV|ASIDE|FOOTER)$/;

  function neighborText(block, dir) {
    let el = block[dir];
    let out = "";
    while (el && out.length < NEIGHBOR_CAP) {
      const t = SKIP_TAGS.test(el.tagName) ? "" : cleanText(el);
      if (t) out = dir === "previousElementSibling" ? t + " " + out : out + " " + t;
      el = el[dir];
    }
    return out.trim();
  }

  // ---------- UI ----------

  function showTrigger(rect) {
    ensureUi();
    trigger.hidden = false;
    trigger.style.left = clampX(rect.right + 4, 28) + "px";
    trigger.style.top = clampY(rect.bottom + 4, 28) + "px";
  }

  function hideTrigger() {
    trigger.hidden = true;
    pending = null; // không giữ Range (và các node của nó) lâu hơn cần thiết
  }

  function clampX(x, w) {
    return Math.max(8, Math.min(x, window.innerWidth - w - 8));
  }

  function clampY(y, h) {
    return Math.max(8, Math.min(y, window.innerHeight - h - 8));
  }

  function closePanel() {
    hover = null;
    panel.hidden = true;
    panel.classList.remove("compact");
    panel.replaceChildren();
    if (port) {
      if (chrome.runtime?.id) port.disconnect();
      port = null;
    }
  }

  // Reload extension không nạp lại script ở tab đang mở: bản cũ còn chạy nhưng mất chrome.runtime.
  function showIfStale() {
    if (chrome.runtime?.id) return false;
    panel.replaceChildren(el("div", "muted", "Meng vừa được cập nhật. Tải lại trang để dùng tiếp."));
    return true;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // Link kiểu nút: bỏ qua hành động nếu extension vừa reload.
  function actionLink(text, onClick) {
    const link = el("a", null, text);
    link.href = "#";
    link.onclick = (e) => {
      e.preventDefault();
      if (!showIfStale()) onClick();
    };
    return link;
  }

  function headRow(text) {
    const head = el("div", "head");
    head.append(el("div", "selected", text));
    return head;
  }

  function openPanel({ text, mode, context, rect, selector, force }) {
    closePanel();
    panel.hidden = false;
    if (showIfStale()) {
      positionPanel(rect);
      return;
    }

    const speak = el("button", "icon", "🔊");
    speak.title = "Đọc";
    speak.onclick = () => {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "en-US";
      speechSynthesis.speak(u);
    };

    // Dịch đoạn không lặp lại câu đã chọn: câu vẫn đang bôi đen ngay trên trang.
    if (mode === "word") {
      const head = headRow(text);
      head.append(speak);
      panel.append(head);
    }

    const dictBox = el("div", "dict");
    if (mode === "word") {
      dictBox.append(el("div", "muted", "Đang tra từ điển…"));
      panel.append(dictBox);
    }

    const aiBox = el("div", "ai");
    const aiHead = el("div", "head");
    aiHead.append(el("div", "label", mode === "word" ? "Nghĩa trong ngữ cảnh" : "Bản dịch"));
    if (mode !== "word") aiHead.append(speak);
    aiBox.append(aiHead);
    const aiText = el("div", "ai-text muted", "Đang hỏi Claude…");
    aiBox.append(aiText);
    panel.append(aiBox);

    const foot = el("div", "foot");
    panel.append(foot);

    positionPanel(rect);

    port = chrome.runtime.connect({ name: "lookup" });
    let streamNode = null; // dịch đoạn: nối vào một Text node thay vì gán lại textContent mỗi mảnh
    port.onMessage.addListener((msg) => {
      switch (msg.type) {
        case "dict":
          renderDict(dictBox, msg.data);
          break;
        case "ai_delta":
          if (!streamNode) {
            streamNode = document.createTextNode("");
            aiText.replaceChildren(streamNode);
            aiText.classList.remove("muted");
          }
          streamNode.appendData(msg.text);
          break;
        case "ai_word":
          aiText.classList.remove("muted");
          renderWordAnswer(aiText, msg.data, msg.text);
          break;
        case "ai_done":
          aiBox.append(el("div", "tokens", msg.usageText));
          break;
        case "ai_skipped":
          if (msg.reason === "no_key") {
            aiText.textContent = "Chưa có Claude API key. ";
            aiText.append(actionLink("Mở cài đặt", () => chrome.runtime.sendMessage({ type: "open_options" })));
          } else {
            aiBox.remove();
          }
          break;
        case "error":
          aiText.textContent = "Lỗi: " + msg.message;
          aiText.className = "ai-text error";
          break;
        case "saved":
          if (msg.existing) {
            foot.replaceChildren(el("span", "muted", "Đã tra trước đó · "));
            foot.append(actionLink("Tra lại", () => openPanel({ text, mode, context, rect, selector, force: true })));
          } else {
            renderSaved(foot, msg.id);
          }
          break;
      }
      positionPanel(rect);
    });
    port.postMessage({ mode, text, context, selector, force });
  }

  // Nghĩa dịch, phiên âm và các nghĩa theo từ loại; dùng cho cả popup tra và hover (bản rút gọn, không có definitions).
  function renderDictTop(box, data, maxTerms) {
    const top = el("div", "dict-top");
    top.append(el("span", "translation", data.translation));
    if (data.phonetic) top.append(el("span", "phonetic", data.phonetic));
    box.append(top);

    for (const s of data.senses) {
      const row = el("div", "sense");
      row.append(el("span", "pos", s.pos), el("span", null, s.terms.slice(0, maxTerms).join(", ")));
      box.append(row);
    }
  }

  function renderDict(box, data) {
    box.replaceChildren();
    if (!data) {
      box.append(el("div", "muted", "Không tìm thấy trong từ điển."));
      return;
    }
    renderDictTop(box, data);

    if (data.definitions.length) {
      const details = el("details", "defs");
      details.append(el("summary", null, `Định nghĩa tiếng Anh (${data.definitions.length})`));
      for (const d of data.definitions) {
        const item = el("div", "def");
        item.append(el("span", "pos", d.pos), el("span", null, d.gloss));
        if (d.example) item.append(el("div", "example", d.example));
        details.append(item);
      }
      box.append(details);
    }
  }

  // data: các mục do background tách (src/lib/answer.js); null thì hiện nguyên văn.
  function renderWordAnswer(box, data, text) {
    if (!data) {
      box.textContent = text;
      return;
    }
    box.replaceChildren();
    if (data.meaning) box.append(el("div", "ai-meaning", data.meaning));
    if (data.note) box.append(el("div", "ai-note", data.note));
    if (data.sentence) {
      box.append(el("div", "label sub", "Dịch câu"), el("div", null, data.sentence));
    }
  }

  function renderSaved(foot, id) {
    foot.replaceChildren(el("span", "muted", "Đã lưu ✓"));
    const undo = actionLink("Bỏ lưu", () =>
      chrome.runtime.sendMessage({ type: "unsave", id }, () => {
        foot.replaceChildren(el("span", "muted", "Đã bỏ lưu"));
      })
    );
    foot.append(" · ", undo);
  }

  // ---------- Popup hover ----------

  M.hoverShown = () => hover;
  M.isPopupEvent = (e) => !!host && e.composedPath().includes(host);
  M.popupRect = () => panel.getBoundingClientRect();
  // Đang có nút M hoặc popup tra: hover không được chen vào.
  M.popupBusy = () => !!host && (!trigger.hidden || (!panel.hidden && !hover));
  M.closeHover = () => {
    if (hover) closePanel();
  };

  M.showHover = (hit) => {
    ensureUi();
    closePanel();
    hover = hit;
    panel.hidden = false;
    panel.classList.add("compact");
    if (hit.kind === "looked") renderLooked(hit.record, hit.alsoIn);
    else renderOpen(hit);
  };

  function renderLooked(record, alsoIn) {
    // Dấu dịch đoạn chỉ là một ký tự: nhãn nói rõ đây là bản dịch đã lưu, không lặp lại câu gốc.
    panel.replaceChildren(record.mode === "word" ? headRow(record.text) : el("div", "label", "Bản dịch đã lưu"));
    const meaningClass = record.mode === "word" ? "ai-meaning" : null; // bản dịch dài, in đậm cả đoạn khó đọc
    panel.append(record.meaning ? el("div", meaningClass, clip(record.meaning, 300)) : el("div", "muted", "Chưa có nghĩa."));
    const foot = el("div", "foot");
    foot.append(actionLink("Chi tiết", () => chrome.runtime.sendMessage({ type: "open_side_panel", id: record.id })));
    panel.append(foot);
    for (const other of alsoIn) {
      const row = el("div", "also", "Cũng nằm trong: ");
      row.append(actionLink(clip(other.text, ALSO_IN_CAP), () => renderLooked(other, [])));
      panel.append(row);
    }
    positionPanel(hover.rect);
  }

  function renderOpen(hit) {
    const { text, dict, range, rect } = hit;
    panel.append(headRow(text));
    if (dict) {
      renderDictTop(panel, dict, 4);
    } else {
      panel.append(el("div", "muted", "Chưa có nghĩa từ điển."));
    }
    const ask = el("button", "ask", "Hỏi Claude nghĩa ở câu này");
    ask.onclick = () => {
      if (!showIfStale()) lookupRange({ text, mode: "word", range, rect });
    };
    panel.append(ask);
    positionPanel(rect);
  }

  function positionPanel(rect) {
    // Đặt ở phía còn nhiều chỗ hơn (dưới hoặc trên selection), không bao giờ che selection.
    const spaceBelow = window.innerHeight - rect.bottom - 16;
    const spaceAbove = rect.top - 16;
    const placeBelow = spaceBelow >= 240 || spaceBelow >= spaceAbove;
    panel.style.maxHeight = Math.max(120, Math.min(window.innerHeight * 0.6, placeBelow ? spaceBelow : spaceAbove)) + "px";
    panel.style.left = clampX(rect.left, PANEL_WIDTH) + "px";
    // Chỉ đo chiều cao khi đặt phía trên: hàm này chạy sau mỗi mảnh stream và offsetHeight ép layout.
    panel.style.top = (placeBelow ? rect.bottom + 8 : Math.max(8, rect.top - panel.offsetHeight - 8)) + "px";
  }

  function css() {
    return `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .trigger {
        position: fixed; width: 26px; height: 26px; border-radius: 50%; border: none; cursor: pointer;
        background: #2563eb; color: #fff; font: 600 13px/26px sans-serif; padding: 0;
        box-shadow: 0 2px 6px rgba(0,0,0,.25);
      }
      .trigger[hidden], .panel[hidden] { display: none; }
      .panel {
        position: fixed; width: ${PANEL_WIDTH}px; overflow: auto; padding: 12px 14px;
        background: #fff; color: #1f2937; border-radius: 10px; font-size: 14px; line-height: 1.5;
        box-shadow: 0 8px 28px rgba(0,0,0,.2); border: 1px solid #e5e7eb;
      }
      .head { display: flex; gap: 8px; align-items: flex-start; justify-content: space-between; }
      .selected { font-weight: 600; font-size: 15px; }
      .icon { border: none; background: none; cursor: pointer; font-size: 15px; padding: 0 2px; }
      .dict { margin-top: 6px; }
      .dict-top { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
      .translation { font-size: 16px; color: #1d4ed8; font-weight: 600; }
      .phonetic { color: #6b7280; }
      .sense, .def { margin-top: 4px; }
      .pos { color: #9333ea; font-style: italic; margin-right: 6px; }
      .defs { margin-top: 6px; }
      .defs summary { cursor: pointer; color: #4b5563; font-size: 13px; }
      .example { color: #6b7280; font-style: italic; margin-left: 12px; }
      .ai { margin-top: 10px; padding-top: 8px; border-top: 1px solid #f3f4f6; }
      .label { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: #9ca3af; margin-bottom: 2px; }
      .ai-text { white-space: pre-wrap; }
      .ai-meaning { font-weight: 600; color: #111827; }
      .ai-note { color: #4b5563; font-size: 13px; margin-top: 2px; }
      .label.sub { margin-top: 8px; }
      .ai:first-child { margin-top: 0; padding-top: 0; border-top: none; }
      .muted { color: #9ca3af; }
      .error { color: #dc2626; }
      .foot { margin-top: 8px; font-size: 12px; color: #9ca3af; }
      .panel.compact { padding: 8px 12px; font-size: 13px; }
      .panel.compact .selected { font-size: 14px; }
      .also { margin-top: 4px; font-size: 12px; color: #6b7280; }
      .ask {
        margin-top: 8px; padding: 4px 10px; border: 1px solid #2563eb; border-radius: 6px;
        background: #fff; color: #2563eb; font-size: 13px; cursor: pointer;
      }
      .tokens { margin-top: 4px; font-size: 11px; color: #9ca3af; font-variant-numeric: tabular-nums; }
      a { color: #2563eb; cursor: pointer; }
    `;
  }
})();
