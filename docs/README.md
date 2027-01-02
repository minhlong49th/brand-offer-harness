# Tài liệu

- [giai-phap-research-brand-offer.md](giai-phap-research-brand-offer.md): nghiên cứu ban đầu (19/12/2026), các hướng đã cân nhắc, rủi ro pháp lý và kỹ thuật.
- [spec-harness.md](spec-harness.md): spec triển khai C0 đến C11 (26/12/2026), thiết kế mà code đang theo.
- [readonly-user.sql](readonly-user.sql): tạo user Postgres chỉ đọc cho agent (MCP tool `sql_query`).
- [moi-truong-dev-prod.md](moi-truong-dev-prod.md): tách dev và production (01/01/2027), các bước chuyển, lệnh `seed-prod`, `reuse` và cách dùng lại tự động trong worker (`dev-reuse`).

Hai tài liệu đầu là bản chép từ claude.ai ngày 30/12/2026. Phần dưới ghi những chỗ code đã khác spec, hoặc thêm sau ngày 26/12. Trạng thái từng cụm việc nằm ở [README.md](../README.md) của repo.

## Khác với spec, hoặc thêm sau ngày 26/12

### Nguồn deal và code

- **Site brand** vẫn là nguồn chính. Thêm deal tính từ giá gốc và giá bán trong `products.json` của Shopify, đọc cả collection trên menu, và deal số tiền ("$X Off") chỉ khi tiền store đang hiển thị trùng tiền của market.
- **Tenereteam và HotDeals** tắt trên VPS (`config/harness.vps.yaml`), vì cả VPS lẫn máy Long đều bị chặn ngay ở robots.txt.
- **Goodshop** (thêm 27/12): chỉ đọc mã trong dữ liệu có cấu trúc của trang `/coupons/<domain>`, lọc mã của store khác.
- **SimplyCodes API** (thêm 29/12): Long cho biết đã được admin SimplyCodes cho phép dùng như đối tác. Header `X-Source` lấy từ `SIMPLYCODES_X_SOURCE`, `SIMPLYCODES_API_KEY` tùy chọn. Bỏ mã health đỏ, mã không chạy quá 90 ngày, mã dùng một lần. Trang web simplycodes.com vẫn bị chặn, chỉ host API được phép.
- **Slickdeals RSS** (thêm 29/12): tìm theo tên brand, giữ bài 30 ngày gần nhất. Từ VPS bị 403 ở mọi lần gọi; Long giữ bật.
- Mã từ mọi nguồn ngoài site brand chỉ được đăng khi áp được trong giỏ thử. Hai nguồn mới chỉ chạy cho brand mà site brand chưa cho đủ 3 offer.

### Tìm kiếm và model

- Tìm kiếm dùng nhiều dịch vụ theo thứ tự `SEARCH_PROVIDER` (đang là serper, searchapi, brave). 401, 402, 403 bỏ dịch vụ đó cho cả lần chạy; 429, 5xx, lỗi mạng chuyển sang dịch vụ kế cho lần gọi đó.
- Crawl4AI chưa nối vào code.
- Model gọi với nhiệt độ 0 và seed cố định. Bước trích offer đọc trang một lượt (`llm.extract_passes: 1`; thử hai lượt ngày 27/12 không tăng kết quả trung bình).
- Khi dịch vụ model trả 429, mỗi lần gọi chờ 15, 45 rồi 90 giây và thử lại (`llm.rate_limit_waits_s`).

### Thử giỏ

- Shopify và WooCommerce thử qua HTTP. Mỗi brand thử tối đa 5 mã, nguồn mạnh trước. Từ 30/12, khi ít nhất nửa số mã đến từ SimplyCodes thì thử tới 10 mã (`verify.max_codes_per_brand_simplycodes`), và mã SimplyCodes được xếp theo health, tỷ lệ thành công, lần cuối còn chạy và số lần test trước khi chọn.
- `BrowserDriver` và bản Playwright đã viết, nhưng tắt trên VPS vì image chưa cài Playwright. Magento và BigCommerce vì vậy chưa thử giỏ được.
- Đoán market cho domain `.com` không phải Shopify từ ngôn ngữ, địa chỉ, số điện thoại và trang shipping.

