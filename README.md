# YouTube Karaoke Sub (VI)

Extension Chrome: mở video YouTube → tự lấy phụ đề → nếu chưa có tiếng Việt thì lấy bản dịch tự động của YouTube (`tlang=vi`) → hiển thị kiểu karaoke (tô màu từng chữ) trên player.

## Cài đặt
1. Giải nén thư mục `yt-karaoke-sub`.
2. Mở `chrome://extensions`, bật **Developer mode**.
3. Bấm **Load unpacked**, chọn thư mục vừa giải nén.
4. Mở (hoặc F5) một video YouTube.

## Cấu trúc
| File | Vai trò |
|---|---|
| `inject.js` | Chạy trong MAIN world: đọc `captionTracks`, chọn track, bắt URL `timedtext` (có token `pot`) mà player tự gọi, tải `json3`, tính thời gian từng chữ |
| `content.js` | Chạy trong isolated world: vẽ lớp phụ đề, đồng bộ với `video.currentTime`, nhận lệnh từ popup |
| `background.js` | Tự dịch phụ đề (Google / Microsoft Translator) khi YouTube chặn bản dịch |
| `styles.css` | Giao diện phụ đề và hiệu ứng tô chữ |
| `popup.*` | Cài đặt: ngôn ngữ đích, cỡ chữ, vị trí, màu, lệch thời gian… |

## Thứ tự chọn phụ đề
1. Phụ đề tiếng Việt do người đăng tải lên
2. Phụ đề tiếng Việt tự động
3. Dịch từ phụ đề thủ công (ưu tiên tiếng Anh)
4. Dịch từ phụ đề tự động

Nếu YouTube từ chối bản dịch (thường là lỗi 429, kể cả trong player gốc), extension hiện phụ đề gốc ngay rồi tự dịch qua `background.js`: dùng Microsoft Translator nếu có key trong popup, nếu không thì dùng Google Translate. Nếu cả hai đều lỗi thì giữ nguyên phụ đề gốc.

## Thời gian từng chữ
- Phụ đề tự động **chưa dịch** có sẵn thời điểm của từng chữ, nên karaoke chạy khớp với giọng nói.
- Phụ đề thủ công hoặc bản dịch chỉ có thời gian của cả dòng, nên thời gian được chia theo độ dài từng chữ.

## Debug
Mở DevTools Console trên trang YouTube và gõ `__vksDebug.capturedUrls` để xem các URL phụ đề đã bắt được.

## Đọc phụ đề (TTS)
Trong popup: bật **Đọc phụ đề**, nhập API key của `tts.hichinese.net`, chọn giọng (danh sách lấy từ `/voices`), chỉnh âm lượng đọc, tốc độ đọc (0.5x–2x) và âm lượng video gốc khi đang đọc.

- Key được lưu trong `chrome.storage.local` và chỉ `background.js` gửi đi, qua header `Authorization: Bearer`.
- Video chạy tới dòng nào thì đọc dòng đó; 3 dòng kế tiếp được tải trước. Câu trước chưa đọc xong thì câu mới phải chờ; câu trễ quá 1.5s sau khi dòng kết thúc thì bị bỏ.
- Chỉ đọc khi ngôn ngữ đích là tiếng Việt. Đang tự dịch thì chỉ đọc những dòng đã dịch xong.
- **Lọc giọng nói gốc khi đọc**: trong lúc TTS đọc, tiếng video được thay bằng bản đã lọc giọng thoại. Bản này lấy hiệu hai kênh (L−R) cộng phần bass, nên giọng nằm giữa hai kênh gần như mất, còn nhạc nền và hiệu ứng vẫn giữ. Mức âm lượng của bản lọc theo thanh "Tiếng video khi đọc". Hết câu thì chuyển dần về tiếng gốc. Phần này dùng Web Audio, nên thanh âm lượng YouTube vẫn hoạt động bình thường. Với video mono, giọng không tách được: lúc đọc chỉ còn bass.
- **Tắt tiếng YouTube**: khi bật, video bị tắt tiếng để chỉ nghe giọng đọc. Tới dòng phụ đề không có lời (chỉ gồm thẻ như `[Nhạc]`, `[Music]`, `[Vỗ tay]`, hoặc có ký hiệu ♪) thì mở tiếng lại, hết dòng thì tắt tiếng tiếp. Những dòng này cũng không được đọc. Khi tắt chế độ, rời trang video hoặc đang có quảng cáo thì trả lại tiếng.

