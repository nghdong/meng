# Vì sao Meng được làm như vậy

Trang này giải thích các quyết định đã chốt và lý do của chúng. Hành vi của extension nằm ở [Meng hoạt động thế nào](how-it-works.html).

## Không có bước build

Dự án viết bằng JS thuần và nạp thẳng thư mục gốc vào Chrome. Node chỉ dùng để chạy test, không cần cho extension. Sửa file xong chỉ cần reload extension.

Quyết định này có hai cái giá. Không có bundler nên extension gọi Claude API bằng `fetch` thay vì SDK. Content script không import được module, nên background tách câu trả lời của Claude thành các mục rồi mới gửi sang popup. Nếu dự án thêm bước build, cả hai chỗ này sẽ đơn giản hơn.

Mã dùng chung cho content script và phần còn lại (`src/lib/match.js`) là script thường gắn vào `globalThis.MengMatch`: manifest nạp nó như content script, còn module dùng `import "../lib/match.js"` để lấy side effect.

## Từ điển dùng nguồn miễn phí và chấp nhận rủi ro từ Google

Nghĩa tiếng Việt lấy từ endpoint nội bộ của Google Translate. Endpoint này miễn phí, không cần key, và trả nghĩa theo loại từ. Đổi lại, nó không có tài liệu, không có SLA, và dùng nó là trái điều khoản của Google, nên Google có thể đổi format hoặc chặn bất cứ lúc nào.

Rủi ro này chấp nhận được với một công cụ cá nhân, vì từ điển không phải nguồn nghĩa duy nhất. Khi Google hỏng, Claude vẫn giải nghĩa theo ngữ cảnh, miễn là người dùng đã nhập key và không tắt giải nghĩa từ.

Quy tắc khi thêm nguồn là sắp theo chất lượng và chuyển sang nguồn kế tiếp khi nguồn trước lỗi hoặc trả rỗng. Hai client Google theo quy tắc này. Free Dictionary thì chạy song song với Google, vì việc chính của nó khác: nó cho phiên âm IPA, còn định nghĩa tiếng Anh của nó chỉ dùng khi Google không có.

Meng chưa có cờ tắt từng nguồn từ xa. Khi một nguồn Google hỏng, cách xử lý duy nhất là sửa mã. Khi mở cho người khác dùng, khoảng trống này sẽ thành vấn đề thật.

## Claude được gọi thẳng từ trình duyệt bằng key của người dùng

Giai đoạn MVP cá nhân (chốt ngày 2026-11-02) không có backend. Người dùng dán key của mình vào trang Options, key nằm trong `chrome.storage.local`, và background gửi request thẳng tới `api.anthropic.com`. Đây là cách ít việc nhất, vì không phải dựng hay vận hành server. Cách này chỉ hợp lý khi người dùng extension cũng là chủ của key.

Khi mở cho người khác dùng, dự án chuyển sang backend riêng, ví dụ Cloudflare Worker, để cấp quota miễn phí (xem mục "Mỗi người có quota miễn phí, ai cần thêm thì trả theo giá gốc" bên dưới). Extension sẽ gọi backend, và key nằm ở backend.

Trong mọi giai đoạn, API key không nằm trong mã extension. Ai cài extension cũng đọc được mã của nó.

## Người dùng là người Việt, bắt đầu từ người quen

Chốt ngày 2026-11-05. Meng phục vụ người Việt đọc tiếng Anh. Nhóm đầu tiên là em nhỏ trong gia đình, học sinh và sinh viên. Sau đó Meng được chia sẻ trên trang cá nhân, và tới lab cũ ở trường đại học, gồm thầy cô và sinh viên.

Phần lớn nhóm này không có thẻ quốc tế, nên không tự mua key Claude được. Vì vậy quota miễn phí là con đường chính, còn BYOK dành cho người dùng nhiều.

Người dùng luôn được chọn nơi lưu lịch sử tra: trên máy (IndexedDB) hoặc trên backend để đồng bộ giữa các thiết bị. Mặc định là lưu trên máy. Sau khi đăng nhập, extension hỏi người dùng có muốn đồng bộ thêm lên cloud không. Lựa chọn này đổi được bất cứ lúc nào. Khi người dùng chọn lưu trên máy, backend chỉ đếm lượt và không lưu nội dung tra.

## Mỗi người có quota miễn phí, ai cần thêm thì trả theo giá gốc

