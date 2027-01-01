# brand-offer-harness

Harness research brand và offer từ affiliate link cho coupon-aggregator. Spec: "Spec triển khai harness research brand và offer" (claude.ai).

## Trạng thái

- **C0 (đang làm):** `config/enums.json` lấy từ repo coupon-aggregator; `eval/gold/` có 30 file đáp án nháp, offer chưa được Long duyệt.
- **C1 (xong khung):** Zod schema (`src/schema.ts`), 12 bảng Drizzle (`src/db/schema.ts`, migration trong `drizzle/`), loader `harness.yaml` kiểm bằng Zod, `net/http.ts` với giới hạn tốc độ theo domain, cookie jar riêng, kiểm từng bước redirect, chặn domain theo dõi affiliate, tham số affiliate và IP nội bộ. Gateway gọi model trong `src/llm/gateway.ts`.
- **C2 (code bước 1–5):** `resolve-link.ts` (không mở link affiliate), `probe.ts` (nền tảng, tiền tệ gốc tách khỏi tiền tệ hiển thị theo IP), `decide.ts` (market, brand_type), `brand-info.ts` (tên, logo đạt yêu cầu importer), `collect-pages.ts`. Chạy thử: `pnpm harness brand <link>`, `pnpm harness probe-fixtures`.
- **C3 (code xong, chưa chạy với model thật):** gateway gọi model qua API tương thích OpenAI, prompt trong `prompts/`, trích offer có kiểm quote và code nằm nguyên văn trên trang, about theo luật SEO (viết lại một lần rồi vào review), categories chỉ nhận tên trong nhóm của brand_type. Chạy thử: `pnpm harness research <link>` với biến LLM_* trong `.env`.
- **C4 (code xong, chưa chạy thật):** `run-brand.ts` nối C2, C3 với khử trùng, bảng điểm, title theo template và chọn offer (ngưỡng 0.6, tối đa 8 offer, 5 code). `export/csv.ts` ghi 18 cột theo importer, logo và about chỉ ở dòng đầu; target_url chỉ điền khi có tham số theo dõi lấy từ affiliate link (ví dụ `sca_ref`, `ref`, khi link nằm trên domain của brand) và trang không phải trang chủ, dòng code để trống target_url; cột thứ 19 `Verified` là `Y` khi code qua thử giỏ hoặc deal thấy trên chính site brand (importer bỏ qua cột này); `validate-offer.ts` kiểm từng dòng; `review.md` liệt kê brand cần duyệt. Chạy: `pnpm harness run gold` hoặc `pnpm harness run links.txt`, kết quả ở `eval/runs/<thời điểm>/`, hoặc `$HARNESS_OUT_DIR/runs/<thời điểm>/` khi có biến này (trên VPS là `/app/out/runs`, nằm trên volume nên deploy lại không mất). Mỗi brand xong được ghi ngay vào `results.partial.jsonl` trong thư mục lô; lô bị dừng giữa chừng thì chạy lại `pnpm harness run links.txt --resume <thư mục lô>` (bỏ qua brand đã xong), hoặc `pnpm harness export <thư mục lô>` để có ngay offers.csv, review.md, results.json của các brand đã xong.
- **Lưu và chạy lại:** có `DATABASE_URL` thì lần chạy ghi runs, brands, pages, candidates, offers, offer_scores, llm_calls vào Postgres (`src/db/store.ts`). Trang không đổi sha256 thì dùng lại ứng viên lần trước, không gọi model. Brand đã có thì giữ about và categories cũ. Code Long nhập vào bảng `exclusive_codes` (sửa được trong NocoDB) luôn được thêm với điểm 1. Offer loại other được model viết title, title có code thì bị bỏ.
- **C5 (code xong, chưa chạy thật, đang tắt trong `harness.yaml`):** `verify/shopify.ts` và `verify/woocommerce.ts` thử giỏ bằng HTTP: một giỏ cho cả brand, đặt quốc gia theo market, kiểm tiền tệ, đo giảm giá có sẵn, gỡ code giữa các lần, luôn xóa giỏ, gặp 403, 429 hay trang chặn bot thì dừng. Magento, BigCommerce, site khác và lỗi kỹ thuật đi `verify/browser.ts` qua interface `BrowserDriver` (`src/browser/`), engine playwright hoặc remote_cdp. Driver từ chối ô email, địa chỉ, điện thoại, thẻ, mật khẩu, nút thanh toán và trang checkout; gặp CAPTCHA hay trang chặn bot thì dừng. Code trình duyệt không thử được ghi vào `browser_jobs` cho agent trên máy Long.
- **C6 (code xong, chưa chạy thật):** chỉ chạy khi brand chưa đủ min_offers offer từ site brand và code của Long. `net/search.ts` gọi Brave (mặc định) hoặc Serper theo SEARCH_PROVIDER, bỏ link affiliate và coupon site đang tắt. `pipeline/hints/` tìm trang brand trên Tenereteam, HotDeals bằng `site:`, theo robots.txt và min_interval_s, chỉ lấy code đã hiện trong HTML, báo lỗi khi giao diện lạ. `topup-agent.ts` là agent có tool web_search, read_page, report_offer, giới hạn lượt tìm và số bước; chế độ long_prompt dùng `prompts/topup-long.md`. `recheck.ts` tải lại trang nguồn, bỏ offer có quote không nằm nguyên văn trên trang hoặc gần chữ hết hạn. Offer từ C6 ghi hint_only, chỉ được đăng khi thử giỏ áp được. Parser đang thử trên HTML tự viết (`test/fixtures/hints/`), cần trang thật lưu từ máy Long.
- **C7 (code xong):** trọng số bảng điểm nằm trong `scoring` của `harness.yaml`; đổi ngưỡng hay trọng số không cần sửa code, và mỗi lần đổi được ghi vào `threshold_history` ở lần chạy sau. Bảng `offers` giữ một dòng cho mỗi offer qua các lần chạy, kèm `needs_review`, `review_reasons` (hint_only, cart_failed, unverifiable, title_by_model) và `decision`. Long đặt `decision` = approve hoặc reject trong NocoDB (view `v_review_offers`), có thể sửa giá trị trước khi approve: approve được đăng với giá trị Long sửa, reject bị giữ lại tới khi trang nguồn đổi. Brand có `needs_review` với market_unknown, brand_type_unknown, few_offers; Long sửa rồi đặt `reviewed` = true thì lần sau giữ giá trị đó. `offer_scores` ghi điểm và thành phần mỗi lần chạy; `offer_outcomes` ghi kết quả từ thử giỏ lại, quyết định của Long và offer biến mất khỏi nguồn. `pnpm harness report thresholds` ghi báo cáo theo khoảng điểm 0.05 vào `eval/reports/` (view `v_offer_outcomes_scored` cho NocoDB), chỉ đề xuất đổi ngưỡng khi đủ 200 kết quả và 4 tuần.
- **C8 (code xong, chưa chạy trên Dokploy):** hàng `brand` của BullMQ, mỗi job một link, concurrency 4, 2 lần thử lại với backoff 5 phút. Một khóa Redis theo domain chặn một brand chạy ở hai job cùng lúc; job của worker bị tắt giữa chừng được đưa lại hàng đợi. Số brand thử giỏ cùng lúc giới hạn bằng `queue.verify_concurrency`, trong cùng worker (không tách hàng verify riêng). API Hono: `POST /jobs`, `GET /runs/:id`, `GET /runs/:id/files`, `GET /due`, đều cần `Authorization: Bearer API_TOKEN`. Bảng `brand_inputs` cho Long thêm link mới trong NocoDB; `GET /due` trả brand mới bật và brand cũ hơn `recheck_days`. Chạy: `pnpm harness api`, `pnpm harness worker`. `Dockerfile` và `docker-compose.yml` cho Dokploy, workflow mẫu `n8n/harness-daily.json` (chưa import thử vào n8n).
- **Lần chạy thật đầu (26/12/2026, máy Long):** 30 brand, 71 offer, 12 brand đủ 3 offer; 18 brand lỗi about vì endpoint không ép schema, đã sửa: khi `LLM_STRUCTURED_OUTPUTS` không bật, gateway đưa JSON Schema vào prompt, tự đọc JSON và gọi lại một lần khi sai. `pnpm harness eval eval/runs/<thời điểm>` so kết quả với đáp án nháp và ghi `eval.md`.
- **C9 (code xong):** mỗi lần chạy ghi thêm `report.md` và `report.json`: brand xong và lỗi, offer trung bình, % brand đủ 3 offer, % code đã thử giỏ, chi phí, lỗi theo bước. `pnpm harness eval <thư mục run>` chấm với đáp án nháp. `pnpm harness compare-models` chạy bộ 30 brand cho từng model trong `config/models.compare.json` (file chỉ ghi tên biến môi trường, không ghi key) rồi ghi bảng so sánh.
- **C11 (code xong, chưa nối thử từ Claude Code hay Hermes):** `pnpm harness mcp --stdio` cho Claude Code trên máy, hoặc `pnpm harness mcp` (HTTP ở cổng MCP_PORT, đường dẫn /mcp, cần `Authorization: Bearer MCP_TOKEN`) cho Hermes trên Dokploy. Tool: research_brand, run_batch, get_run, get_brand, list_review, export, verify_offers (kiểm danh sách offer có sẵn, tối đa 200 offer mỗi lần, chạy nền), get_verify (kết quả từng offer) và get_run_file (nội dung offers.csv, results.json, review.md, report.md, report.json của một run, tối đa 3 MB, cho script gọi MCP trực tiếp thay vì tải qua API). cleanup_temp xóa file tạm (thư mục Chromium/Playwright còn sót, results.partial.jsonl của lô đã xong, log khi chọn), có dry_run và ngưỡng tuổi, không bao giờ xóa kết quả; cùng chức năng với `pnpm harness cleanup` trong terminal worker. Cho agent phân tích: analytics (báo cáo cố định qua nhiều lần chạy: sources, runs, llm_cost, short_brands, review_reasons, outcomes, thresholds), describe_tables, và sql_query (một câu SELECT, tối đa 200 dòng, 15 giây) khi có DATABASE_URL_RO của user chỉ đọc tạo bằng `docs/readonly-user.sql`. Các báo cáo chỉ có dữ liệu của lần chạy có ghi Postgres, không phải lần chạy với HARNESS_NO_DB=1. Tối đa 50 link mỗi lần gọi và 200 link mỗi ngày qua MCP (`mcp` trong harness.yaml; trên VPS harness.vps.yaml nâng lên 2000 link mỗi ngày). Ngoài cleanup_temp, không có tool nào xóa file; không có tool nào đổi cấu hình, sửa exclusive_codes, duyệt offer hay import. Log ghi ra stderr và che các trường key, token, authorization.
- **Hermes:** `hermes/affiliate_pipeline.py` chạy theo lô các brand approved trong sheet Đăng Ký Dự Án qua MCP của harness, gửi offer sang bulk-import của coupon-aggregator để duyệt, và ghi trạng thái về sheet. Cách cài ở `hermes/README.md`.
- **Chưa làm:** C10 (chạy thử 50 brand thật qua n8n); SEARCH_PROVIDER=mcp (eval, chạy thử 50 brand, MCP server); C2 chưa render trang JS qua trình duyệt; Crawl4AI Cloud; tự thử xóa lại giỏ sau 10 phút.

