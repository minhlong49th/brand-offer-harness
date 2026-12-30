# Giải pháp research brand và offer từ affiliate link

19 thg 12, 2026 · @Long
> **Bản chép ngày 30/12/2026 từ tài liệu trên claude.ai, viết ngày 19/12/2026.** Đây là bản nghiên cứu ban đầu. Nhiều phần đã đổi khi xây harness (chạy riêng thay vì job trong coupon-aggregator, không gọi API network, chi phí thực tế khoảng 0,001 USD mỗi brand). Thiết kế đang dùng nằm ở [spec-harness.md](spec-harness.md), còn các thay đổi sau đó ở [README.md](README.md) trong thư mục này.


## Tóm tắt và khuyến nghị

Tài liệu chia làm hai phần. Phần 1 là bản cơ bản: công cụ tự gom thông tin brand và các offer ứng viên, còn Long duyệt và thử code trước khi import. Phần 2 gồm các chức năng thay dần từng bước thủ công đó để chạy tự động 99–100%. Phần 2 xây trên phần 1, nên phần 1 là thứ nên làm trước.

- **Phần 1, có người duyệt:** resolve affiliate link ra domain brand, lấy brand info (`/meta.json` với Shopify, chuỗi dự phòng với site khác), tính market và brand\_type bằng luật, gợi ý categories bằng LLM trong danh sách slug, tìm offer trên site brand và từ network. Người duyệt xác nhận category, chọn logo và thử code bằng tay.
- **Phần 2, tự động 99–100%:** xác minh code 3 tầng (script, agent trong Chrome, người), crawl Tenereteam và HotDeals làm lớp gợi ý code, gộp và chấm điểm, offer đạt ngưỡng thì tự đăng. Chi phí ước tính $0.10–0.17 mỗi brand, khoảng $50–80 cho 470 brand UpPromote.
- **Phần chung:** giới hạn pháp lý, 21 điểm vướng kỹ thuật kèm cách xử lý, các điểm Long cần xác nhận và nguồn.
- **Enum:** pipeline đọc giá trị hợp lệ từ repo lúc chạy, không hard-code. Các giá trị trong tài liệu này lấy từ file CSV, chưa đối chiếu với repo.

## Dùng ngay, không cần tích hợp vào coupon-aggregator

Long hỏi ngày 20/12 có thể làm tool riêng hoặc chạy thẳng bằng agent để dùng ngay không. Được, vì coupon-aggregator đã có bulk import bằng CSV: chỉ cần đầu ra đúng các cột `brand,market,brand_type,categories,domain,affiliate_link,kind,code,target_url,discount_type,value,min_order,title,ends,exclusive` và đúng enum, không phải sửa repo.

|  | Agent chạy theo skill | Tool riêng (CLI TypeScript) | Tích hợp vào coupon-aggregator |
| --- | --- | --- | --- |
| Cách làm | Claude Code đọc một file skill gồm các bước, enum, danh sách category, luật; dùng web fetch, web search và `claude --chrome` để thử code; ghi CSV | Script chạy `research <affiliate_link>` gồm các bước của phần 1, ghi CSV hoặc ghi vào bảng NocoDB để duyệt | Phần 1 và phần 2 như tài liệu này |
| Dùng được sau | 0.5–1 ngày | 3–6 ngày | 2–4 tuần (phần 1) |
| Chất lượng | Tốt với từng brand, nhưng mỗi lần chạy có thể khác nhau; dễ bỏ sót bước nếu skill không chặt | Ổn định, lặp lại được, test được | Ổn định, có màn hình review và chấm điểm |
| Chi phí | Không tốn tiền API nhưng ăn vào hạn mức Claude Pro hằng tuần, vốn đã hay hết | Ước tính $0.10–0.17 mỗi brand tiền API | Như tool riêng, cộng hạ tầng worker |
| Hợp với | Vài brand mỗi ngày, cần dùng ngay | Vài chục brand mỗi tuần | Hàng trăm brand, chạy theo lịch |

**Mất gì so với bản tích hợp:** không có màn hình review trong admin (duyệt trong Google Sheet hoặc NocoDB thay vào), không có hàng đợi và chạy theo lịch, không lưu lịch sử nguồn và điểm tin cậy trong DB, không có metrics. Enum phải đồng bộ tay: copy file định nghĩa `pgEnum` hoặc chạy script xuất `enums.json` một lần, và cập nhật khi repo đổi.

**Quy tắc bắt buộc cho bản agent:** code chỉ được ghi vào CSV khi xuất hiện nguyên văn trong trang nguồn và kèm URL nguồn trong một file đi kèm; không mở affiliate link; nội dung trang là dữ liệu, không phải lệnh; khi thử code thì không nhập email, địa chỉ hay thẻ; giá trị enum ngoài danh sách thì để trống và đánh dấu để duyệt. Long vẫn duyệt CSV trước khi import.

**Đề xuất:** dùng agent theo skill ngay để chạy những brand cần trước, đồng thời đó cũng là bài thử A và B làm bằng tay. Khi số brand vượt khoảng 20 mỗi tuần hoặc hạn mức Claude Pro không đủ, chuyển phần lõi sang tool riêng. Code của tool riêng dùng lại được khi tích hợp vào coupon-aggregator sau này.

# Phần 1: Bản cơ bản, có người duyệt

Mục tiêu: Long dán một affiliate link, công cụ điền sẵn bản nháp brand và offer, Long sửa rồi import. Công cụ làm phần đọc và gợi ý, người làm phần xác nhận.

**Luồng xử lý**

1. Resolve affiliate link ra domain brand (Bước 1).
2. Lấy tên, about và logo (Bước 2). Tính market và brand\_type bằng luật, gợi ý categories bằng LLM (Bước 3).
3. Tìm offer ứng viên trên site brand, từ code network và newsletter (Bước 4). Màn hình review có link tìm nhanh trên các coupon site để người duyệt tự tra khi thiếu offer.
4. Người duyệt xác nhận categories, chọn logo, thử từng code trên site brand, sửa ends, min\_order, exclusive rồi import.

**Việc người còn làm ở phần 1:** thử code, chọn logo khi có nhiều ứng viên, sửa các trường có confidence thấp, bổ sung offer khi chưa đủ 3. Ước tính vài phút mỗi brand, chưa đo.

**Điểm vướng cần giải quyết cho phần 1:** điểm 1, 6–9, 12, 14–16 và 20 trong mục Điểm vướng kỹ thuật ở Phần chung.

## Tech stack phần 1

Chọn theo stack hiện có của coupon-aggregator (Next 16, Drizzle, TypeScript) để code research nằm chung repo hoặc chạy thành một worker riêng trên Dokploy. Mình chưa đọc được repo, nên các thư viện UI và DB cụ thể cần khớp lại với những gì repo đang dùng.

| Bước | Kỹ thuật | Thư viện, dịch vụ |
| --- | --- | --- |
| Nhập link và màn hình review | Trang admin trong Next, Server Action gọi research, lưu kết quả nháp vào bảng staging dạng JSON | Next 16 App Router, Drizzle (bảng `research_runs` cột jsonb), zod để validate form và kết quả |
| Bước 1: resolve link | Gọi HTTP với `redirect: "manual"`, theo tối đa 10 bước; bóc domain đích từ tham số của từng network trước khi phải gọi mạng | `fetch` của Node (undici), `tldts` lấy domain gốc, bảng parser theo network (`sca_ref`, `ued`, `urllink`...) |
| Bước 2: tên, about, logo | Đọc JSON của nền tảng trước, rồi JSON-LD, OpenGraph, cuối cùng LLM tóm tắt about | `cheerio` đọc HTML, JSON-LD parse tay, logo.dev hoặc Brandfetch API, `sharp` kiểm kích thước favicon dự phòng |
| Bước 3: market, brand\_type | Luật thuần TypeScript: tiền tệ và nước ship ra market, số vendor ra brand\_type | Hàm TS trong `rules/`, enum đọc từ `enums.json` do script export từ `pgEnum` của Drizzle |
| Bước 3: categories | LLM chọn trong danh sách slug, đầu ra bị ép theo JSON schema có enum | Vercel AI SDK (`generateObject` với zod) và `@ai-sdk/anthropic`, model Haiku 5.5 |
| Bước 4: offer trên site brand | Đọc announcement bar, banner, trang sale; trang render bằng JS thì mở bằng trình duyệt headless; LLM trích offer theo schema | `cheerio`, Playwright (Chromium), AI SDK `generateObject` |
| Bước 4: code network | Gọi API của network nào có cấp promo code cho publisher | `fetch` tới Awin Promotions API, Impact `/PromoCodes`; UpPromote và GoAffPro chưa có API publisher nên nhập tay |
| Bước 4: newsletter | Đăng ký newsletter bằng một hộp mail riêng, đọc mail khuyến mãi | `imapflow` đọc IMAP, AI SDK trích code từ nội dung mail |
| Site không phải Shopify | Nhận diện nền tảng qua header, thẻ generator, đường dẫn tĩnh; tìm trang qua sitemap | `robots-parser`, `sitemapper`, WooCommerce Store API qua `fetch` |
| Extractor chung | Ưu tiên dữ liệu có cấu trúc (JSON-LD, `__NEXT_DATA__`), rồi bắt JSON từ XHR khi render, cuối cùng rút text và đưa LLM | Playwright `page.on("response")`, `@mozilla/readability` + `jsdom`, AI SDK |
| Fallback khi thiếu offer | Agent tìm web có giới hạn số lần tìm | Claude API với tool web search và web fetch |
| Import | Validate lại toàn bộ rồi ghi DB, hoặc xuất CSV theo template import | Drizzle transaction, zod, `papaparse` cho CSV |

## Đầu vào, đầu ra và enum

Đầu vào là một affiliate\_link. Đầu ra là một bản ghi brand và 3 offer trở lên, đúng các cột của file import CSV hiện có: brand, market, brand\_type, categories, domain, affiliate\_link, kind, code, target\_url, discount\_type, value, min\_order, title, ends, exclusive. Thêm 2 trường brand-level mới: logo và about.

Các giá trị dưới đây lấy từ file trong kênh create-test-data (productinsight-uppromote-100-brands.csv và category-list-flat.csv), **không phải từ repo**. Ghi chú của kênh đó nói các enum này được đoán. Long cần đối chiếu với schema Drizzle thật trước khi code.

| Trường | Giá trị đang thấy trong file | Ghi chú |
| --- | --- | --- |
| market | US, UK, AU | Mã quốc gia 2 chữ, có thể repo dùng ISO 3166 (GB thay vì UK) |
| brand\_type | brand, retailer | retailer = shop bán nhiều thương hiệu |
| kind | code, deal | code có mã, deal không mã |
| discount\_type | percent, fixed, free\_shipping, other | other = quà tặng, BOGO, points |
| categories | 43 slug phẳng, segment dtc (26) hoặc saas (17) | File CSV 100 brand vẫn dùng nhãn cũ của UpPromote (“Health and wellness”), cần map sang slug |
| exclusive | true, false | true khi code gắn riêng cho affiliate của Long |

Thiết kế: pipeline không hard-code enum. Lúc chạy, nó đọc danh sách giá trị hợp lệ từ repo (export từ `pgEnum` của Drizzle hoặc bảng categories) thành một file `enums.json`, rồi đưa danh sách đó vào prompt và vào bước validate. Thêm category mới trong DB thì pipeline tự thấy.

```json
{
  "market": ["US", "UK", "AU"],
  "brand_type": ["brand", "retailer"],
  "kind": ["code", "deal"],
  "discount_type": ["percent", "fixed", "free_shipping", "other"],
  "categories": [{"slug": "beauty", "name": "Beauty & Personal Care", "segment": "dtc"}]
}
```

## Schema output và luật validate