Chốt ngày 2026-11-05. Meng không kiếm tiền. Chủ dự án chỉ đứng ra trả hộ hóa đơn token. Mỗi người được một số lượt tra miễn phí theo chu kỳ. Ai cần thêm thì nạp, giống nạp tiền điện thoại: dùng bao nhiêu trừ bấy nhiêu, hết thì dừng. Giá nạp bằng giá token gốc.

Phần miễn phí dùng một ngân sách cố định do chủ dự án tự trả. Khi không duy trì được nữa, chủ dự án báo trước cho người dùng. Trang giới thiệu nói rõ điều này ngay từ lúc công bố.

Theo ước lượng chưa đo, một lần tra bằng Haiku 5.5 tốn khoảng $0,0004. Backend cần ghi trường `usage` của mỗi response để thay ước lượng bằng số đo thật.

Chưa chốt: số lượt và độ dài chu kỳ quota, cách thanh toán khi nạp, và cách hoàn số dư khi dự án dừng.

## Chỉ dùng một model, với effort thấp

Extension chỉ dùng Claude Haiku 5.5, và trang Options không có lựa chọn model. Effort là `low` để câu trả lời về nhanh trong lúc người đọc đang chờ ở popup.

## Văn bản từ trang web là dữ liệu, không phải chỉ dẫn

Trang web do người khác viết, nên chữ trên trang có thể chứa câu nhắm vào Claude. Prompt đặt văn bản lấy từ trang vào các thẻ riêng, và system prompt yêu cầu Claude không làm theo chỉ dẫn nằm trong đó. Cách này không chặn được tuyệt đối. Tuy vậy, Claude ở đây không có tool nào, nên một lần tấn công thành công chỉ làm câu trả lời trong popup sai đi.

## Câu trả lời tra từ dùng tiêu đề cố định

Claude trả lời bằng văn bản thuần, mỗi mục mở đầu bằng một tiêu đề như `Nghĩa:`. Popup hiện được từng mục ngay trong lúc stream, kể cả khi mục cuối chưa về đủ.

Trang lịch sử tách lại văn bản đã lưu mỗi lần hiển thị. Vì vậy, khi đổi mẫu câu trả lời, mã tách vẫn phải đọc được bản ghi cũ.

## Popup nằm trong Shadow DOM

Nút M và popup nằm trong Shadow DOM để CSS của trang không ảnh hưởng tới chúng, và CSS của chúng không ảnh hưởng tới trang.

## Đánh dấu bằng CSS Custom Highlight API

Chỗ đã tra được gạch chân bằng `CSS.highlights`, không bọc từ bằng `<span>`, nên DOM của trang giữ nguyên và các framework như React không xung đột với Meng. API này đã được kiểm chứng trong content script (isolated world) trên Chrome 156. Quy tắc `::highlight()` nằm trong `src/content/marks.css`, khai báo ở `content_scripts.css`, để không phải chèn thẻ `<style>` vào trang. Registry `CSS.highlights` dùng chung giữa các world: trang đọc và xoá được highlight của Meng, nhưng việc này chỉ làm mất phần đánh dấu tới lần quét sau.

API này không có sự kiện chuột. `hover.js` nghe `mousemove` có throttle, lấy điểm chữ bằng `caretPositionFromPoint`, rồi xác nhận bằng khung của vùng, vì con trỏ ở lề vẫn trả về chữ gần nhất.

Dịch đoạn không tô cả đoạn. Dấu là gạch chân chấm trên ký tự cuối của đoạn, cũng bằng Highlight API. Cách này tự đi theo chữ khi trang cuộn hoặc đổi bố cục, không cần lớp phủ phải tính lại vị trí.

Popup dịch đoạn và popup hover của dấu đoạn không lặp lại câu gốc. Câu đã nằm ngay trên trang, nên phần đầu popup chỉ đẩy bản dịch xuống. Câu gốc đầy đủ vẫn xem được trong side panel. Tra từ giữ từ ở đầu popup, vì popup hover chung cho nhiều chỗ và từ giúp nhận ra đang xem mục nào.

## Tìm lại vị trí bằng đoạn chữ, không bằng DOM

Vị trí DOM không sống qua reload, và trang có thể đổi cấu trúc. Mỗi bản ghi lưu đoạn chữ cùng 32 ký tự trước và sau (kiểu Web Annotation TextQuoteSelector). Việc tìm lại chạy trên văn bản ghép của trang: nối mọi text node, gộp khoảng trắng, chèn khoảng trắng giữa các khối, nên chữ nằm qua nhiều node vẫn khớp được. Ngữ cảnh phải khớp ít nhất 8 ký tự, nếu không thì coi như chữ không còn trên trang, thay vì neo nhầm vào chỗ khác cùng chữ.

