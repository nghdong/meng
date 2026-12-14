# meng-chrome-extension

Chrome extension tra từ khi bôi đen. JS thuần, Manifest V3, không có bước build (máy không cài Node).

## Tài liệu

- [docs/decisions.md](docs/decisions.md): quyết định đã chốt và lý do. Đọc trước khi đổi nguồn từ điển, cách gọi Claude, hoặc cách lưu lịch sử.
- [docs/how-it-works.html](docs/how-it-works.html): hành vi của extension với người dùng, cập nhật khi hành vi đổi.
- [README.md](README.md), mục Phát triển: cách reload, chạy harness popup, chạy test.

Giao thức port `lookup` nằm ở comment đầu `src/background/index.js`. Schema bản ghi nằm ở comment đầu `src/lib/db.js`. Cập nhật các comment này khi đổi mã.

## Quy tắc

- API key không nằm trong mã extension.
- Không dùng key hay token của sản phẩm khác.
- Nguồn tra từ hoặc dịch: dùng nguồn miễn phí, sắp theo chất lượng, chuyển nguồn khi lỗi hoặc rỗng.
- Content script không import được module. Mã cần module chạy ở background, rồi gửi kết quả qua message.
- Lưu mọi lần tra kèm ngữ cảnh. MVP chưa làm game, ôn tập hay phân tích.