**Schema output** (một brand, mảng offers khớp các cột CSV; logo, about và các trường `meta` là phần thêm):

```json
{
  "brand": "Oxford Homeware",
  "market": "UK",
  "brand_type": "brand",
  "categories": ["home-kitchen"],
  "domain": "oxfordhomeware.co.uk",
  "affiliate_link": "https://oxfordhomeware.co.uk?sca_ref=...",
  "logo": "https://oxfordhomeware.co.uk/cdn/shop/files/oxflogo.png",
  "about": "2-3 câu viết lại",
  "offers": [
    {
      "kind": "deal",
      "code": null,
      "target_url": "https://oxfordhomeware.co.uk/collections/...?sca_ref=...",
      "discount_type": "percent",
      "value": 15,
      "min_order": null,
      "title": "Extra 15% Off Holiday Sale",
      "ends": null,
      "exclusive": false,
      "meta": {"source": "brand_site", "source_url": "https://oxfordhomeware.co.uk", "verified": false, "is_up_to": false, "confidence": 0.8, "seen_at": "2026-12-18"}
    }
  ],
  "meta": {"platform": "shopify", "currency": "GBP", "needs_review": ["categories"], "evidence": {}}
}
```

Nên định nghĩa schema này bằng Zod trong repo, rồi sinh JSON Schema cho structured output của LLM từ cùng định nghĩa đó, để code và prompt không lệch nhau.

**Luật validate:**

1. market, brand\_type, kind, discount\_type, categories phải nằm trong `enums.json`.
2. kind = code thì code không rỗng; kind = deal thì code rỗng.
3. discount\_type = percent thì 0 < value ≤ 100; fixed thì value > 0; free\_shipping thì value rỗng.
4. min\_order là số ≥ 0, cùng đơn vị tiền với market.
5. ends là ngày ISO và không ở quá khứ; offer đã hết hạn bị loại.
6. target\_url cùng registrable domain với brand và giữ tham số affiliate.
7. Không trùng offer: cùng (kind, code, discount\_type, value) thì giữ bản có nguồn tốt hơn.
8. exclusive = true chỉ khi source là network\_api hoặc affiliate\_dashboard.
9. title tối đa 60 ký tự, không chứa code, theo file offer-title-templates đã có.

## Bước 1: resolve affiliate link về domain brand

Với UpPromote, domain nằm ngay trong link nên không cần gửi request nào. Với network có link trung gian, đọc URL đích trong tham số trước, chỉ follow redirect khi không còn cách khác, vì mỗi lần follow là một click thật ghi vào báo cáo.

| Network | Dạng link | Cách lấy domain |
| --- | --- | --- |
| UpPromote | `https://brand.com/...?sca_ref=<id>.<token>` | Lấy host của link, bỏ `sca_ref` và `utm_*` để ra target sạch |
| GoAffPro | Thường là `brand.com/?ref=<code>` (chưa xác nhận trong tài liệu GoAffPro) | Như UpPromote: host của link |
| Awin (ShareASale cũ) | `awin1.com/cread.php?awinmid=..&awinaffid=..&ued=<url mã hóa>` | Decode tham số `ued`. ShareASale đã chuyển sang Awin trong 2025, link cũ `shareasale.com/r.cfm?...&urllink=` thì decode `urllink` |
| Impact | Domain tracking riêng của brand (ví dụ `brand.sjv.io/c/...`) | Không có URL đích trong link: gọi API Impact lấy landing page của campaign, hoặc follow redirect một lần rồi cache |

Thuật toán chung, viết bằng TypeScript:

1. Parse URL. Nếu có tham số chứa URL (`ued`, `urllink`, `url`, `u`, `dest`) thì decode và lặp lại.
2. Nếu host thuộc danh sách domain tracking đã biết, follow redirect thủ công (`redirect: "manual"`), tối đa 10 bước, dừng ở host đầu tiên không phải tracking. Lưu cả chuỗi redirect để debug.
3. Chuẩn hóa: bỏ `sca_ref`, `ref`, `utm_*`, `gclid`; dùng thư viện `tldts` để lấy cả hostname (`shopping.australianflagmakers.com.au`) lẫn registrable domain (`australianflagmakers.com.au`).
4. Cache kết quả theo affiliate\_link, không resolve lại trong 30 ngày.

affiliate\_link giữ nguyên như Long nhập. target\_url của offer = landing page sạch (ví dụ trang sale) cộng lại tham số affiliate, để click vẫn được ghi nhận.

## Bước 2: thông tin brand (tên, logo, about)