Việc quét chỉ chạy khi URL có bản ghi, rải trong `requestIdleCallback`. Bản ghi cũ không có selector thì tìm câu ngữ cảnh đã lưu.

URL được chuẩn hoá bằng cách bỏ `utm_*` và `#...`, giữ các tham số còn lại. Cái giá là trang dùng hash để định tuyến (`#/route`) bị gộp thành một trang.

## Lấy lại kết quả, không tạo cache riêng

Store `lookups` chính là cache. Từ điển dùng lại theo đúng từ đã tra, nên `banks` tra lần đầu vẫn gọi từ điển dù `bank` đã có. Kết quả Claude chỉ dùng lại khi cùng từ và cùng câu, vì nghĩa phụ thuộc ngữ cảnh. Lần dùng lại vẫn tạo bản ghi mới, trừ khi trùng hoàn toàn với chỗ đã tra: khi đó background gửi lại kết quả cũ, không tạo bản ghi, kèm nút "Tra lại". Chỗ đã tra mà chưa có kết quả Claude (lần trước lỗi hoặc chưa có key) không tính là trùng nếu lúc này gọi được Claude, để lỗi tạm thời không bị giữ lại.

Kiểm tra trùng nằm ở background, không nằm ở content script, vì trên trang bị ignore content script không quét và không có dữ liệu để so.

## Side panel thay chỗ trang lịch sử ở icon extension

Bấm icon extension mở side panel, vì đây là cách duy nhất mở panel khi chưa hover từ nào. Trang lịch sử mở từ link trong panel.

Extension không xin quyền `tabs`, vì quyền này hiện cảnh báo đọc lịch sử duyệt web. Side panel hỏi URL và số liệu từ content script của tab qua `chrome.tabs.sendMessage`. Cái giá là tab không có content script (như `chrome://`) không hiện gì.

Side panel, hover và các trang nhận tin bản ghi đổi qua `chrome.storage.onChanged` (khoá `lookupsRev`), không gửi message tới từng tab. Mọi lần ghi đều đi qua `src/lib/db.js`, nên chỉ cần một chỗ phát tín hiệu.

## Ẩn đánh dấu là ignore list, không phải cờ trên bản ghi

"Ẩn" và "xoá hẳn" là hai việc riêng. Ẩn là thêm trang hoặc hostname vào ignore list trong `chrome.storage.local`, để content script đọc trực tiếp và bỏ qua cả bước quét. Bỏ khỏi danh sách là hiện lại, vì dữ liệu chưa hề đổi.

## Lịch sử gộp và ẩn, không khuyến khích xoá

Store `lookups` cũng là cache kết quả Claude đã trả tiền, và quy tắc là lưu mọi lần tra. Vì vậy cách dọn lịch sử chính là gộp và ẩn, còn xoá hẳn chỉ để dành cho khi thật cần. Trang lịch sử gộp các lần tra theo `historyKey`: từ dùng cùng khoá nhóm với side panel, còn đoạn gộp theo nguyên văn (không phân biệt hoa thường và khoảng trắng). Số lần tra lại là tín hiệu người dùng chưa nhớ từ đó, nên trang có cách sắp "Tra nhiều nhất".

Số lần đó đếm theo câu, không đếm theo bản ghi: tra cùng từ trong cùng câu chỉ tính một lần, và trang lịch sử với side panel chỉ hiện bản đầy đủ nhất (có Claude, rồi có từ điển, rồi bản mới nhất). Lý do nằm ở đường ghi: trùng chỗ đã tra mà có kết quả Claude thì không tạo bản ghi, nên bản ghi trùng câu chỉ sinh ra khi lần trước thiếu kết quả (lỗi, chưa có key, tắt giải nghĩa), khi bấm "Tra lại", hoặc khi cùng câu xuất hiện ở chỗ khác. Các trường hợp đó không cho thấy người dùng quên từ, còn gặp lại từ ở câu khác mà vẫn phải tra thì có. Đây chỉ là cách hiển thị: mọi bản ghi vẫn nằm trong store, vẫn được tìm kiếm, tính token và xuất JSON. Thẻ ghi "tra N lần ở câu này" để biết còn bản ghi khác, và nút Xoá chỉ xoá bản đang hiện, nên bản còn lại sẽ hiện lên. Dịch đoạn và bản ghi không có câu ngữ cảnh không gộp, vì không có gì để đối chiếu.

