// Văn bản ghép của trang: nối mọi text node, gộp khoảng trắng, chèn khoảng trắng giữa các khối.
// Selector và việc tìm lại vị trí đều chạy trên chuỗi này, nên chữ nằm qua nhiều node vẫn khớp được.
(() => {
  const M = (window.__meng ||= {});
  const { makeSelector, snapToWord } = globalThis.MengMatch;

  const SKIP_TAGS = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|SVG)$/i;
  const BLOCKS =
    "p,li,ul,ol,blockquote,dd,dt,dl,td,th,tr,table,h1,h2,h3,h4,h5,h6,figcaption,figure,pre," +
    "article,section,div,main,header,footer,nav,aside,form,details,summary,body";
  const NODES_PER_STEP = 200;
  const IDLE_TIMEOUT_MS = 300;
  const MIN_SLICE_MS = 8; // trang bận thì hết thời gian chờ, vẫn làm một lát thay vì một bước
  const GLUE_GAP_PX = 1.5; // chênh lệch làm tròn giữa hai ký tự liền nhau ở hai node khác nhau

  class TextIndex {
    constructor() {
      this.text = "";
      this.segments = []; // { node, start, end, dropLead }, theo thứ tự trong DOM
    }

    // Generator để chạy rải rác lúc rảnh (M.runIdle) hoặc chạy hết một lượt (build()).
    *steps() {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode: (n) =>
          n.nodeType === Node.ELEMENT_NODE && SKIP_TAGS.test(n.nodeName)
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT,
      });
      const parts = [];
      const blockOf = new Map();
      let length = 0;
      let endsInSpace = true;
      let lastBlock = null;
      let forceBreak = false;
      let count = 0;

      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.nodeName === "BR") forceBreak = true;
          continue;
        }
        const parent = node.parentElement;
        if (!blockOf.has(parent)) blockOf.set(parent, parent.closest(BLOCKS));
        const block = blockOf.get(parent);
        if ((forceBreak || block !== lastBlock) && !endsInSpace) {
          parts.push(" "); // nếu không, cuối khối này sẽ dính vào đầu khối sau thành một từ
          length++;
          endsInSpace = true;
        }
        const collapsed = node.data.replace(/\s+/g, " ");
        const piece = endsInSpace && collapsed[0] === " " ? collapsed.slice(1) : collapsed;
        if (piece) {
          this.segments.push({ node, start: length, end: length + piece.length, dropLead: endsInSpace });
          parts.push(piece);
          length += piece.length;
          endsInSpace = piece[piece.length - 1] === " ";
          lastBlock = block;
          forceBreak = false;
        }
        if (++count % NODES_PER_STEP === 0) yield;
      }
      this.text = parts.join("");
    }

    build() {
      for (const _ of this.steps());
      return this;
    }

    // Vị trí trong văn bản ghép ↔ vị trí thô trong node: gộp khoảng trắng đúng như lúc dựng.
    rawOffset(seg, flat) {
      const data = seg.node.data;
      let f = seg.start;
      let inSpace = seg.dropLead;
      for (let i = 0; i < data.length; i++) {
        const space = /\s/.test(data[i]);
        if (space && inSpace) continue;
        if (f === flat) return i;
        f++;
        inSpace = space;
      }
      return data.length;
    }

    flatOffset(seg, raw) {
      const data = seg.node.data;
      let f = seg.start;
      let inSpace = seg.dropLead;
      for (let i = 0; i < raw && i < data.length; i++) {
        const space = /\s/.test(data[i]);
        if (space && inSpace) continue;
        f++;
        inSpace = space;
      }
      return f;
    }

    // Chỉ số segment đầu tiên từ lo trở đi không thoả pred; các segment thoả pred nằm liền ở đầu.
    lowerBound(pred, lo = 0) {
      let hi = this.segments.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (pred(this.segments[mid])) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }

    firstSegmentFrom(flat) {
      return this.lowerBound((s) => s.end <= flat);
    }

    // Range của [start, end) trong văn bản ghép; null nếu node đã rời trang.
    range(start, end) {
      const a = this.segments[this.firstSegmentFrom(start)];
      const b = this.segments[this.firstSegmentFrom(end - 1)];
      if (!a?.node.isConnected || !b?.node.isConnected) return null;
      const range = document.createRange();
      range.setStart(a.node, this.rawOffset(a, Math.max(start, a.start)));
      range.setEnd(b.node, this.rawOffset(b, Math.min(end, b.end) - 1) + 1);
      return range;
    }

    // Hai ký tự i - 1 và i có liền nhau trên màn hình không. Chỉ cần đo ở chỗ chuyển node: nav dạng
    // <a>Home</a><a>About</a> dính nhau trong văn bản ghép nhưng cách nhau bằng CSS.
    glued(i) {
      if (this.segments[this.firstSegmentFrom(i)]?.start !== i) return true;
      const a = this.range(i - 1, i)?.getBoundingClientRect();
      const b = this.range(i, i + 1)?.getBoundingClientRect();
      if (!a?.width || !b?.width) return false;
      return Math.abs(b.left - a.right) <= GLUE_GAP_PX && a.top < b.bottom && b.top < a.bottom;
    }

    // [start, end) của một Range bất kỳ (kể cả điểm mốc là element, như khi triple-click); null nếu ngoài index.
    offsetsOf(range) {
      const first = this.lowerBound((s) => range.comparePoint(s.node, s.node.length) < 0);
      const after = this.lowerBound((s) => range.comparePoint(s.node, 0) <= 0, first);
      if (first >= after) return null;
      const a = this.segments[first];
      const b = this.segments[after - 1];
      let start = a.node === range.startContainer ? this.flatOffset(a, range.startOffset) : a.start;
      let end = b.node === range.endContainer ? this.flatOffset(b, range.endOffset) : b.end;
      while (start < end && this.text[start] === " ") start++;
      while (end > start && this.text[end - 1] === " ") end--;
      return start < end ? { start, end } : null;
    }
  }

  M.TextIndex = TextIndex;

  // Selector cho vùng vừa bôi đen. Chạy ngay khi bấm nút M: đây là thao tác của người dùng, không phải lúc tải trang.
  M.selectorFor = (range) => {
    try {
      const index = new TextIndex().build();
      const at = index.offsetsOf(range);
      return at ? makeSelector(index.text, at.start, at.end) : null;
    } catch {
      return null;
    }
  };

  // Range đã mở tới ranh giới từ; null nếu mép đã đúng ranh giới hoặc vùng chọn nằm ngoài index.
  // Chạy khi bấm nút M, như selectorFor.
  M.snapRange = (range) => {
    try {
      const index = new TextIndex().build();
      const at = index.offsetsOf(range);
      if (!at) return null;
      const { start, end } = snapToWord(index.text, at.start, at.end, (i) => index.glued(i));
      return start === at.start && end === at.end ? null : index.range(start, end);
    } catch {
      return null;
    }
  };

  // Chạy generator rải rác trong requestIdleCallback; dừng (trả false) khi isCurrent() thành false.
  M.runIdle = (gen, isCurrent) =>
    new Promise((resolve) => {
      const tick = (deadline) => {
        if (!isCurrent()) return resolve(false);
        const until = performance.now() + Math.max(deadline.timeRemaining(), MIN_SLICE_MS);
        do {
          if (gen.next().done) return resolve(true);
        } while (performance.now() < until);
        requestIdleCallback(tick, { timeout: IDLE_TIMEOUT_MS });
      };
      requestIdleCallback(tick, { timeout: IDLE_TIMEOUT_MS });
    });
})();
