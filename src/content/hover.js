// Hover trên chỗ đã đánh dấu. Highlight API không có sự kiện chuột, nên tự theo dõi mousemove (có throttle).
// Chỉ đọc sự kiện, không chặn gì, nên link của trang vẫn bấm được bình thường.
(() => {
  const M = (window.__meng ||= {});
  if (window !== window.top) return;

  const THROTTLE_MS = 60;
  const SHOW_DELAY_MS = 200;
  const CLOSE_DELAY_MS = 300;

  let lastCheck = 0;
  let trailing = null;
  let pointer = null; // { x, y, overPopup }
  let showTimer = null;
  let closeTimer = null;
  let armed = null; // vùng đang chờ hiện

  const sameRegion = (a, b) => !!a && !!b && a.kind === b.kind && a.start === b.start && a.end === b.end;

  function cancelShow() {
    clearTimeout(showTimer);
    armed = null;
  }

  function cancelClose() {
    clearTimeout(closeTimer);
    closeTimer = null;
  }

  // Dải trống giữa chữ và popup: chuột đi chậm qua đây thì popup không đóng.
  function inCorridor({ x, y }, anchor, popup) {
    if (x < popup.left || x > popup.right) return false;
    return popup.top >= anchor.bottom
      ? y >= anchor.bottom - 2 && y <= popup.top + 2
      : y >= popup.bottom - 2 && y <= anchor.top + 2;
  }

  function check() {
    lastCheck = performance.now();
    const p = pointer;
    if (!p || !chrome.runtime?.id) return;
    if (M.popupBusy()) return cancelShow();
    const shown = M.hoverShown();
    const hit = p.overPopup ? null : M.hitTest(p.x, p.y);

    if (shown && (p.overPopup || inCorridor(p, shown.rect, M.popupRect()) || sameRegion(hit, shown))) {
      cancelShow();
      cancelClose();
      return;
    }
    if (hit) {
      cancelClose();
      if (sameRegion(hit, armed)) return;
      cancelShow();
      armed = hit;
      showTimer = setTimeout(() => {
        armed = null;
        if (!M.popupBusy()) M.showHover(hit);
      }, SHOW_DELAY_MS);
      return;
    }
    cancelShow();
    if (shown && !closeTimer) {
      closeTimer = setTimeout(() => {
        closeTimer = null;
        M.closeHover();
      }, CLOSE_DELAY_MS);
    }
  }

  document.addEventListener(
    "mousemove",
    (e) => {
      if (e.buttons) {
        // Đang kéo bôi đen.
        pointer = null;
        cancelShow();
        return;
      }
      if (!M.isActive() && !M.hoverShown()) return;
      pointer = { x: e.clientX, y: e.clientY, overPopup: M.isPopupEvent(e) };
      if (trailing) return;
      const wait = Math.max(0, THROTTLE_MS - (performance.now() - lastCheck));
      trailing = setTimeout(() => {
        trailing = null;
        check();
      }, wait);
    },
    { passive: true }
  );

  document.addEventListener(
    "mousedown",
    () => {
      pointer = null; // bỏ cả lần kiểm tra đang chờ throttle
      cancelShow();
    },
    true
  );

  window.addEventListener(
    "scroll",
    () => {
      cancelShow();
      M.closeHover();
    },
    { capture: true, passive: true }
  );
})();