Ẩn là danh sách khoá `hiddenKeys` trong `chrome.storage.local`, giống ignore list, không phải cờ trên bản ghi. Khoá theo từ nên lần tra sau của từ đã ẩn vẫn nằm trong mục đã ẩn, và không phải sửa từng bản ghi. Cái giá là `hiddenKeys` không nằm trong file xuất JSON. Hiện việc ẩn chỉ áp dụng cho trang lịch sử.

## Nhóm từ theo gốc

Claude trả về dòng `Từ gốc:` và nó được lưu vào bản ghi. Khi chưa có (nguồn từ điển, bản ghi cũ), Meng dùng quy tắc đuôi `-s`, `-ed`, `-ing`. Quy tắc này đơn giản nên có nhóm sai, như `evening` với `even`, hoặc thiếu dạng bất quy tắc như `ran` với `run`. Cụm từ chỉ khớp đúng nguyên cụm.

## Tự bôi hết từ, không tự bôi hết câu

Bôi nhanh thường hụt mép từ, và tra `intern` thay vì `international` cho kết quả sai rồi lưu sai vào lịch sử. Vì vậy khi bấm nút M, mép nằm giữa một từ được mở tới ranh giới từ, và vùng bôi đen trên trang đổi theo để người dùng thấy phần đã tra. Trang cài đặt tắt được việc này.

Việc mở chỉ chạy sau khi bấm M, không chạy ngay lúc bôi đen. Người bôi đen để sao chép hay đánh dấu chỗ đang đọc không bị đổi vùng chọn, và trang dài không phải dựng văn bản ghép cho mỗi lần bôi đen (khoảng 220ms ở trang thử 5,8 triệu ký tự).

Mép đã đúng ranh giới thì giữ nguyên, kể cả ở dấu nối hay dấu nháy: bôi đúng `known` trong `well-known` hay `dog` trong `dog's` là cố ý. Chỉ xét chữ Latin, vì tiếng Trung và tiếng Nhật không có khoảng trắng nên cả cụm sẽ bị coi là một từ.

Không tự mở ra câu hay đoạn. Bôi vài từ thường là muốn tra đúng cụm đó, mở ra sẽ đổi từ tra từ sang dịch đoạn. Câu và đoạn vẫn đi kèm dưới dạng ngữ cảnh, còn muốn dịch cả đoạn thì triple-click.

Việc mở chạy trên văn bản ghép của trang, nên từ tách qua nhiều node như `<b>re</b>silient` vẫn được nhận ra. Văn bản ghép cũng làm dính các node liền nhau như `<a>Home</a><a>About</a>`, nên ở chỗ chuyển node phải đo khoảng cách hai ký tự trên màn hình.

## Lưu mọi lần tra kèm ngữ cảnh

Câu và đoạn gốc chỉ lấy được vào lúc tra, vì trang web có thể đổi hoặc biến mất sau đó. Vì vậy mỗi lần tra đều lưu kèm ngữ cảnh, dù MVP chưa làm game, ôn tập hay phân tích.

Bản ghi còn giữ nguyên văn prompt và số token để debug. Lần tra lỗi ở Claude vẫn được lưu kèm thông báo lỗi, vì đó là lúc cần prompt nhất.

Lịch sử chỉ nằm trên máy, vì MVP không có backend. Người dùng giữ bản sao bằng cách xuất JSON.

## Không dùng key hay token của sản phẩm khác

Mã của một extension là công khai với bất kỳ ai cài nó, nên key hay token nằm trong đó vẫn là của người khác. Dùng lại chúng là dùng trái phép tài khoản của người khác, nên Meng không chép bất kỳ key hay token nào từ sản phẩm khác.

## Hiện nút M trong ô nhập liệu

Ô nguồn của Google Translate là `textarea`, nên bỏ qua mọi ô nhập khiến người dùng không tra được ở chỗ cần tra nhất. Meng hiện nút M trong mọi ô nhập, kể cả ô soạn email hay bình luận, vì nút chỉ hiện khi bôi đen bằng chuột và không gửi gì đi cho tới khi bấm. Ô mật khẩu vẫn bị bỏ qua.

`getSelection()` không cho Range trong `input` và `textarea`, nên hai loại này lấy vùng chọn từ `value` và không có selector. Bản ghi vẫn được lưu, nhưng không gạch chân được vì chữ không nằm trong DOM.