## Chạy

```bash
pnpm install
pnpm test          # 204 test (test hàng đợi cần redis-server hoặc TEST_REDIS_URL), gồm migration chạy trên PGlite
pnpm typecheck
pnpm harness check-config
docker compose -f docker-compose.dev.yml up -d && pnpm db:migrate
```

Phần trình duyệt cần Playwright, chưa nằm trong package.json để máy không có Chromium vẫn chạy được phần HTTP:

```bash
pnpm add playwright && pnpm exec playwright install chromium
```

- **Deal từ giá Shopify (27/12/2026):** `pipeline/price-deals.ts` đọc `collections.json` và `products.json` của store (chỉ GET JSON công khai, không thêm giỏ), so giá gốc với giá bán để ra deal "Up to X% Off <collection>" và "X% Off <sản phẩm>". Collection có link trên menu store được đọc trước. Sản phẩm giảm từ min_amount trở lên ra deal "$X Off" khi tiền của store trùng tiền của market, còn lại dùng phần trăm. WooCommerce dùng Store API công khai (`/wp-json/wc/store/v1/products`), có sẵn mã tiền tệ nên deal số tiền chỉ ra khi tiền trùng market. Bật tắt và giới hạn ở `price_deals` trong harness.yaml. Market của store không có tiền tệ hay đuôi domain quốc gia được đoán từ địa chỉ JSON-LD, lang, câu shipping và số điện thoại (`guessMarket`), ghi `market_guessed` vào review.

