// Giá Claude Haiku 5.5 (USD / 1 triệu token, prompt ≤ 100K token). Chi phí luôn tính lại từ số token, không lưu.
const PRICE_PER_MTOK = { input: 0.1, output: 0.5 };

export function estimateCostUsd(u) {
  return (u.input_tokens * PRICE_PER_MTOK.input + u.output_tokens * PRICE_PER_MTOK.output) / 1e6;
}

// Dòng token và chi phí. Popup nhận sẵn chuỗi này qua message ai_done vì content script không import được module.
export function formatUsage(u) {
  const cache = u.cache_read_input_tokens ? ` (cache đọc ${u.cache_read_input_tokens})` : "";
  return `${u.input_tokens} token vào${cache} · ${u.output_tokens} token ra · ~$${estimateCostUsd(u).toFixed(5)}`;
}
