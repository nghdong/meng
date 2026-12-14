# Meng: tra từ tiếng Anh

Bôi đen chữ trên trang web rồi bấm nút **M** xanh để:

- **Tra từ** (tối đa 3 từ): xem nghĩa từ điển (Google Translate, Free Dictionary) và nghĩa trong ngữ cảnh do Claude giải thích.
- **Dịch đoạn**: Claude dịch đoạn đã chọn, dùng đoạn trước, đoạn sau và tiêu đề bài làm ngữ cảnh.

Mọi lần tra được lưu kèm câu, đoạn và URL. Chỗ đã tra được gạch chân ngay trên trang, hover để xem lại nghĩa mà không gọi API, kể cả sau khi tải lại trang.

Bấm icon extension để mở side panel: danh sách từ của trang, điều hướng ↑↓ như Ctrl+F, ẩn đánh dấu theo trang hoặc website. Từ panel mở được trang lịch sử: các lần tra cùng một từ gộp thành một mục có số lần, sắp được theo số lần tra, ẩn được từ đã thuộc mà không mất dữ liệu, tìm kiếm, xuất JSON và xoá hàng loạt.

## Cài extension

1. Mở `chrome://extensions` và bật **Developer mode**.
2. Bấm **Load unpacked** rồi chọn thư mục này.
3. Mở trang Options của extension và dán Claude API key. Tạo key ở mục **API keys** trong Claude Console.

Nếu chưa có key, tra từ vẫn hiện nghĩa từ điển, nhưng dịch đoạn không chạy. Để tắt phần giải nghĩa của Claude khi tra từ, bỏ chọn ô tương ứng ở trang Options.

## Giới hạn

- Nguồn Google là endpoint nội bộ, không chính thức. Nếu nguồn này hỏng, popup vẫn có phần Claude.
- Lịch sử nằm trong IndexedDB của extension. Gỡ extension là mất lịch sử, nên thỉnh thoảng hãy xuất JSON.
- Đánh dấu chỉ chạy ở frame trên cùng và không vào được Shadow DOM của trang. Trong iframe vẫn tra từ được nhưng không gạch chân.

## Phát triển

Dự án không có bước build. Sau khi sửa mã, bấm nút reload của extension ở `chrome://extensions`, rồi tải lại trang đang đọc. Tab mở từ trước vẫn chạy script cũ, và popup ở tab đó sẽ nhắc tải lại trang.

Để thử popup mà không cài extension, chạy server tĩnh ở thư mục gốc:

```bash
python3 -m http.server 8765 --bind 127.0.0.1
```

Sau đó mở `http://localhost:8765/tests/manual/content-harness.html`. Trang này giả lập `chrome.runtime` và không gọi mạng, chỉ thử được nút M và popup. Thêm `?old=1` vào URL để thử câu trả lời định dạng cũ.

Hai test sau không gọi API thật. Chúng cần Node, cài ở `~/.local/node`:

```bash
node tests/claude-stream.test.mjs
```

```bash
node tests/match.test.mjs
```

Để thử gạch chân, hover và side panel, chạy test end-to-end. Test này nạp extension thật vào Chromium ẩn, không mở cửa sổ, trỏ mọi API về `tests/manual/mock-server.mjs`, và không dùng key thật:

```bash
bash tests/e2e/regress.sh
```

Khi tự viết kịch bản bằng agent-browser, cần biết các điểm sau:

- Với `--extension`, agent-browser mở cửa sổ thật nếu không truyền `--headless=new` trong `--args`.
- Khi chạy ẩn, phải gọi CDP `Page.bringToFront` cho trang cần test. Nếu không, trang không nhận khung hình và `mouse move` treo 5 giây.
- `agent-browser press Escape` làm trang chuyển sang hidden. Dùng `KeyboardEvent` tự phát thay thế.
- `agent-browser tab list` không thấy side panel, nhưng panel là một target trong `/json/list` của cổng CDP (xem `tests/e2e/panel.mjs`).

## Tài liệu

- [Meng hoạt động thế nào](docs/how-it-works.html): các luồng tra, ngữ cảnh, nguồn dữ liệu, chi phí, và giới hạn. Mở file bằng trình duyệt.
- [Vì sao Meng được làm như vậy](docs/decisions.md): các quyết định đã chốt và lý do.