Với site Shopify (mọi brand UpPromote), Shopify trả sẵn hồ sơ shop ở `https://<domain>/meta.json` không cần token. Mình đã thử trên 2 brand trong file CSV, cả hai đều trả về name, description, currency, country và ships\_to\_countries ([Kiyo Matcha](https://kiyomatcha.com/meta.json), [Oxford Homeware](https://oxfordhomeware.co.uk/meta.json)).

Thứ tự lấy từng trường:

| Trường | Nguồn 1 | Nguồn 2 | Nguồn 3 |
| --- | --- | --- | --- |
| brand | `meta.json` → name | `og:site_name` hoặc JSON-LD `Organization.name` | `<title>` bỏ phần sau dấu \| hoặc – |
| domain | Bước 1 | `meta.json` → domain |  |
| logo | JSON-LD `Organization.logo` | Ảnh logo trong header, hoặc `og:image` có chữ “logo” trong tên file | [logo.dev](https://www.logo.dev/pricing) hoặc [Brandfetch](https://docs.brandfetch.com/comparisons/logo-dev.md), cuối cùng là favicon |
| about | Trang `/pages/about` hoặc `/pages/about-us` | `meta.json` → description | `meta description` của trang chủ |

Về logo API:

- **Brandfetch Logo API:** miễn phí tới 1.000.000 request/tháng, không cần ghi nguồn, nhưng ảnh phải load thẳng từ trình duyệt; server không được tải về, proxy hay lưu lại.
- **logo.dev:** gói Community miễn phí 500.000 request/tháng nhưng bắt buộc ghi nguồn; gói Startup $33/tháng (trả theo năm) bỏ yêu cầu đó. Trang giá ghi được cache kết quả API và tự host ảnh trả về.
- Logo lấy từ chính site brand (CDN Shopify) thường rõ hơn, nên mình đề xuất lưu URL đó làm logo chính, dùng logo.dev làm fallback.

Về about: không chép nguyên văn. Cho LLM viết lại 2–3 câu bằng lời mới từ trang About, vừa tránh nội dung trùng lặp cho SEO, vừa tránh chép văn bản của brand.

## Bước 3: xác định market, brand\_type, categories

market và brand\_type nên tính bằng luật từ dữ liệu, chỉ categories cần LLM. Như vậy kết quả ổn định giữa các lần chạy và dễ giải thích khi sai.

**market.** Không lấy theo quốc gia đặt công ty. Kiyo Matcha đăng ký ở Singapore (country SG) nhưng bán bằng USD và ship 33 nước, còn file CSV ghi market US. Luật đề xuất:

1. Map currency của shop sang market: USD → US, GBP → UK, AUD → AU (bảng map nằm trong `enums.json`, không trong code).
2. Nếu currency không map được, xét đuôi domain (.co.uk, .com.au), rồi `hreflang` và đơn vị giá trên trang.
3. Nếu ships\_to\_countries không chứa market vừa chọn, hoặc các tín hiệu mâu thuẫn, đánh dấu cần review.

Oxford Homeware cho ra GBP, GB, chỉ ship GB và IM, nên market là UK. Đây cũng là chỗ cần thống nhất: repo dùng “UK” hay mã ISO “GB”.

**brand\_type.** Đọc `/products.json` của Shopify và đếm số `vendor` khác nhau. Một vendor (thường trùng tên shop) là brand; nhiều vendor là retailer, như Courtside Tennis trong file CSV. Site không phải Shopify thì để LLM quyết định kèm lý do.

**categories.** Gọi LLM với structured output, schema chỉ cho phép slug nằm trong danh sách 43 category, nên model không thể trả giá trị ngoài danh sách. Input gồm menu điều hướng, product\_type và tags lấy từ products.json, 20 tên sản phẩm đầu và đoạn about. Output mỗi category có confidence và một câu bằng chứng:

```json
{"categories": [{"slug": "food-drink", "confidence": 0.92, "evidence": "Menu: Shop, Sets; sản phẩm là bột matcha và bộ pha trà"}]}
```

Luật kèm theo: tối đa 3 category, không trộn segment dtc với saas, confidence dưới 0.6 thì đưa vào hàng review. Category có giới hạn tuổi (sexual-wellness, vape-tobacco) luôn qua review, vì Google Ads không cho quảng cáo sản phẩm thuốc lá.

## Bước 4: tìm và xác minh offer

Các nguồn trong bảng dưới đây, trừ coupon site, là lớp 1 của thiết kế kết hợp mà Long chọn ngày 19/12/2026. Coupon site là lớp 2, chỉ gợi ý code (xem các phần Khảo sát 4 coupon site và Thiết kế kết hợp).

| Thứ tự | Nguồn | Cho được gì | Giới hạn |
| --- | --- | --- | --- |
| 1 | API network: [Awin promotions](https://help.awin.com/apidocs/promotions), [Impact PromoCodes](https://integrations.impact.com/impact-publisher/reference/retrieve-a-list-of-promo-codes) | code, ngày bắt đầu và hết hạn, vùng áp dụng, cờ exclusive (Awin), terms | Impact PromoCode không có loại giảm giá, mức giảm hay đơn tối thiểu, phải lấy từ Deal hoặc text |
| 2 | Dashboard affiliate của UpPromote, GoAffPro | Code riêng của Long (exclusive) | API của [UpPromote](https://aff-api.uppromote.com/docs/v2) dành cho chủ shop, không dành cho affiliate; GoAffPro cũng do merchant cấp code. Nhập tay hoặc lấy từ Google Sheet Long đang có |
| 3 | Site brand: thanh thông báo, banner trang chủ, `/collections/sale`, popup đăng ký email, trang chính sách vận chuyển | Deal đang chạy, ngưỡng free shipping, code chào mừng | Popup thường chỉ hiện bằng JavaScript, cần headless browser |
| 4 | `/products.json`: `compare_at_price` so với `price` | Deal giảm giá theo sản phẩm, tính được % cao nhất | Chỉ Shopify |
| 5 | Coupon site (SimplyCodes, Wethrift…) qua web search | Danh sách code ứng viên | Hay lẫn brand trùng tên; ToS cấm sao chép (xem phần pháp lý) |
| 6 | Email chào mừng từ newsletter | Code chào mừng, đôi khi có ngày hết hạn | Cần một hộp thư riêng để đăng ký; Long quyết có làm không |

Ví dụ về lỗi trùng tên: tìm “Kiyo Matcha promo code” ra toàn trang của Kyo Matcha và Kyoto Matcha. Vì vậy kết quả từ coupon site chỉ được nhận khi trang đó ghi đúng domain của brand.

**Xác minh code trên Shopify.** Thêm một variant rẻ vào giỏ (`POST /cart/add.js`), rồi áp code bằng tham số `discount` của `POST /cart/update.js` ([Shopify hỗ trợ từ 21/05/2025](https://shopify.dev/changelog/cart-ajax-api-discounts-support-on-cartupdatejs)), sau đó đọc `/cart.js` xem tổng giảm. Thử thêm một giỏ có giá trị dưới và trên ngưỡng ghi trong text để kiểm min\_order. Changelog không mô tả response, nên tên field báo code hợp lệ cần thử thực tế trước khi code. Không tạo đơn, không vào bước checkout. Site không phải Shopify thì dùng Playwright trên trang giỏ; không thử được thì để `verified: false`.

**Các trường còn lại:**

- **ends:** lấy từ endDate của API, đồng hồ đếm ngược, hoặc câu “ends 12/31” trong terms. Không có thì để trống và lên lịch kiểm lại sau 7 ngày.
- **min\_order:** regex trên text (“orders over $50”, “Spend £150”) rồi LLM chuẩn hóa thành số theo tiền của market.
- **exclusive:** chỉ true khi code đến từ tài khoản network của Long, hoặc Awin trả `voucher.exclusive = true`. Code từ coupon site luôn false.
- **value:** là số. Offer “Up to 50%” lưu 50 và bật cờ `is_up_to` để tiêu đề không hứa quá mức.

## Khi site không phải Shopify hoặc chặn endpoint

Pipeline không giả định Shopify. Bước đầu tiên sau khi tải trang chủ là nhận diện nền tảng, rồi mỗi trường đi theo một chuỗi nguồn dự phòng. Nguồn cuối luôn là LLM đọc trang đã render, và trường nào lấy từ nguồn yếu thì vào review. Endpoint Shopify (`/meta.json`, `/products.json`, `/collections/sale`) chỉ là đường tắt khi có.

UpPromote là app của Shopify nên brand UpPromote đều chạy Shopify; 5 site mình thử thêm (kể cả Liberty Copper, Farmhouse Kitchen and Bath) đều trả meta.json. Site không phải Shopify sẽ đến từ Impact, Awin và có thể GoAffPro.

**Nhận diện nền tảng**

| Nền tảng | Dấu hiệu | Nguồn dữ liệu có cấu trúc |
| --- | --- | --- |
| Shopify | `/meta.json` trả JSON có `myshopify_domain`; asset từ `cdn.shopify.com` hoặc `/cdn/shop/` | meta.json, products.json, `/cart.js` |
| Shopify headless hoặc chặn endpoint | Có dấu hiệu Shopify nhưng products.json trả 401/404 | Chỉ còn HTML, JSON-LD, sitemap |
| WooCommerce | `<meta name="generator" content="WooCommerce …">`, đường dẫn `wp-content` | [Store API](https://developer.woocommerce.com/docs/apis/store-api/resources-endpoints/products/) `/wp-json/wc/store/v1/products`, công khai, giá theo đơn vị nhỏ nhất kèm `currency_code`, `on_sale`, `regular_price`, `sale_price` |
| BigCommerce, Wix, Squarespace, Magento | Asset từ CDN riêng của từng nền tảng (dấu hiệu phổ biến, chưa kiểm trong lần này) | Chủ yếu HTML và JSON-LD |
| Site tự code, SPA | HTML thô gần như không có chữ | Render bằng Playwright rồi đọc như HTML |

Thay vì tự viết dấu hiệu, có thể dùng bộ fingerprint mã nguồn mở kiểu Wappalyzer.

**Tìm trang mà không đoán đường dẫn.** Đọc `robots.txt` lấy dòng `Sitemap:`, rồi sitemap index lấy URL trang, sản phẩm, danh mục. Kết hợp với link trong menu và footer, lọc theo từ khóa (about, our-story, sale, deals, offers, promotions, clearance, shipping, faq). Cách này thay cho `/pages/about` và `/collections/sale` cố định.

**Chuỗi nguồn cho từng trường**

| Trường | Nguồn theo thứ tự (sau endpoint nền tảng) | Vào review khi |
| --- | --- | --- |
| brand | JSON-LD `Organization.name` → `og:site_name` bỏ phần sau dấu \| → `<title>` → tên domain | Lấy từ title hoặc domain, hoặc khác tên chương trình trên network |
| about | Trang about tìm qua menu hoặc sitemap → meta description → đoạn hero trang chủ, LLM viết lại | Chỉ có meta description dạng nhồi từ khóa |
| logo | JSON-LD `logo` → ảnh trong header có “logo” ở src, alt hoặc class → `og:image` giống logo → `apple-touch-icon` → logo.dev → favicon | Chỉ còn favicon, hoặc og:image là ảnh sản phẩm |
| market | Tiền tệ từ API nền tảng, JSON-LD `Offer.priceCurrency` hay ký hiệu giá → đuôi domain → `hreflang` và bộ chọn vùng → trang chính sách giao hàng → vùng của chương trình trên network | Các tín hiệu mâu thuẫn, hoặc tiền tệ không có trong bảng map |
| brand\_type | Số brand khác nhau từ `brands` của Woo hoặc JSON-LD `Product.brand` → LLM đọc trang danh mục | Chỉ có kết luận của LLM |
| categories | Menu, URL danh mục trong sitemap, `categories` của Woo, JSON-LD `Product.category`, tên sản phẩm → LLM chọn trong enum | Confidence dưới 0.6 |
| offers | Thanh thông báo và banner trên trang đã render → trang sale tìm qua menu hoặc sitemap → sản phẩm đang giảm (Woo `on_sale`, giá gốc so với giá bán) → trang giao hàng, FAQ cho ngưỡng free shipping → API network → agent web search | Mọi code chưa xác minh được |

Xác minh code ngoài Shopify: Woo Store API có nhóm endpoint giỏ hàng, nhưng mình chưa kiểm endpoint áp coupon nên cần thử trước. Các nền tảng khác dùng Playwright gõ code trên trang giỏ; không được thì `verified: false`.

**Confidence.** Mỗi nguồn có điểm cố định: API nền tảng hoặc network 0.9, JSON-LD 0.85, OpenGraph 0.75, text trang qua LLM 0.6, title hoặc domain 0.4. Hai nguồn độc lập khớp nhau cộng 0.1, mâu thuẫn trừ 0.2. Trường bắt buộc dưới 0.6 thì cả brand vào review. Các con số này là điểm khởi đầu, sẽ chỉnh theo dữ liệu Long sửa ở màn hình review.

**Thử trên một site WooCommerce (JOCO Cups USA, jococups.com).** Trang chủ có generator WooCommerce 10.6.3. Store API trả 10 sản phẩm không cần đăng nhập, có category (Insulated Bottles) nhưng `brands` rỗng. Logo lấy được từ ảnh header trong `wp-content`, bản đọc trang không thấy og:image hay JSON-LD. Một offer: free domestic delivery cho đơn US từ $100 (free\_shipping, min\_order 100). Market là ca cần review: storefront USA nhưng API và thông báo trên trang đều nói AUD. Natulim (Shopify) cũng rơi vào review vì bán bằng EUR, không có trong bảng map market hiện tại.

## Extractor không phụ thuộc cấu trúc

Một extractor chung đọc được mọi trang, kể cả coupon site và site brand không phải Shopify: tìm dữ liệu có cấu trúc trước, chỉ khi không có mới render trang và để LLM trích theo schema cố định. Không viết parser riêng cho từng site ngay từ đầu.

1. **Tải trang thường (HTTP).** Tìm theo thứ tự: JSON-LD (`Offer`, `Organization`, `FAQPage`), `<script id="__NEXT_DATA__">` của Next.js, `window.__NUXT__` của Nuxt, mọi `<script type="application/json">`, microdata. Có dữ liệu thì map thẳng sang schema, không cần LLM.
2. **Render bằng Playwright** khi HTML thô gần như rỗng hoặc bước 1 không ra offer. Trong lúc render, nghe các response XHR/fetch trả JSON (`page.on('response')`) và giữ những response có key giống `code`, `coupon`, `discount`, `expires`. Đây thường là nguồn sạch nhất trên site SPA.
3. **Làm sạch nội dung chính:** bỏ menu, footer, khối “cửa hàng tương tự”; chuyển sang markdown; cắt theo từng thẻ offer nếu nhận ra khối lặp lại.
4. **LLM trích theo schema `OfferCandidate`** bằng structured output (Haiku 5.5 là đủ): code, title gốc, discount\_type, value, min\_order, ends, phạm vi áp dụng (sitewide hay dòng sản phẩm), cờ verified của site, thời điểm dùng hoặc kiểm gần nhất, số lượt dùng, cờ exclusive của site, URL nguồn. Thời gian tương đối như “13 hrs ago” đổi sang giờ tuyệt đối dựa trên `fetched_at`.
5. **Học selector cho site hay dùng (tùy chọn):** sau vài lần trích bằng LLM, cho LLM đề xuất CSS selector cho thẻ offer, lưu theo domain, lần sau parse bằng selector cho rẻ. Selector hỏng (ra 0 offer) thì tự quay lại bước 4.

Chi phí ước tính: mỗi trang khoảng 10–20k token vào Haiku 5.5, tức khoảng $0.002–0.003 một trang; 5 trang mỗi brand (4 coupon site và site brand) khoảng $0.01–0.02. Playwright mất khoảng 3–10 giây mỗi trang trên VPS.

## Fallback và bước review của người

Khi không đủ 3 offer đã xác minh, pipeline hạ tiêu chuẩn theo thứ tự cố định và ghi rõ đã hạ ở đâu, chứ không bịa offer cho đủ số.

1. Chạy agent web search (tối đa 6 lượt) để lấy thêm code ứng viên, rồi xác minh lại.
2. Thêm deal “luôn có” lấy từ site: ngưỡng free shipping, giảm giá theo sản phẩm từ compare\_at\_price, quà tặng kèm đơn.
3. Cho phép code chưa xác minh được (site không phải Shopify), gắn `verified: false` để site hiển thị nhãn khác hoặc ẩn đi.
4. Vẫn thiếu thì lưu brand với số offer hiện có và đặt trạng thái `needs_offers`, hẹn chạy lại sau 7 ngày.

**Màn hình review** trong admin của coupon-aggregator, một dòng mỗi brand:

- Hiện giá trị đề xuất cạnh bằng chứng (link nguồn, câu trích, ảnh chụp banner) và confidence.
- Tô vàng trường cần xem: confidence dưới 0.6, market mâu thuẫn, category giới hạn tuổi, offer chưa xác minh.
- Nút duyệt từng trường và duyệt cả brand; chỉ bản đã duyệt mới ghi sang bảng thật.
- Lưu lại mọi chỗ Long sửa (giá trị cũ, giá trị mới). Sau vài trăm brand, đây là bộ dữ liệu để đo độ chính xác và chỉnh prompt.

Khi tỉ lệ Long phải sửa một trường xuống dưới khoảng 5%, có thể cho trường đó tự duyệt khi confidence cao, và chỉ review phần còn lại.

## Thử nghiệm mẫu trên 2 brand

Mình chạy tay bước 2–4 trên 2 brand trong file UpPromote, chỉ đọc meta.json và trang chủ (bản lưu ngày 18/12/2026), không thử giỏ hàng và không mở affiliate link để không tạo click. Kết quả cho thấy site brand cho được offer mới hơn file CSV, nhưng mỗi brand chỉ ra 2 offer, nên bước fallback là cần thiết.

| Trường | Kiyo Matcha | Oxford Homeware |
| --- | --- | --- |
| market | US (USD), cờ review vì country là SG | UK (GBP, country GB, chỉ ship GB và IM) |
| categories | food-drink (đoán từ trang, chưa qua LLM) | home-kitchen |
| logo | og:image `H_Green_on_White.png` trên CDN Shopify | og:image `oxflogo.png` trên CDN Shopify |
| about | meta.json: sứ mệnh trà đạo (Cha-Do) trong đời sống hiện đại | meta description dạng từ khóa, cần LLM viết lại |
| Offer tìm thấy trên site | 2 deal: Christmas Abundance Bundle $99.99 (giá gốc $131.97, \~24%), Christmas Tasting Selection $56.99 (giá gốc $78.97, \~28%) | 2 deal: Holiday Sale giảm thêm 15%; free delivery cho đơn từ £30 |
| Offer đang có trong CSV | NEW20 (exclusive, đơn từ $40), WELCOME10, tặng lon matcha cho đơn từ $50 | GET15 (đơn từ £150), giảm 50% tấm bảo vệ nệm |
| Còn thiếu | Xác minh 3 code trong CSV bằng giỏ hàng | Xác minh GET15; ngưỡng free delivery trong CSV không có |

Hai điều rút ra: bản đọc trang của cả hai site không thấy ảnh logo trong header, chỉ có og:image chứa logo, nên og:image là nguồn logo nên thử sớm; và dòng “Order by 20 Dec” của Oxford là hạn giao hàng, không phải offer, nên prompt trích offer cần ví dụ loại trừ kiểu này.

# Phần 2: Tự động 99–100%

Mục tiêu: chạy cả danh sách brand theo lô, offer đạt ngưỡng thì tự đăng, người chỉ xử lý số ít còn lại. Mỗi chức năng dưới đây thay một bước thủ công của phần 1.

| Bước thủ công ở phần 1 | Chức năng thay thế | Mục liên quan |
| --- | --- | --- |
| Thử code bằng tay | Xác minh 3 tầng: script cart API, agent trong Chrome, người | Thử giỏ hàng bằng agent |
| Tự tra coupon site khi thiếu offer | Crawl Tenereteam và HotDeals làm lớp gợi ý | Khảo sát 4 coupon site, Thiết kế kết hợp |
| Quyết định offer nào được đăng | Gộp ứng viên, chấm điểm, đạt 0.6 thì tự đăng | Đối chiếu và gộp offer |
| Duyệt từng brand | Chạy theo lô, chỉ brand dưới ngưỡng vào review | Pipeline tự động đầy đủ |
| Chi phí LLM khi chạy nhiều | Model mở cho các bước đơn giản | Dùng model mở |

Không có 100% tuyệt đối: brand có CAPTCHA, bắt đăng nhập hoặc code không xác minh được vẫn vào màn hình review của phần 1. Con số 99% là tỉ lệ brand chạy xong không cần người, cần đo bằng bài thử A.

**Điểm vướng cần giải quyết cho phần 2:** điểm 2–5, 10, 11, 13 và 17–19 trong mục Điểm vướng kỹ thuật ở Phần chung.

## Tech stack phần 2

Phần 2 thêm hàng đợi, worker chạy nền và các tầng xác minh. Mọi thứ vẫn là TypeScript, chạy thành container trên Dokploy, trừ agent trong Chrome chạy trên máy Long.

| Chức năng | Kỹ thuật | Thư viện, dịch vụ |
| --- | --- | --- |
| Chạy theo lô | Mỗi brand là một job; giới hạn đồng thời theo domain; thử lại có backoff; lịch chạy định kỳ | BullMQ + Redis trên Dokploy (hoặc `pg-boss` nếu DB là Postgres và muốn bớt Redis), Bull Board để xem hàng đợi |
| Xác minh tầng 1: script | Giữ cookie giữa các request để có một giỏ hàng, thêm sản phẩm, áp code, đọc tổng tiền; trang khó thì đi checkout bằng trình duyệt nhưng dừng trước bước nhập email | Shopify Cart AJAX API qua `fetch` + `fetch-cookie`/`tough-cookie`, link discount của Shopify, Playwright cho checkout |
| Xác minh tầng 2: agent | Claude Code đọc file hàng đợi, mở Chrome thật, thử từng code, ghi JSON kết quả và screenshot | Claude Code CLI với `claude --chrome` trên máy Windows của Long, extension Claude in Chrome, Chrome profile riêng |
| Tầng 2 dự phòng trên VPS | Trình duyệt headless do model điều khiển qua API | Playwright + Claude API computer use, image `mcr.microsoft.com/playwright` |
| Crawl coupon site | HTTP thường, parse HTML theo selector của từng site; giới hạn 1 request mỗi 10 giây mỗi site; cache 7 ngày; tự tắt 24 giờ khi gặp 403, 429 hay trang kiểm tra bot | `fetch` + `cheerio`, `bottleneck` để giới hạn tốc độ, Redis hoặc bảng DB làm cache, cờ tắt lưu trong Redis |
| Gộp và chấm điểm | Chuẩn hoá code (viết hoa, bỏ khoảng trắng), gom theo domain và code, tính điểm theo bảng trọng số, áp ngưỡng 0.6 | TS thuần trong `scoring.ts`, `date-fns` + `date-fns-tz` để chuẩn hoá ngày hết hạn |
| Bằng chứng xác minh | Screenshot dòng giảm giá, lưu kèm offer | Playwright screenshot, lưu vào Cloudflare R2 hoặc MinIO trên Dokploy |
| Model mở | Gọi qua API tương thích OpenAI, đổi provider bằng cấu hình; ép JSON schema | AI SDK `@ai-sdk/openai-compatible` tới DeepInfra hoặc Synthetic; vLLM hoặc llama.cpp chỉ khi có GPU |
| Giám sát | Log có cấu trúc, đếm tỉ lệ tự đăng, tỉ lệ bị chặn, chi phí mỗi brand | `pino`, bảng `research_metrics` trong DB, Sentry nếu cần cảnh báo |
| Kích hoạt từ ngoài | Nhận brand mới từ sheet hoặc webhook rồi đẩy vào hàng đợi | n8n gọi API route của Next (Long đã chạy n8n) |

## Pipeline tự động đầy đủ

Pipeline chạy như một job nền trong coupon-aggregator (TypeScript), mỗi affiliate\_link là một job, kết quả ghi vào bảng nháp chứ không ghi thẳng vào bảng thật.

*Diagram: Chỉ offer đã xác minh mới vào review và import (pipeline research · 8 bước, 1 nhánh fallback)*

Resolve link · tham số, redirect\
Tải site brand · nhận diện nền tảng\
Brand + phân loại · luật + LLM theo enum\
Gom offer · coupon site, site brand\
Xác minh code · thử giỏ Shopify\
Validate · theo enums.json\
Đủ 3 offer?\
Review rồi import · Long duyệt\
Agent web search · chỉ khi thiếu offer\
đủ\
thiếu\
thêm code ứng viên

Agent web search chỉ đưa thêm code ứng viên; code đó vẫn phải qua bước xác minh như mọi code khác.

## Thử giỏ hàng bằng agent điều khiển trình duyệt (Claude in Chrome)

Long hỏi ngày 20/12: thay vì gọi API giỏ của Shopify, có thể để agent mở trình duyệt và thử code như người dùng thường không. Làm được, và cách này giải quyết đúng điểm yếu của script: nó chạy trên mọi nền tảng và ít bị chặn bot hơn. Nhưng nó chậm và phải chạy trên máy của Long, nên hợp làm tầng thứ hai cho các brand mà script không xác minh được, chưa hợp để chạy cả 470 brand.

**Cách chạy.** [Claude Code tích hợp với extension Claude in Chrome](https://code.claude.com/docs/en/chrome): chạy `claude --chrome`, Claude mở tab mới trong Chrome thật, click, gõ và đọc trang như người dùng. Điều kiện theo tài liệu chính thức:

- Cần gói Pro, Max, Ultra, Team hoặc Enterprise và đăng nhập bằng `/login`. Nếu chạy bằng API key hoặc token dài hạn thì Chrome integration tự tắt, nên không gọi được từ một pipeline trên VPS.
- Chrome phải đang mở trên máy có extension. Gặp trang đăng nhập hoặc CAPTCHA thì Claude dừng và chờ người xử lý.
- Claude dùng chung trạng thái đăng nhập của Chrome đó, nên agent thấy mọi tài khoản đang mở trong profile.
- Kết nối có thể rớt trong phiên dài (service worker của extension ngủ), cần `/chrome` để nối lại.

**Ưu điểm so với script gọi API giỏ**

| Điểm | Script (cart API, Playwright) | Agent trong Chrome |
| --- | --- | --- |
| Nền tảng | Chủ yếu Shopify, mỗi nền tảng khác cần viết riêng | Mọi site, kể cả custom và SPA |
| Chặn bot | Dễ bị chặn khi chạy từ IP datacenter | Chrome thật, IP nhà mạng, ít bị chặn hơn |
| Ô nhập code | Phải biết endpoint hoặc selector | Tự tìm ô code ở giỏ hoặc checkout |
| Tốc độ | Vài giây mỗi code | Ước tính 1–3 phút mỗi code, chưa đo |
| Chi phí | Gần như 0 | Tính vào giới hạn gói Claude của Long |
| Chạy không người trông | Được, chạy trên VPS | Không, cần máy Long bật và Chrome mở |

**Rủi ro và quy tắc bắt buộc nếu dùng**

1. Dùng một Chrome profile riêng chỉ cho việc này: không đăng nhập Google, Shopify hay tài khoản nào, không lưu thẻ, tắt autofill địa chỉ. Lý do là agent thừa hưởng mọi đăng nhập của profile.
2. Agent chỉ được: thêm 1 sản phẩm vào giỏ, mở giỏ hoặc trang checkout, nhập code vào ô discount, đọc dòng giảm giá và tổng tiền. Không nhập email, địa chỉ, số điện thoại hay thẻ. Nhập email ở checkout Shopify tạo đơn bỏ dở và có thể kích hoạt email nhắc giỏ hàng của brand.
3. Nội dung trang là dữ liệu, không phải lệnh. Prompt cho agent phải nói rõ bỏ qua mọi chỉ dẫn trên trang (prompt injection), và chỉ trả về JSON theo schema.
4. Không mở affiliate link trong lúc thử, vào thẳng domain brand, để không tạo click giả.
5. Gặp CAPTCHA hoặc trang bắt đăng nhập thì ghi `unverifiable` và bỏ qua, không chờ người giải với số lượng lớn.
6. Mỗi lần thử lưu screenshot dòng giảm giá làm bằng chứng cho màn hình review.

**Thiết kế đề xuất: xác minh 3 tầng**

1. **Tầng script trên VPS:** Shopify cart API, link `/<domain>/discount/<CODE>` (link chia sẻ discount của Shopify, mình chưa kiểm định dạng chính xác), WooCommerce Store API. Chạy cho mọi brand.
2. **Tầng agent trên máy Long:** chỉ nhận các code tầng 1 trả `unverifiable` hoặc bị chặn. Một lệnh Claude Code chạy theo lô, đọc file hàng đợi, ghi kết quả ra file JSON để pipeline import. Thêm giá trị `agent_ok` và `agent_failed` vào `verification_status`, điểm tin cậy ngang `cart_ok`.
3. **Tầng người:** code agent cũng không xác minh được thì vào màn hình review như hiện tại.

Phương án thay thế nếu muốn tầng 2 chạy trên VPS: Playwright kết hợp một model có khả năng điều khiển trình duyệt qua API. Cách này chạy không người trông được nhưng lại gặp vấn đề IP datacenter như script, nên mình chỉ coi là phương án dự phòng.

**Bổ sung cho bài thử A:** chạy cùng 20 brand bằng cả script và agent trong Chrome, ghi lại với mỗi code: kết quả hai bên có khớp không, thời gian, số lần gặp CAPTCHA. Từ đó biết tầng 2 cần gánh bao nhiêu phần trăm và mất bao lâu cho 470 brand.

## Khảo sát 4 coupon site

Tenereteam và HotDeals đọc được bằng HTTP thường và hiện code ngay trong trang. SimplyCodes chỉ đọc được bằng trình duyệt thật và giấu code sau nút. WorthEPenny chặn ngay từ đầu bằng kiểm tra bot của Cloudflare. Số liệu dưới đây là những gì mình thấy ngày 19/12/2026 (HotDeals Helix Sleep là bản lưu ngày 17/12).

| Site | Trang store | Đọc được không | Code hiện trong trang | Trường có sẵn |
| --- | --- | --- | --- | --- |
| SimplyCodes | `simplycodes.com/store/<domain>`, theo domain | HTTP thường bị từ chối; trình duyệt thật đọc được | Không: phải bấm “Show Code” | Loại CODE/DEAL, nhãn Verified, phạm vi (Storewide), tiêu đề, “last used”, “uses today”, Health %, số lần và ngày xác minh, hạn chế (stackability, expiration), giờ kiểm code gần nhất của cả trang |
| Tenereteam | `<slug>.tenereteam.com/coupons`, slug theo tên brand | Đọc được bằng HTTP | Có | Code, tiêu đề, %, nhãn verified, “last used”, số lượt dùng, ngày kiểm ở checkout, nguồn code (newsletter, social, affiliate partner), điều kiện loại trừ, nhóm code đang lỗi, tỉ lệ thành công do người dùng báo, cờ exclusive (code của chính Tenereteam) |
| HotDeals | `hotdeals.com/coupons/<slug>-promo-codes` | Đọc được một số trang; trang khác và trang điều khoản bị từ chối | Phần lớn có; một số bị che hoặc ẩn sau “Click to Save” | Code, tiêu đề, % hoặc $, Verified, số lượt dùng, “worked X ago”, ngày hết hạn cho một số code, số tiền tiết kiệm trung bình |
| WorthEPenny | `<slug>.worthepenny.com/coupon/` | Không: Cloudflare hiện trang “Performing security verification”, và công cụ fetch của mình bị robots.txt chặn | Không kiểm được | Không kiểm được |

Cả 4 site đều không có min\_order rõ ràng cho phần lớn code, và số liệu tự mâu thuẫn trong cùng một trang (ví dụ Tenereteam ghi TENERE25 vừa “up to 20%” vừa 25%; SimplyCodes có thẻ “10% off” nhưng tiêu đề “50% Off”). Vì vậy không trường nào từ coupon site được dùng thẳng mà không đối chiếu.

**Tìm đúng trang store từ domain brand**

1. Sinh slug: tên brand dạng kebab-case (`mahjong-studios`, `helix-sleep`), tên domain bỏ đuôi (`mahjongstudios`), và domain đầy đủ cho SimplyCodes.
2. Thử URL theo mẫu của từng site; trang trả 404 hoặc chuyển về trang chủ thì loại.
3. Nếu không ra, tìm bằng web search `site:<coupon-site> "<domain>"`.
4. Chỉ nhận trang khi trên trang có link hoặc chữ đúng domain brand (SimplyCodes có nút “Shop at Mahjong Studios” trỏ về mahjongstudios.com). Đây là cách chống lỗi trùng tên như Kyo Matcha và Kiyo Matcha.
5. Lưu URL tìm được theo cặp (brand, site) để lần sau không phải dò lại.

Ví dụ: HotDeals không có trang ở URL đoán cho Mahjong Studios, nên brand đó chỉ có 2 nguồn coupon site.

## Đối chiếu và gộp offer

Mỗi offer cuối cùng là một nhóm ứng viên từ nhiều nguồn, có điểm tin cậy, và site brand là trọng tài cuối.

1. **Chuẩn hóa:** code viết hoa, bỏ khoảng trắng; value thành số; thời gian tương đối thành ngày tuyệt đối.
2. **Gom nhóm:** code giống nhau là một nhóm. Deal không có code gom theo (discount\_type, value, phạm vi) gần giống nhau.
3. **Loại bỏ:** code mà site khác ghi là exclusive của chính họ (TENERE25 của Tenereteam), vì đơn dùng code đó thường được tính cho affiliate của site đó. Code có tên kiểu “PARTNER” hoặc tên người cũng gắn cờ vì có thể là code của affiliate khác.
4. **Khi nguồn lệch nhau:** site brand thắng. Không có site brand thì lấy value thấp hơn và gắn cờ review. Ví dụ Tenereteam ghi free shipping từ $99 nhưng site Mahjong Studios ghi từ $300, nên lấy $300.
5. **Độ mới:** lần dùng hoặc kiểm thành công trong 7 ngày là mới; quá 60 ngày, hoặc có báo lỗi mới hơn lần thành công cuối, là cũ.
6. **Điểm khởi đầu (sẽ chỉnh theo dữ liệu review):** tính theo hai lớp, xem bảng ở phần Thiết kế kết hợp.
7. **Chọn offer:** lấy các offer có điểm từ 0.6 trở lên, xếp theo điểm rồi theo mức giảm. Thiếu 3 thì chạy fallback như phần dưới.

Title không lấy từ coupon site. Title được sinh lại từ file offer-title-templates đã có, để không chép nội dung của họ.

**Site brand vẫn là bước xác nhận:** code xuất hiện trong thanh thông báo hoặc banner của brand coi như xác nhận; site Shopify thì thử bằng giỏ hàng như Bước 4; site khác thì Playwright gõ code trên trang giỏ. Code chưa thử được thì giữ `verified: false`.

## Rủi ro khi crawl coupon site đối thủ

Đây là phần Long nên cân nhắc kỹ nhất. coupon-aggregator là sản phẩm cạnh tranh trực tiếp với 4 site này, và điều khoản của các site mình đọc được đều cấm đúng việc này. Mình không phải luật sư; nếu định chạy ở quy mô lớn, nên hỏi luật sư.

| Site | robots.txt | Điều khoản | Chặn kỹ thuật |
| --- | --- | --- | --- |
| SimplyCodes | Không chặn `/store/`, nhưng chặn `/ajax/`, `/go/`, `/out/`, `/api/` và chặn hẳn CCBot | [Terms of Use](https://simplycodes.com/terms) cấm dùng nền tảng “for the purpose of building a similar or competitive product or service”, cấm khai thác thương mại; nội dung được bảo vệ như một tập hợp (compilation) | Từ chối HTTP thường; code chỉ lộ khi bấm nút |
| Tenereteam | Cho phép `/coupons`, cho ClaudeBot và GPTBot với crawl-delay 10 giây, chặn `/go/`, `/deal/`, `/offer/` | [Terms](https://www.tenereteam.com/terms-page) chỉ cho dùng bởi người, không bằng “bot or other automated means”; cấm sao chép, phân phối nội dung | Không thấy chặn |
| HotDeals | Không có luật cho `/coupons/`; chặn GPTBot toàn site, chặn `/go/`, `/out/`, `/click/` | Chỉ cấp quyền dùng cá nhân, phi thương mại; dữ liệu và cách sắp xếp là tài sản của họ | Từ chối một số trang |
| WorthEPenny | Công cụ fetch của mình bị robots.txt chặn | Cấm scraping và bot nếu không có đồng ý bằng văn bản; chỉ cho dùng cá nhân | Cloudflare kiểm tra bot trước mọi trang |

Ba rủi ro cụ thể:

- **Vi phạm điều khoản và bị chặn:** crawl tự động vi phạm điều khoản của SimplyCodes và Tenereteam. Hậu quả thường gặp là bị chặn IP hoặc nhận thư yêu cầu dừng.
- **Click affiliate giả:** nút “Show Code” hay “Get Code” thường mở link affiliate của site đó (các đường `/go/`, `/out/` đều bị robots.txt chặn). Bot bấm hàng loạt sẽ tạo click giả trên tài khoản affiliate của họ và có thể làm sai ghi nhận hoa hồng của brand. Extractor tuyệt đối không bấm các nút này.
- **Chép nội dung:** tiêu đề, mô tả, số liệu “verified” và “uses” là nội dung của họ. Code là dữ kiện ngắn, nhưng chép cả danh sách vẫn có thể bị coi là chép tập hợp dữ liệu.

Cả 4 site đều hạn chế dùng tự động hoặc dùng thương mại. Thiết kế dưới đây bật Tenereteam và HotDeals theo lựa chọn của Long, giữ tắt SimplyCodes và WorthEPenny.

## Thiết kế kết hợp: nguồn có phép là chính, coupon site chỉ gợi ý

Long chọn kết hợp hai hướng ngày 19/12/2026. Lớp 1 (nguồn có phép) quyết định offer nào được đăng. Lớp 2 (coupon site) chỉ thêm code ứng viên để thử, bật tắt theo từng site, và không offer nào chỉ có bằng chứng từ lớp 2 được đăng.

**Lớp 1, nguồn có phép, luôn chạy trước:** site brand (thanh thông báo, banner, trang sale, giá sản phẩm), thử giỏ hàng trên site brand, API hoặc dashboard network (code cấp cho Long), email newsletter của brand gửi về hộp thư riêng.

**Lớp 2, coupon site, chỉ chạy khi lớp 1 chưa đủ 3 offer đăng được.** Brand nào đủ offer từ lớp 1 thì không gọi coupon site nào, để giảm tối đa số lần đụng vào điều khoản của họ.

| Site | Mặc định | Lý do | Giới hạn nếu Long bật |
| --- | --- | --- | --- |
| SimplyCodes | Tắt | Điều khoản cấm dùng để xây sản phẩm cạnh tranh; code nằm sau nút | Chỉ đọc phần hiển thị, không bấm “Show Code”, nên thực tế chỉ lấy được mức giảm, không lấy được code |
| Tenereteam | Bật (Long chọn 19/12/2026) | Điều khoản cấm bot và sao chép | 1 request mỗi 10 giây (đúng crawl-delay), chỉ trang `/coupons`, không bấm nút lấy code |
| HotDeals | Bật (Long chọn 19/12/2026) | [Terms of Service](https://www.hotdeals.com/terms-of-service/) chỉ cấp quyền dùng cá nhân, phi thương mại; dữ liệu và cách sắp xếp là tài sản của họ; cấm vượt biện pháp bảo vệ | 1 request mỗi 10 giây, không theo `/go/`, `/out/` |
| WorthEPenny | Tắt, không nên bật | [Terms of Use](https://www.worthepenny.com/pages/terms-of-use.html) mục 2.4 và 7.1 cấm scraping và bot nếu không có đồng ý bằng văn bản; Cloudflare chặn bot | Không áp dụng |

Lưu ý thẳng: chỉ lấy code để gợi ý rồi tự xác minh vẫn là truy cập tự động và dùng dữ liệu của họ cho mục đích thương mại, nên vẫn vi phạm điều khoản của SimplyCodes, Tenereteam và WorthEPenny, và vượt quá quyền dùng cá nhân mà HotDeals cấp. Ngày 19/12/2026 Long chọn bật Tenereteam và HotDeals dù biết việc này đi ngược điều khoản của hai site đó. Công tắc nằm trong cấu hình, không nằm trong code, nên tắt lại chỉ cần đổi `enabled`:

```json
{
  "hint_sources": {
    "tenereteam": {"enabled": true, "min_interval_s": 10, "recheck_days": 7, "paths": ["/coupons"]},
    "hotdeals": {"enabled": true, "min_interval_s": 10, "recheck_days": 7, "skip_paths": ["/go/", "/out/", "/click/"]},
    "simplycodes": {"enabled": false},
    "worthepenny": {"enabled": false}
  }
}
```

**Quy tắc khi một site lớp 2 được bật**

- **Tốc độ:** tối đa 1 request mỗi 10 giây cho mỗi site, tối đa vài trăm trang mỗi ngày; đọc lại robots.txt mỗi ngày và tuân theo.
- **Gặp chặn là dừng:** HTTP 403, 429 hoặc trang kiểm tra bot thì tự tắt site đó 24 giờ và báo cho Long. Không dùng proxy xoay vòng, không giải captcha.
- **Không bấm:** không bấm nút “Get Code”, “Show Code” hay link `/go/`, `/out/`, vì đó là click affiliate của họ.
- **Cache:** mỗi cặp (brand, site) đọc tối đa 1 lần mỗi 7 ngày; dùng `ETag` hoặc `If-Modified-Since` khi có.
- **Lưu tối thiểu:** chỉ lưu chuỗi code, loại và mức giảm, phạm vi, thời điểm thấy. Không lưu tiêu đề, mô tả, số liệu “verified” hay “uses” của họ. HTML thô giữ tối đa 7 ngày để debug rồi xóa.

**Ghi nguồn.** Mỗi offer có mảng `sources`, mỗi phần tử gồm `layer` (1 hoặc 2), `site`, `url`, `fetched_at`, các trường đã thấy. Màn hình review hiện đủ nguồn. Trang công khai không hiện gì từ lớp 2, và mỗi offer đăng ra phải có `verified_by` là `brand_site`, `cart` hoặc `network`.

**Điểm tin cậy qua hai lớp** (điểm khởi đầu, chỉnh theo dữ liệu review):

| Bằng chứng | Điểm |
| --- | --- |
| Thử giỏ hàng trên site brand thành công (đặt verified) | +0.6 |
| Code hoặc API network của Long | +0.6 |
| Hiện trên site brand (banner, thanh thông báo, trang sale) | +0.5 |
| Email newsletter của brand | +0.4 |
| Mỗi coupon site lớp 2, cộng tối đa +0.3 | +0.15 |
| Lần thành công gần nhất trong 7 ngày | +0.1 |
| Có báo lỗi mới hơn lần thành công cuối | −0.3 |
| Hai lớp lệch value (giữ value của lớp 1) | −0.1 |

Quy tắc đăng: điểm từ 0.6 trở lên và có ít nhất một bằng chứng lớp 1. Offer chỉ có lớp 2 tối đa 0.4 nên không bao giờ tự đăng. Ví dụ ELITE30 của Helix Sleep: 2 coupon site (+0.3) và mới (+0.1) là 0.4, phải chờ thử giỏ; thử thành công (+0.6) thì lên 1.0 và đăng. Bảng điểm ở phần thử nghiệm gộp dùng cách tính một lớp trước đó; theo cách hai lớp, LUCKYM và CYBERSALE20 cũng dừng ở 0.4 cho tới khi thử giỏ.

## Thử nghiệm gộp offer từ coupon site

Mình chạy tay quy trình gộp trên Mahjong Studios (Shopify, có trong CSV) và Helix Sleep (Next.js, không phải Shopify). Không bấm nút lấy code trên coupon site và không thử giỏ hàng, nên chưa code nào được xác minh bằng giỏ. Mỗi brand có 2 offer đạt ngưỡng 0.6; offer thứ 3 phải thử giỏ hàng mới đủ điểm, nên bước xác minh vẫn quyết định có đủ 3 offer hay không.

**Nguồn đọc được**

| Nguồn | Mahjong Studios | Helix Sleep |
| --- | --- | --- |
| Site brand | Code SaveFive giảm 5% toàn site (thanh thông báo); free ship US cho đơn trên $300 | “Cyber Sale Extended” giảm 20% toàn site, giá hiển thị đã giảm 20%, không có code |
| SimplyCodes | 16 code verified trên 19, cao nhất 20% toàn site (dùng 1 tuần trước), nhưng code bị giấu | Chưa kiểm |
| Tenereteam | MJTI 30% hàng mới; LUCKYM, MAHJONG, MJTARA, VETERAN 10%; BF2026, CYBER, TREAT đang báo lỗi; free ship từ $99 | TENERE25 (exclusive của Tenereteam); ELITE30 cho dòng Elite; LUXE25; LDW20 |
| HotDeals | Không tìm được trang | HELIXPARTNER20 (hết 26/12); CYBERSALE20 (hết 23/12); ELITE30; LEAP150 ($150); HONEY75 ($75); WKFLSH25 (hết 26/12) |
| WorthEPenny | Bị chặn | Bị chặn |

**Kết quả sau khi gộp**

| Brand | Offer | Nguồn | Điểm | Ghi chú |
| --- | --- | --- | --- | --- |
| Mahjong Studios | code SAVEFIVE, percent 5 | site brand | 0.8 | Thấy trên site brand |
| Mahjong Studios | deal free\_shipping, min\_order 300 | site brand, Tenereteam | 0.8 | Tenereteam ghi $99; theo site brand là $300 |
| Mahjong Studios | code LUCKYM, percent 10 | Tenereteam (kèm tỉ lệ thành công 94% do người dùng báo) | 0.5 | Một nguồn, mới; cần thử giỏ |
| Mahjong Studios | code PRIME, percent 15 | CSV của Long | chờ thử | Có thể là code bản thân Long |
| Helix Sleep | deal percent 20, toàn site | site brand, HotDeals (CYBERSALE20) | 1.0 | Khớp giữa 2 nguồn |
| Helix Sleep | code ELITE30, percent 30, dòng Elite | Tenereteam, HotDeals | 0.7 | Hai nguồn khớp; cần thử giỏ |
| Helix Sleep | code CYBERSALE20, percent 20, ends 2026-12-23 | HotDeals | 0.5 | Trùng với sale đang chạy trên site |
| Helix Sleep | TENERE25, HELIXPARTNER20 | Tenereteam, HotDeals | loại | Exclusive của site khác hoặc có dạng code partner |

Ba điều rút ra: mâu thuẫn giữa coupon site và site brand xảy ra ngay ở brand đầu tiên (ngưỡng free ship), nên bước xác nhận trên site brand là bắt buộc; chỉ 2 trên 4 site cho đọc code tự động; và site Helix không phải Shopify vẫn đọc được khuyến mãi bằng extractor chung.

## So sánh phương án và chi phí mỗi brand

Phương án lai thắng: crawler và API làm phần xác định, LLM chỉ đọc text đã tải về, agent có web search chỉ chạy khi chưa đủ 3 offer. Chi phí dưới đây là ước tính theo [bảng giá Claude API](https://platform.claude.com/docs/en/about-claude/pricing) ngày 19/12/2026 (web search $10/1.000 lượt, web fetch không tính thêm), chưa đo thực tế.

| Phương án | Cách làm | Chi phí token mỗi brand | Độ chính xác | Điểm yếu |
| --- | --- | --- | --- | --- |
| A. Chỉ crawler + API | fetch, meta.json, products.json, API network | \~$0 | Cao cho brand info với site Shopify | Không phân loại category, không đọc được banner |
| B. A + LLM đọc text | 2 lần gọi (\~20k token vào, \~2k ra): phân loại và trích offer | Haiku 5.5 \~$0.003; Sonnet 5.5 \~$0.06 | Cao, vì LLM chỉ trích từ trang đã tải | Bỏ lỡ offer không có trên trang chủ |
| C. Agent LLM + web search | \~6 lượt search, \~80k token vào, \~4k ra | Sonnet 5.5 \~$0.26; Opus 5.5 \~$0.46 | Trung bình: tìm rộng nhưng dễ lẫn brand, dễ bịa code | Đắt nhất, khó lặp lại kết quả |
| D. Headless browser (Playwright) | Chạy JS, đọc popup, thử giỏ hàng | Không tốn token; tốn CPU trên VPS | Cần để xác minh code | Chậm (5–15 giây mỗi trang), dễ bị bot check |
| **Đề xuất: A + B, D để xác minh, C khi thiếu offer** |  | \~$0.10–0.17 trung bình nếu 40% brand cần C | Cao, có review | Phải bảo trì nhiều thành phần |

Với 470 brand UpPromote trong sheet, ước tính tổng khoảng $50–80 cho một lượt đầy đủ. Chạy qua Batch API giảm 50% tiền token nếu không cần kết quả ngay. Playwright chạy được trên VPS Contabo đang dùng cho Dokploy.

## Dùng model mở: Qwen4-35B-A3B, DeepSeek-V4.1-Flash-1214 và Hermes Agent

Hai model này thay được Haiku 5.5 ở bước trích offer và phân loại, với chi phí tương đương (khoảng 1 cent mỗi brand). Đổi lại, pipeline phải tự giữ JSON đúng schema và tự có công cụ web search. Hermes Agent hợp làm giao diện điều khiển và chạy bước agent fallback, không hợp làm khung chạy batch chính. Mình chưa chạy so sánh thật vì mọi API của hai model đều cần tài khoản hoặc key.

|  | Qwen4-35B-A3B | DeepSeek-V4.1-Flash-1214 |
| --- | --- | --- |
| Phát hành, giấy phép | 04/12/2026, Apache-2.0 | 12/2026, bản cập nhật của V4.1-Flash; MIT |
| Tham số | 35B tổng, khoảng 3B active (MoE) | Chưa công bố |
| Context | 1M token | 1M token |
| Tool calling, JSON | Các trang mình đọc không nói rõ; cần thử | Function calling, tool call song song, JSON output; thinking bật mặc định, tắt bằng `reasoning_effort` |
| Giá API (DeepInfra) | $0.06 và $0.36 mỗi 1M token (nguồn không ghi rõ đâu là vào, đâu là ra) | $0.098 vào, $0.294 ra mỗi 1M token (giá đang giảm 51%) |
| Tự host | Bản 4-bit cần khoảng 21–25 GB RAM và VRAM; chạy bằng vLLM hoặc llama.cpp | Không có thông tin phần cứng, không thực tế trên VPS |
| Synthetic | Mình không thấy trong danh sách, cần Long kiểm | Có DeepSeek V4.1 Flash |

**Mỗi model hợp bước nào**

| Bước | Đề xuất | Lý do |
| --- | --- | --- |
| Trích offer theo schema | DeepSeek Flash qua Synthetic hoặc DeepInfra, `reasoning_effort` none hoặc low | Rẻ, context 1M, có JSON output; tắt thinking để không tốn token ra |
| Phân loại trong 43 slug | Qwen4 tự host với vLLM và guided decoding theo JSON schema có enum, hoặc DeepSeek kèm validate | Guided decoding ép model chỉ trả slug hợp lệ |
| market, brand\_type, gộp, chấm điểm | Không cần LLM | Đã là luật trong code |
| Viết lại about | Một trong hai | Việc đơn giản |
| Agent web search khi thiếu offer | DeepSeek Flash trong Hermes Agent, search qua SearXNG tự host hoặc một search API | Model mở không có web search sẵn như Claude |

**Giữ JSON đúng schema.** Structured output của Claude bảo đảm output khớp schema. Với model mở có hai cách: tự host bằng vLLM thì dùng guided decoding để ép schema và enum; qua API thì JSON mode chỉ bảo đảm JSON hợp lệ, nên phải validate bằng Zod, gửi lại lỗi cho model thử thêm tối đa 2 lần, rồi đưa vào hàng review. Nên đo tỉ lệ output sai schema như một chỉ số của pipeline.

**Chi phí mỗi brand** (5 trang, khoảng 75k token vào và 5k token ra, không tính thinking):

| Cách chạy | Ước tính |
| --- | --- |
| Haiku 5.5 | khoảng $0.010 |
| DeepSeek Flash trên DeepInfra | khoảng $0.009; bật thinking thì cao hơn |
| DeepSeek Flash qua Synthetic | Nằm trong quota tuần của gói Long đang trả |
| Qwen4 trên DeepInfra | khoảng $0.006, nếu giá đúng là vào và ra theo thứ tự |
| Qwen4 tự host | Gần như 0 cho mỗi brand, nhưng cần máy đủ RAM; VPS Contabo thường không có GPU nên tốc độ chạy CPU chưa biết, cần đo |

Chi phí token đã nhỏ, nên đổi model tiết kiệm ít. Phần đáng kể là web search: Claude tính $10 cho 1.000 lượt, còn SearXNG tự host thì miễn phí nhưng phụ thuộc các công cụ tìm kiếm mà nó gọi tới.

**Hermes Agent là gì và đặt ở đâu.** [Hermes Agent](https://hermes-agent.nousresearch.com/docs) của Nous Research (MIT) là agent kiểu trợ lý cá nhân: chạy CLI hoặc qua Telegram, Slack, có cron, hơn 40 công cụ (web search, browser, terminal), subagent, dùng được endpoint riêng như vLLM hay Ollama, và tự tạo, tự sửa skill cùng bộ nhớ qua các lần chạy.

- **Nên dùng cho:** nhận lệnh từ Long qua Telegram (“research brand X”), gọi script pipeline, báo kết quả; lịch kiểm lại hàng tuần bằng cron; chạy bước agent web search khi thiếu offer.
- **Không nên dùng cho:** chính pipeline batch. Skill và bộ nhớ tự thay đổi làm mỗi lần chạy khác nhau, khó test, khó áp giới hạn 10 giây mỗi site. Các bước cố định nên là một job TypeScript có queue trong coupon-aggregator; Hermes chỉ gọi job đó.

**Rủi ro**

- Agent có browser và terminal trên VPS mà đọc trang coupon lạ thì dễ bị prompt injection. Chạy Hermes trong backend Docker, không để key hay mật khẩu trong môi trường đó.
- Qwen4 mới ra 2 tuần; các nguồn mình đọc không có số đo tool calling độc lập.
- DeepSeek Flash bật thinking mặc định; quên tắt thì token ra tăng nhiều.
- Model có thể bịa code; bước xác minh trên site brand và giỏ hàng vẫn là lớp chặn cuối.
- Chính sách lưu dữ liệu khác nhau theo nhà cung cấp; DeepInfra ghi zero data retention, các bên khác cần kiểm.

**Cách so sánh khi Long có key:** lấy 20 brand đã qua review làm bộ chuẩn, chạy cùng prompt và schema trên Haiku 5.5, DeepSeek Flash và Qwen4, đo tỉ lệ JSON đúng schema, tỉ lệ code khớp chính xác, độ đúng category và chi phí thật.

# Phần chung

## Hạ tầng chung

| Thành phần | Đề xuất |
| --- | --- |
| Ngôn ngữ, runtime | TypeScript trên Node 22 LTS, cùng repo coupon-aggregator (thư mục `research/`) hoặc package riêng trong monorepo |
| Container trên Dokploy | `web` (Next), `research-worker` (BullMQ worker, image có Playwright), `redis` |
| Gọi LLM | Vercel AI SDK làm lớp chung, để đổi giữa Claude và model mở mà không sửa code các bước |
| Bí mật | API key để trong biến môi trường của Dokploy và file `.env` trên máy, không đưa vào repo hay chat |
| Kiểm thử | Vitest cho luật và chấm điểm; bộ fixture HTML đã lưu của vài brand để test extractor không cần mạng |

Các lựa chọn trên là đề xuất. Mình chưa đối chiếu với package.json của repo, nên nếu repo đã dùng thư viện khác cho cùng việc (ví dụ queue hay HTTP client) thì nên giữ thư viện đang có.

## Ước tính thời gian làm bằng vibe coding

Đây là ước tính, chưa đo. Đơn vị là ngày làm việc tập trung của Long, gồm cả thời gian viết spec, review và chạy thử. Giả định cách làm hiện tại: Claude Code lập kế hoạch và review, Codex và Synthetic (DeepSeek Flash) viết code, test viết trước, tối đa 2 cụm việc chạy song song, và 1–2 ngày mỗi tuần chạy chậm hơn trên Synthetic khi hết hạn mức Claude Pro và Codex.

**Phần 1: bản cơ bản, có người duyệt**

| Gói việc | Ngày |
| --- | --- |
| Xuất enum từ repo, bảng staging `research_runs`, type zod chung | 0.5–1 |
| Bước 1: resolve link, parser theo network, test | 0.5–1 |
| Bước 2: tên, about, logo (meta.json, JSON-LD, OpenGraph, logo API) | 1–1.5 |
| Bước 3: luật market, brand\_type và LLM chọn categories | 0.5–1 |
| Bước 4: offer từ site brand, API Awin và Impact, newsletter | 1.5–3 |
| Site không phải Shopify và extractor chung (Playwright, bắt XHR) | 1.5–3 |
| Fallback tìm web khi thiếu offer | 0.5–1 |
| Màn hình review trong admin, import và xuất CSV | 1.5–2.5 |
| Chạy thử trên 20 brand thật, sửa lỗi trích xuất | 1–2 |
| **Tổng phần 1** | **8.5–16 ngày, khoảng 2–4 tuần** |

Nếu cần dùng sớm, có thể làm bản rút gọn 5–7 ngày: chỉ brand Shopify, bỏ newsletter và extractor chung, giữ màn hình review.

**Phần 2: tự động 99–100%**

| Gói việc | Ngày |
| --- | --- |
| Bài thử A: thử giỏ trên 20 brand bằng script và agent trong Chrome | 1–2 |
| Hàng đợi và worker trên Dokploy (BullMQ, Redis, image Playwright) | 1–2 |
| Xác minh tầng 1: cart API Shopify, link discount, WooCommerce | 2–4 |
| Xác minh tầng 2: prompt và lệnh chạy lô `claude --chrome`, nhập kết quả | 1–2 |
| Crawl Tenereteam và HotDeals: parser, tìm trang store, giới hạn tốc độ, cache, tự tắt | 2–3 |
| Gộp, chấm điểm, tự đăng, thêm trường `sources` vào schema | 1.5–2.5 |
| Đổi sang model mở và bài thử C so sánh model | 1–2 |
| Metrics, Bull Board, lưu screenshot lên R2 | 1–1.5 |
| Chạy 100 rồi 470 brand, chỉnh trọng số và ngưỡng, sửa lỗi | 3–5 |
| **Tổng phần 2** | **13.5–24 ngày, khoảng 3–5 tuần** |

**Cả tính năng:** 22–40 ngày làm việc, khoảng 5–9 tuần. Bài thử A có thể chạy song song với phần 1, nên lịch thực tế có thể ngắn hơn vài ngày.

**Điều khiến thời gian lệch về đầu thấp hay đầu cao**

- **Kết quả bài thử A:** nếu cart API áp code được cho phần lớn brand Shopify, tầng 1 rơi vào đầu thấp. Nếu bị chặn nhiều, tầng 2 phải gánh nhiều hơn, phần 2 lệch về đầu cao và mức 99% có thể không đạt.
- **Cấu trúc repo:** nếu repo đã có sẵn trang admin, bảng tạm và cách định nghĩa enum rõ ràng, phần 1 nhanh hơn.
- **Độ chính xác trích xuất trên site thật:** sửa extractor cho các site lạ thường tốn nhiều thời gian nhất, và chỉ biết sau khi chạy trên brand thật.
- **Số vòng review:** mỗi cụm việc thường cần 1–3 vòng Claude Code review. Tuần nào hết hạn mức sớm thì chậm hơn.
- **HTML coupon site thay đổi:** parser Tenereteam và HotDeals cần sửa mỗi khi họ đổi giao diện, đây là chi phí bảo trì lâu dài chứ không chỉ một lần.

## Giới hạn pháp lý và ToS

Rủi ro lớn nhất không phải bị chặn IP mà là vi phạm điều khoản của coupon site và của chương trình affiliate. Mình không phải luật sư, đây là những điểm đọc được từ nguồn.

- **Coupon site:** ví dụ [ToS của CouponFollow](https://couponfollow.com/docs/terms-of-use) ghi site chỉ dùng cho mục đích cá nhân, phi thương mại, cấm “systematic retrieval of data” và cấm tự động hóa thao tác. Chi tiết từng site nằm ở phần Rủi ro khi crawl coupon site đối thủ. Cách an toàn hơn: dùng web search để biết có code ứng viên nào, rồi chỉ đăng code đã tự xác minh trên site brand, với tiêu đề tự viết.
- **Chương trình affiliate:** nhiều chương trình chỉ cho đăng code mà brand cấp cho affiliate. Đăng code lấy từ nơi khác có thể bị từ chối hoa hồng hoặc bị loại khỏi chương trình. Pipeline nên lưu `source` cho mỗi offer để Long lọc theo điều khoản của từng brand.
- **Site brand:** đọc robots.txt, giới hạn khoảng 1 request mỗi giây cho mỗi domain, dùng User-Agent có tên bot cố định. Thử code bằng giỏ hàng không tạo đơn nên không ảnh hưởng tới shop, nhưng nên làm thưa (ví dụ mỗi code 1 lần mỗi tuần).
- **Logo:** Brandfetch không cho tải về hay lưu ảnh; logo.dev bản miễn phí bắt buộc ghi nguồn.
- **Click thật:** follow link Impact hay Awin ghi một click vào báo cáo của Long. Chạy nhiều lần làm sai tỉ lệ chuyển đổi, nên chỉ resolve một lần và cache.

## Điểm vướng kỹ thuật cần giải quyết trước khi build

Bốn điểm chặn build đều xoay quanh một việc chưa ai đo: xác minh code bằng giỏ hàng có chạy được trên đa số brand không. Nếu không, quy tắc “chỉ đăng khi có bằng chứng lớp 1” sẽ cho ra quá ít offer, và cả thiết kế phải đổi. Đề xuất làm 3 bài thử nhỏ (mục cuối) trước khi viết pipeline đầy đủ.

Điểm vướng theo phần: phần 1 cần giải quyết điểm 1, 6–9, 12, 14–16 và 20. Phần 2 cần thêm điểm 2–5, 10, 11, 13 và 17–19. Điểm 21 áp dụng cho cả tài liệu.

### Mức 1: chặn build

| # | Điểm vướng | Vì sao | Cách xử lý đề xuất |
| --- | --- | --- | --- |
| 1 | Enum chưa đối chiếu schema Drizzle | market, brand\_type, kind, discount\_type và 43 category đều lấy từ file CSV đoán. Chưa biết repo dùng UK hay GB, có market EU không (Natulim bán bằng EUR), có `other` không | Viết script trong repo xuất `pgEnum` và bảng categories ra `enums.json`; thêm bảng tiền tệ sang market; quyết cách xử lý brand thuộc market chưa hỗ trợ (bỏ qua hay đưa vào review) |
| 2 | Xác minh bằng giỏ hàng chưa được chứng minh | Mình chưa thử giỏ lần nào. Changelog của Shopify không mô tả field trả về. Nhiều giảm giá chỉ áp ở checkout (automatic discount, Shopify Functions), code “first order” cần email hoặc tài khoản mới, giỏ phụ thuộc vùng (Shopify Markets), và /cart có thể bị chặn bot | Bài thử A bên dưới. Tách trạng thái xác minh thành 4 loại: `cart_ok`, `cart_failed`, `brand_display`, `unverifiable` (cần đăng nhập, chỉ áp ở checkout, khách mới) |
| 3 | Quy tắc đăng phụ thuộc vào điểm 2 | Offer chỉ có lớp 2 tối đa 0.4, cần giỏ hàng mới lên được. Nếu giỏ hàng chỉ xác minh được 30% code, thử nghiệm 2 brand đã cho thấy mỗi brand chỉ còn 2 offer đạt chuẩn | Quyết trước chính sách cho `unverifiable`: giữ ở review, hay đăng kèm nhãn “chưa xác minh” khi có từ 2 nguồn và còn mới. Chốt sau bài thử A |
| 4 | Tài liệu có hai cách tính điểm | Mục Đối chiếu và gộp offer và bảng thử nghiệm dùng cách một lớp; mục Thiết kế kết hợp dùng cách hai lớp. Mục Khi site không phải Shopify còn có thang confidence thứ ba cho trường brand | Gộp vào một module `scoring.ts` duy nhất, tách điểm trường brand và điểm offer; ghi số trong config để chỉnh sau review |

### Mức 2: cao

| # | Điểm vướng | Vì sao | Cách xử lý đề xuất |
| --- | --- | --- | --- |
| 5 | Chặn bot và IP datacenter | Crawler chạy trên VPS Contabo dùng IP datacenter, dễ bị Cloudflare hoặc bot protection của Shopify chặn, cả trên site brand lẫn Tenereteam, HotDeals. Trong lần research, SimplyCodes và một số trang HotDeals đã từ chối request thường | Mỗi domain 1 luồng, dùng Playwright với context lưu cookie; gặp trang kiểm tra bot thì dừng và ghi `blocked`, không dùng proxy xoay vòng hay giải captcha. Đo tỉ lệ bị chặn trong bài thử A |
| 6 | LLM bịa code hoặc đọc sai mức giảm | LLM có thể đọc “Up to 70%” thành 70% cố định, nhầm hạn giao hàng thành offer (như dòng “Order by 20 Dec” của Oxford), hoặc bịa code | Bắt output kèm đoạn trích nguồn; code chỉ được nhận khi chuỗi code xuất hiện nguyên văn trong text đã tải (kiểm bằng code, không nhờ LLM); prompt có ví dụ loại trừ |
| 7 | JSON sai schema khi dùng DeepSeek Flash hoặc Qwen4 qua API | JSON mode chỉ bảo đảm JSON hợp lệ, không bảo đảm đúng schema và enum. Chưa có số đo tool calling độc lập cho Qwen4 | Zod validate, gửi lại lỗi tối đa 2 lần, rồi vào review; dùng guided decoding khi tự host; đo tỉ lệ sai trong bài thử C |
| 8 | Prompt injection từ trang đọc về | Coupon site và site brand là nội dung người ngoài viết. Nếu bước agent (Hermes) có browser và terminal, một trang có thể chỉ dẫn nó làm việc khác | Bước trích chỉ trả JSON, không có tool; agent chạy trong Docker không có key, không có quyền ghi DB, chỉ trả ứng viên về queue |
| 9 | ends, min\_order, exclusive khó xác định | Phần lớn nguồn không ghi ngày hết hạn hay đơn tối thiểu; “exclusive” trên coupon site là exclusive của họ, không phải của Long | ends cho phép rỗng, thêm `last_verified_at` và lịch kiểm lại; min\_order thử bằng giỏ hàng trên và dưới ngưỡng khi có số trong text; exclusive chỉ true khi code đến từ tài khoản của Long |
| 10 | Tìm đúng trang store trên coupon site | Đoán slug dễ trượt (HotDeals không có trang ở URL đoán cho Mahjong Studios), dễ lẫn brand trùng tên | Bắt buộc trang phải chứa đúng domain brand; lưu bảng ánh xạ (brand, site, URL); cho Long sửa tay trong admin |

### Mức 3: trung bình

| # | Điểm vướng | Cách xử lý đề xuất |
| --- | --- | --- |
| 11 | Tốc độ và bộ nhớ khi chạy hàng trăm brand: Playwright mất 3–10 giây mỗi trang và vài trăm MB RAM mỗi trình duyệt | Queue (pg-boss hoặc BullMQ), tối đa 3–4 trình duyệt cùng lúc, giới hạn theo domain, chỉ render khi HTTP thường không đủ. Ước tính 470 brand × 6 trang × 8 giây với 4 luồng là khoảng 1,5–2 giờ, chưa đo |
| 12 | Market sai do vùng của crawler: Shopify Markets hiện tiền theo IP người xem; JOCO Cups báo AUD trên storefront USA | Lấy tiền tệ mặc định từ meta.json thay vì giá hiển thị; ghi cả hai; mâu thuẫn thì vào review |
| 13 | Gom offer trùng: code khác hoa thường, deal không code mô tả khác nhau, code theo vùng | Khóa code viết hoa; deal gom theo (discount\_type, value, phạm vi) và cho review gộp tay; lưu vùng của code |
| 14 | Nhận diện nền tảng cho site headless, SPA: Helix chạy Next.js, không có products.json | Extractor chung đọc `__NEXT_DATA__` và JSON qua XHR; confidence thấp hơn cho brand\_type và categories |
| 15 | Logo dự phòng: og:image có thể là ảnh sản phẩm; Brandfetch chỉ cho hotlink, không cho lưu; logo.dev bản miễn phí bắt ghi nguồn | Luật nhận logo theo tên file, tỉ lệ khung, kích thước; lưu URL thay vì tải về; chọn một dịch vụ dự phòng |
| 16 | Resolve link qua click thật: link Impact, Awin đếm click; một số link chuyển hướng bằng JavaScript | Đọc tham số trước, chỉ follow một lần và cache; JS redirect thì Playwright một lần |
| 17 | Nguồn newsletter cần hộp thư riêng và đăng ký hàng trăm brand | Để tùy chọn; đăng ký tay cho brand quan trọng; parse email bằng extractor chung |

### Mức 4: thấp

| # | Điểm vướng | Cách xử lý đề xuất |
| --- | --- | --- |
| 18 | Hermes Agent tự sửa skill và bộ nhớ nên khó tái hiện | Chỉ dùng cho giao diện và bước fallback; cố định phiên bản; pipeline chính là job TypeScript |
| 19 | Thiếu đo lường | Ghi cho mỗi lần chạy: tỉ lệ brand đủ 3 offer, tỉ lệ xác minh giỏ, tỉ lệ bị chặn, tỉ lệ JSON sai, chi phí token |
| 20 | Schema output thiếu trường mới | Thêm `sources[]` có `layer`, `verified_by`, `verification_status`, `last_verified_at` vào schema Zod |
| 21 | Một số mục cũ chưa cập nhật theo hướng mới | Bảng So sánh phương án chưa tính coupon site và model mở; sơ đồ pipeline chưa vẽ hai lớp; Bước 4 vẫn nói tới Impact và Awin dù Long không muốn gắn với network. Cập nhật khi chốt thiết kế |

### Giả định chưa kiểm chứng

- Tên field Shopify trả về khi áp code qua `/cart/update.js`.
- Endpoint áp coupon của WooCommerce Store API.
- Định dạng link của GoAffPro (`?ref=`).
- Toàn bộ con số chi phí và thời gian chạy.
- Trọng số điểm tin cậy và ngưỡng 0.6.
- VPS Contabo của Long không có GPU, và Qwen4 chạy CPU đủ nhanh hay không.
- Khả năng tool calling của Qwen4.
- Cấu trúc HTML của Tenereteam và HotDeals giữ ổn định.

### Ba bài thử nên làm trước

1. **A. Xác minh giỏ hàng (quan trọng nhất):** 20 brand Shopify từ CSV, mỗi brand 2–3 code đã biết. Đo tỉ lệ thêm vào giỏ thành công, tỉ lệ đọc được kết quả áp code, tỉ lệ bị chặn bot từ IP VPS. Kết quả này quyết định điểm 2 và 3.
2. **B. Enum:** xuất enum thật từ repo, so với file CSV, sửa bảng map.
3. **C. Trích offer:** 20 brand đã duyệt tay làm bộ chuẩn, chạy extractor với Haiku 5.5, DeepSeek Flash và Qwen4 bằng script Long tự chạy với key trong biến môi trường; đo JSON đúng schema, code khớp, category đúng, chi phí.

## Những điểm Long cần xác nhận

- [ ] Đối chiếu enum market, brand\_type, kind, discount\_type với schema Drizzle trong repo (đặc biệt UK hay GB).
- [ ] Xác nhận danh sách 43 category phẳng là bản sẽ dùng trong DB.
- [ ] Chọn nguồn logo dự phòng: logo.dev ($33/tháng hoặc miễn phí có ghi nguồn) hay Brandfetch (miễn phí, chỉ hotlink).
- [ ] Quyết định có dùng coupon site làm nguồn code ứng viên không, sau khi đọc điều khoản các chương trình affiliate chính.
- [ ] Quyết định có lập hộp thư riêng để đăng ký newsletter lấy code chào mừng không.
- [ ] Cấp API key Impact và Awin nếu muốn lấy code exclusive tự động.
- [ ] Chọn model: Haiku 5.5 cho phân loại và trích offer, Sonnet 5.5 cho agent web search là mức mình đề xuất.
- [ ] Theo dõi tỉ lệ brand cần tới lớp 2 sau lượt chạy đầu, và hỏi luật sư nếu crawl Tenereteam, HotDeals ở quy mô lớn.
- [ ] Chọn danh sách coupon site chính thức; hiện chỉ Tenereteam và HotDeals đọc được tự động.

## Nguồn

- [Bảng giá Claude API](https://platform.claude.com/docs/en/about-claude/pricing.md)
- [Shopify: discount trên /cart/update.js](https://shopify.dev/changelog/cart-ajax-api-discounts-support-on-cartupdatejs)
- [Awin Publisher Promotions API](https://help.awin.com/apidocs/promotions)
- [Awin: ShareASale chuyển sang Awin](https://www.awin.com/us/news-and-events/awin-news/shareasale-to-awin-upgrade)
- [Impact: danh sách promo code cho publisher](https://integrations.impact.com/impact-publisher/reference/retrieve-a-list-of-promo-codes)
- [Impact: PromoCode object](https://integrations.impact.com/impact-publisher/reference/promo-code-object)
- [UpPromote Public API](https://aff-api.uppromote.com/docs/v2)
- [GoAffPro: coupons explained](https://docs.goaffpro.com/coupons-explained)
- [Brandfetch so với logo.dev](https://docs.brandfetch.com/comparisons/logo-dev.md)
- [logo.dev pricing](https://www.logo.dev/pricing)
- [CouponFollow Terms of Use](https://couponfollow.com/docs/terms-of-use)
- [Kiyo Matcha](https://kiyomatcha.com), [Oxford Homeware](https://oxfordhomeware.co.uk) (trang chủ và meta.json), [JOCO Cups USA](https://jococups.com) (trang chủ và Store API)
  - [WooCommerce Store API: Products](https://developer.woocommerce.com/docs/apis/store-api/resources-endpoints/products/)
- [SimplyCodes: Mahjong Studios](https://simplycodes.com/store/mahjongstudios.com), [SimplyCodes Terms of Use](https://simplycodes.com/terms), [SimplyCodes robots.txt](https://simplycodes.com/robots.txt)
- [Tenereteam: Helix Sleep](https://helix-sleep.tenereteam.com/coupons), [Tenereteam: Mahjong Studios](https://mahjong-studios.tenereteam.com/coupons), [Tenereteam Terms](https://www.tenereteam.com/terms-page), [Tenereteam robots.txt](https://helix-sleep.tenereteam.com/robots.txt)
- [HotDeals: Bosca](https://www.hotdeals.com/coupons/bosca-promo-codes), [HotDeals: Helix Sleep](https://www.hotdeals.com/coupons/helix-sleep-promo-codes), [HotDeals robots.txt](https://www.hotdeals.com/robots.txt)
- [Mahjong Studios](https://mahjongstudios.com), [Helix Sleep](https://helixsleep.com) (trang chủ)
- [HotDeals Terms of Service](https://www.hotdeals.com/terms-of-service/), [WorthEPenny Terms of Use](https://www.worthepenny.com/pages/terms-of-use.html)
- [Qwen4-35B-A3B release notes](https://ai-tldr.dev/releases/qwen-qwen4-35b-a3b/index.md), [MarkTechPost về Qwen4-35B-A3B](https://www.marktechpost.com/2026/12/04/alibaba-qwen4-35b-a3b-open-weight-moe-1m-context/)
- [DeepSeek-V4.1-Flash-1214 trên DeepInfra](https://deepinfra.com/deepseek-ai/DeepSeek-V4.1-Flash-1214), [DeepSeek news](https://api-docs.deepseek.com/news/news261214.md)
- [Hermes Agent README](https://raw.githubusercontent.com/NousResearch/hermes-agent/v0.23.2/README.md), [Hermes Agent docs](https://hermes-agent.nousresearch.com/docs/llms.txt)