### Trang chủ bị chặn

- Từ 31/12, trang chủ trả 400 trở lên (403 chặn bot, 429, 5xx) thì harness không dùng chữ, tên, logo hay link trên trang đó, và không lưu hash của nó. Tên, about, market và brand_type lấy từ kết quả tìm kiếm (`site:domain`, thêm `"domain"` khi ít hơn 3 kết quả), giá trị đoán ghi `market_guessed` hoặc `brand_type_guessed` và brand vào hàng duyệt với lý do `home_blocked`. Mã của Long, site gợi ý, agent tìm thêm và deal giá Shopify (khi `meta.json` vẫn đọc được) vẫn chạy như brand khác. Offer cũ của brand không bị tắt ở lần chạy đó. Không đổi IP, trình duyệt hay cách gọi để vượt chặn. Long (31/12): mục tiêu là lấy nhiều thông tin brand nhất có thể.

- Cũng từ 31/12, brand đã có trong DB mà about hoặc category còn trống được viết about và chọn category ở lần chạy sau (trừ brand Long đã duyệt). About hoặc logo mới có như vậy vẫn được xuất ra CSV dù brand không mới.

- 01/01/2027: CSV luôn có logo ở dòng đầu mỗi brand và about ở dòng đầu mỗi brand + market, kể cả brand harness đã chạy trước đó. Trước đây "brand đã có trong DB của harness" làm trống cả hai, nên lô Hermes 50 brand chỉ còn 1 logo và 2 about dù results.json có đủ. Importer của coupon-aggregator chỉ điền logo khi brand chưa có logo và about khi store chưa có about, nên không ghi đè giá trị đã sửa.

- 31/12 (Long chọn): tên, brand_type và market của brand bị chặn do model đọc kết quả tìm kiếm (1 lượt gọi, prompts/blocked-brand.md). Tên phải khớp domain, không thì bỏ (lô 7 lấy nhầm tiêu đề trang chủ getillustrations.com). SaaS có kết quả tiếng Anh mà không rõ market thì đoán US. Model lỗi thì quay về luật cũ, ghi `blocked_guess_failed`. Mọi giá trị đoán vào hàng duyệt.

### Nhận diện market và brand_type (31/12, sau lô 7 và 8, Long chọn "Sửa cả 5")

- A. Link trỏ tới subdomain (store.feiyu-tech.com, intl.nubia.com, try.virtualemdr.com) thì đọc subdomain đó trước, ghi `host_subdomain`. Deal giá và giỏ thử chạy trên host đó; brand vẫn theo domain gốc. Subdomain lỗi hoặc chỉ là khung JS thì quay về domain gốc.
- B. brand_type: JSON-LD SoftwareApplication là saas; site WordPress không có WooCommerce không còn bị gọi là woocommerce; WooCommerce không có sản phẩm mà có trang pricing là saas; link pricing tìm cả `#pricing`; site đầy giá mà không có trang pricing là dtc.
- C. market: `.eu` và đuôi nước dùng euro là EU khi không đọc được tiền tệ; giá € trên site không phải tiếng Anh là EU (DE nếu tiếng Đức); giá ghi US$ là US; số +1 không còn làm mất luật "giá $ thì US"; luật $ áp cả .io, .app, .ai, .school...; SaaS tiếng Anh không rõ nước thì đoán US; tiền tệ đọc thêm từ `og:price:currency`.
- D. Luật vẫn không ra market hoặc brand_type thì một lượt model đọc chữ trang chủ (prompts/home-brand.md, bước `home_brand`). Domain đuôi nước ngoài market (.se, .pk...) không nhận market model đoán.
- E. Trang chủ 3xx không có trang đích, hoặc khung JS gần như không có chữ, đi đường của trang bị chặn (kết quả tìm kiếm), ghi `home_blocked: ... page has no readable text`.
- Mọi giá trị đoán ghi `market_guessed` hoặc `brand_type_guessed` và brand vào hàng duyệt.
- Sau lần chạy lại 22 brand (31/12): subdomain chỉ được dùng khi là cửa hàng hoặc có từ 500 ký tự chữ (app.mobilemonkey.com quay về domain gốc); category cũ không thuộc nhóm brand_type mới thì chọn lại (`categories_reset`); prompt model coi du lịch, vé, game, giải trí là dtc theo nhóm category của coupon-aggregator; báo cáo không còn đếm dòng `host_subdomain` là lỗi domain.