## Chặn quảng cáo
Bật **Chặn quảng cáo YouTube** trong popup.
- Quảng cáo video: tự bấm "Bỏ qua" nếu có nút; nếu chưa có thì tắt tiếng, cho chạy 16x và tua tới cuối quảng cáo. Hết quảng cáo thì trả lại tiếng và tốc độ cũ.
- Quảng cáo hiển thị (banner đầu trang, quảng cáo trong danh sách, cạnh video, lớp phủ trên player) được ẩn bằng CSS (`html.vks-noads` trong `styles.css`).
- Extension không chặn request mạng. YouTube vẫn có thể hiện thông báo về trình chặn quảng cáo.

## Livestream
Phụ đề của livestream đi kèm luồng video, không có file `timedtext` để tải, và YouTube không cho dịch phụ đề này. Vì vậy extension làm như sau:
1. `inject.js` thấy `videoDetails.isLive` thì bật CC trên player và gửi `live` sang `content.js`.
2. `content.js` cứ 250ms đọc chữ YouTube đang hiện trong `.ytp-caption-window-container`. Dòng đã bị đẩy lên trên là dòng đã chốt. Dòng cuối còn đang mọc thêm chữ, chỉ chốt khi đứng yên 1.2s. Hai lần chốt được so theo từng từ để không bị trùng.
3. Các mảnh đã chốt được gom thành cụm. Cụm được gửi đi khi đủ 10 từ, gặp dấu kết câu, hoặc đã chờ 2.5s. Mỗi cụm được tự dịch rồi thêm vào `lines` với thời điểm hiện tại của video. Nhờ vậy lớp phụ đề, TTS và chế độ tắt tiếng dùng lại được y nguyên.

Bản dịch chậm hơn hình vài giây. Phụ đề trực tiếp gần như không có dấu câu, nên cụm bị cắt theo độ dài.

## Nút "VI" trên player
Thanh điều khiển của player có thêm nút **VI**, nằm trước nút CC. Trên Shorts, nút này nổi ở góc trên bên trái. Bấm vào nút để mở menu bật/tắt nhanh các mục sau:
- Phụ đề dịch
- Đọc TTS
- Lọc giọng gốc
- Tắt tiếng YouTube
- Chặn quảng cáo

Trạng thái được lưu trong `chrome.storage.local`, cùng chỗ với popup, nên giữ nguyên sau khi tải lại trang hoặc tắt trình duyệt và luôn khớp với popup. Khi phụ đề dịch đang bật, nút có màu vàng; khi tắt, nút mờ đi. Phím tắt Alt+V vẫn dùng được.

## Công tắc tổng
- Popup có công tắc ở góc trên bên phải. Menu của nút **VI** có mục **Bật extension** ở đầu.
- Tắt công tắc tổng thì extension ngừng toàn bộ: không hiện phụ đề, không đọc, trả lại tiếng video, không chặn quảng cáo, không đọc phụ đề livestream. Biểu tượng extension hiện chữ **OFF**. Nút **VI** vẫn còn trên player để bật lại.
- Các lựa chọn riêng vẫn giữ nguyên: `content.js` lưu bản gốc trong `R`, còn `S` là cài đặt đang có hiệu lực. Bật lại công tắc tổng là mọi thứ trở về như trước.
- Alt+V: nếu công tắc tổng đang tắt thì bật lại; nếu đang bật thì bật/tắt phụ đề dịch.

## Mặc định khi mới cài
- **Chặn quảng cáo** và **Đọc phụ đề (TTS)** được bật sẵn. TTS chỉ bắt đầu đọc khi đã nhập API key trong popup.
- Các mục khác mặc định tắt: Tắt tiếng YouTube, Lọc giọng gốc.
- Mặc định chỉ áp dụng cho mục người dùng chưa từng đổi. Mục đã đổi trong popup hoặc menu **VI** thì giữ giá trị đã lưu.

## Dịch từ khoá tìm kiếm (`search.js`)
- Gõ vào ô tìm kiếm YouTube, ví dụ "cách nấu phở bò". Sau khoảng 0.5s, dải **Tìm bằng:** hiện ở đầu khung gợi ý, gồm các bản dịch: 🇬🇧 How to cook beef pho · 🇯🇵 牛肉のフォーの作り方 · 🇨🇳 如何煮牛肉河粉 · 🇰🇷 쇠고기 포 요리하는 법.
- Bấm một bản dịch là tìm ngay bằng bản dịch đó. Trang không tải lại, vì extension đặt từ khoá rồi bấm nút tìm của YouTube.
- Popup → **Tìm kiếm**: bật/tắt chức năng này và chọn ngôn ngữ (mã cách nhau dấu phẩy, mặc định `en,ja,zh-CN,ko`, tối đa 8).
- Bản dịch trùng với từ khoá (đã cùng ngôn ngữ) thì không hiện. Dịch qua `background.js`: dùng Microsoft nếu có key, nếu không thì Google. Kết quả được nhớ tạm để gõ lại không phải dịch lại.