Đổi config trên một máy: tạo `config/harness.local.yaml` (đã nằm trong .gitignore) chỉ với các giá trị muốn đổi, rồi đặt `HARNESS_CONFIG=config/harness.local.yaml`. Phần còn lại lấy từ `config/harness.yaml`, nên khi repo thêm mục config mới thì file local không cần sửa.

```yaml
verify:
  enabled: true
  playwright_fallback: false
```

Biến môi trường xem `.env.example`. Key chỉ để trong `.env` trên máy, không commit.

## File mẫu

Xem `examples/README.md`: file mẫu cho `run` và `verify`, cách điền từng cột.

## Kiểm danh sách offer có sẵn

```
pnpm harness verify offers.csv
```

Nhận CSV 18 cột của importer coupon-aggregator hoặc file xuất từ NocoDB, Google Sheet (dấu phẩy, chấm phẩy hoặc tab). Cột được nhận theo tên: domain (hoặc store, website), code (coupon, promo code), kind (type), target_url (link, url), value (discount), title, ends (expiry, dd/mm/yyyy được), market. Thiếu cột domain thì lấy từ target_url hoặc affiliate_link.

- Code: thử trong giỏ Shopify và WooCommerce như khi research; Magento, BigCommerce ghi `untested`.
- Deal: tải lại target_url, tìm mức giảm trên trang; collection Shopify thì so với compare_at_price trong products.json. Cách nhau 4 giây mỗi trang của cùng store; store trả 403, 429 hay trang kiểm tra bot thì dừng store đó.
- Kết quả: `eval/verify/<thời điểm>/verified.csv` giữ nguyên các cột gốc và thêm `verify_status` (valid, invalid, expired, not_found, not_on_page, untested, blocked, error), `verify_detail`, `verified_at`; kèm `summary.md`.

## Bài thử chặn trên VPS (chặng 2)

Chạy trên máy định dùng thật (VPS) để xem store và trang coupon có chặn IP đó không. Chỉ đọc: trang chủ,
`/products.json?limit=1` và `GET /cart.js` của 30 brand mẫu, cùng robots.txt và trang chủ của 5 trang coupon.
Không gọi model, không thêm hàng vào giỏ, không cần file `.env`.

```
git clone https://github.com/minhlong49th/brand-offer-harness && cd brand-offer-harness
corepack enable && pnpm install --frozen-lockfile
pnpm harness probe-blocks
```

Kết quả ở `eval/blocks/<thời điểm>/blocks.md`. Mất khoảng 6 phút.