### File xuất

- `offers.csv` có 19 cột: 18 cột importer cộng `Verified`. `Verified = Y` khi mã áp được trong giỏ thử, hoặc deal thấy trên chính site brand. Importer bỏ qua cột lạ.
- `target_url` để trống khi chỉ là trang chủ brand, hoặc khi affiliate link không có mã theo dõi gắn được (link không nằm trên domain brand, như Impact hay Social Snowball). Dòng code để trống `target_url`. Lưu ý: importer có thể từ chối dòng deal không có `target_url`.
- Từ 31/12, mỗi brand chỉ có 1 category (cái phù hợp nhất), và `product` tối đa 60 ký tự (cắt ở ranh giới từ).
- Tên brand được làm sạch (ký tự HTML, ®, Inc, LLC...). Thêm ứng viên logo từ header.
- `review.md` mở đầu bằng bảng site lỗi và site không có offer (site, URL, affiliate link, lỗi).

### Lệnh và MCP

- `pnpm harness verify <offers.csv>` (28/12) kiểm danh sách offer có sẵn: thử mã trong giỏ, mở lại trang của deal. MCP có `verify_offers` và `get_verify`.
- `pnpm -s harness analytics <sources|runs|llm_cost|short_brands|review_reasons|outcomes|thresholds> [days]` in cùng báo cáo đó trong terminal worker.
- MCP thêm (30/12) `analytics` (báo cáo cố định qua nhiều lần chạy), `describe_tables`, và `sql_query` khi có `DATABASE_URL_RO`.
- MCP thêm (01/01/2027) `cleanup_temp`, và lệnh `pnpm -s harness cleanup [--dry-run] [--hours 24] [--include tmp,partials,logs]` cho terminal worker: xóa thư mục tạm Chromium/Playwright còn sót trong thư mục tạm của container, `results.partial.jsonl` của lô đã xong (results.json có đủ dữ liệu), và log `*.log` trong `/app/out/logs` khi chọn `logs`. Chỉ xóa thứ không đổi trong `older_than_hours` giờ (mặc định 24, tối thiểu 1). Không nhận đường dẫn, không xóa kết quả run, verify, file link, config, .env hay Postgres; dung lượng các thư mục kết quả chỉ được báo trong `not_touched`. Mỗi container có thư mục tạm riêng, nên tool MCP chỉ dọn container mcp.

### Chạy trên VPS

- Chạy trên Dokploy (Contabo), compose `docker-compose.yml`, cấu hình `config/harness.vps.yaml`.
- Kết quả ghi vào volume `out` (`HARNESS_OUT_DIR=/app/out`): lần chạy ở `/app/out/runs`, verify ở `/app/out/verify`. Dokploy tự deploy khi có commit trên main, nên **không đẩy lên main khi đang có lô chạy** hoặc trước khi chép kết quả về.
- Dokploy MCP chỉ trả file dạng base64; chép kết quả về máy bằng `docker cp` rồi `scp` qua SSH.
- Lô 1 đến 3 (28 và 29/12) chạy với `HARNESS_NO_DB=1`, chỉ có file. Từ lô 4 (30/12) mỗi lần chạy ghi vào Postgres, để theo dõi lâu dài và chỉnh ngưỡng điểm.

### Kết quả thật đến 29/12

| Lô | Brand | Đủ 3 offer | Ghi chú |
| --- | --- | --- | --- |
| 2 (bản 29/12) | 48/50 | | 168 offer |
| 3 | 49/50 | 68% | 3,88 offer mỗi brand, 192 dòng Verified, 18 mã áp được trên 38 mã thử, khoảng 0,0012 USD mỗi brand |
