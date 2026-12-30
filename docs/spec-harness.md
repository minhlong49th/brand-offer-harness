# Spec triển khai harness research brand và offer

26 thg 12, 2026 · @Long
> **Bản chép ngày 30/12/2026 từ spec trên claude.ai, viết ngày 26/12/2026.** Code đã làm theo spec này cho C0 đến C9 và C11. Các chỗ code khác spec, và các phần thêm sau ngày 26/12, liệt kê ở [README.md](README.md) trong thư mục này.


## 1. Tổng quan

Spec này dùng để Claude Code lập kế hoạch và Codex hoặc model trên Synthetic viết code theo từng cụm việc. Nó dựa trên [tài liệu harness](https://claude.ai/artifact/5uxFdD6EzxfSwGUxmFZwbh) (kế hoạch C0–C10, bảng 20 bước) và skill brand-offer-research đã có.

### Mục tiêu

- **Đầu vào:** danh sách affiliate link, mỗi dòng một link.
- **Đầu ra cho mỗi brand:** brand, market, domain, logo, about, brand\_type, categories, affiliate\_link và ít nhất 3 offer (kind, code, target\_url, discount\_type, value, min\_order, title, ends, exclusive).
- **File xuất:** `offers.csv` đúng định dạng import hiện có của coupon-aggregator, `brands.json` có bằng chứng cho từng giá trị, `review.md` (và hàng duyệt trong NocoDB) cho phần chưa chắc.
- **Khối lượng:** khoảng 1000 brand mỗi tháng, tức khoảng 33 brand mỗi ngày.

### Phạm vi

- Harness chỉ tìm deal và coupon **công khai**: trên site brand, trong giỏ hàng, và ở lớp gợi ý (Tenereteam, HotDeals).
- **Không** gọi API của network. Code độc quyền do brand cấp riêng thì Long tự nhập vào bảng `exclusive_codes`.
- Harness không đăng gì lên coupon-aggregator. Nó xuất file để Long import.

### Quyết định đã chốt

| Quyết định | Nội dung |
| --- | --- |
| Kiến trúc | Giải pháp D: workflow riêng viết bằng TypeScript, code điều khiển các bước, model chỉ trích xuất và phân loại |
| Lên lịch | n8n trên VPS đẩy brand vào hàng đợi |
| Model | Gọi qua API tương thích OpenAI, đổi nhà cung cấp bằng cấu hình (Synthetic, DeepInfra, Anthropic) |
| Coupon site | Chỉ Tenereteam và HotDeals, ở lớp gợi ý, không quyết định việc đăng |
| Code độc quyền | Long tự nhập, harness ghi `exclusive=true` và bỏ qua thử giỏ |

### Bước tìm thêm offer

Long đã chốt (26/12/2026): bắt đầu với chế độ bounded. Sau đợt chạy thử C10, nếu tỉ lệ brand đủ 3 offer còn thấp, bật long\_prompt chỉ cho các brand vẫn thiếu và đo chi phí thật. Spec để bước “tìm thêm khi chưa đủ 3 offer” có hai chế độ trong cấu hình: `bounded` (mặc định, agent tìm web có giới hạn) và `long_prompt` (dùng prompt của Long đã sửa ra JSON). Đổi chế độ không phải sửa code.

### Ba giai đoạn

| Giai đoạn | Cụm | Kết quả | Ước tính |
| --- | --- | --- | --- |
| 1. Dùng được | C0–C4 | CLI chạy theo lô, xuất CSV và review, chưa thử giỏ | 6–8 ngày |
| 2. Tự xác minh | C5, C8 | Thử code trong giỏ bằng script, hàng đợi chạy nền | 3–6 ngày |
| 3. Tự động cao | C6, C7, C9, C10, C11 | Lớp gợi ý, chấm điểm để tự đăng, eval, chạy thử 50 brand | 6.5–9.5 ngày |

Các con số là ước tính cho vibe coding, chưa đo.

## 2. Kiến trúc và biểu đồ

### Các thành phần

Code điều khiển mọi bước. Model chỉ được gọi ở 3 chỗ cố định (about, categories, trích offer) và ở một agent loop có giới hạn khi brand chưa đủ 3 offer.

```mermaid
flowchart LR
  subgraph IN[Đầu vào]
    L[NocoDB: brand_inputs hoặc links.txt] --> N8N[n8n: lên lịch hằng ngày]
    EX[(NocoDB: exclusive_codes)]
  end
  N8N -->|POST /jobs| API[harness API / CLI]
  API --> Q[(Redis + BullMQ)]
  subgraph W[Worker]
    Q --> P1[brand: resolve, probe, info]
    P1 --> P2[offer: thu thập, trích, lọc]
    P2 --> P3[verify: thử giỏ]
    P3 --> P4[score, title, validate]
  end
  P1 & P2 & P3 & P4 --> DB[(Postgres)]
  GW[Model gateway: API tương thích OpenAI] --- P1
  GW --- P2
  EX --> P2
  P4 --> OUT[Xuất offers.csv, brands.json, review.md]
  P4 --> RV[(NocoDB: review)]
  P3 -.->|site lạ, bị chặn| BA[Hàng agent trình duyệt trên máy Long]
```

### Luồng cho một brand

```mermaid
flowchart TD
  A[affiliate link] --> B[resolve_link: đọc tham số, không mở link]
  B --> C[probe: nền tảng, tiền tệ, vendor, JSON-LD]
  C --> D[luật: market, brand_type]
  C --> E[tên, logo từ meta]
  C --> F[model: about, categories]
  C --> G[thu thập trang offer]
  G --> H{trang đổi so với lần trước?}
  H -->|không| R[dùng lại offer cũ]
  H -->|có| I[regex lọc đoạn liên quan]
  I --> J[model: trích offer JSON]
  K[code độc quyền Long nhập] --> M
  J --> M[gộp, khử trùng]
  M --> N{đủ 3 offer?}
  N -->|không| O[lớp gợi ý + agent tìm thêm]
  O --> M2[lọc: mở lại trang nguồn]
  M2 --> M
  N -->|có| T[thử code trong giỏ]
  T --> S[chấm điểm]
  S -->|>= 0.6| PUB[offers.csv]
  S -->|< 0.6| REV[review.md]
  R --> T
```

### Trạng thái của một code

```mermaid
stateDiagram-v2
  [*] --> candidate
  candidate --> user_provided: Long nhập
  candidate --> brand_display: hiện nguyên văn trên site brand
  candidate --> hint_only: chỉ thấy ở coupon site
  hint_only --> dropped: trang nguồn không còn code hoặc ghi hết hạn
  brand_display --> cart_ok: thử giỏ có giảm giá
  hint_only --> cart_ok: thử giỏ có giảm giá
  brand_display --> cart_failed: thử giỏ báo lỗi
  hint_only --> cart_failed
  brand_display --> unverifiable: không thử được
  hint_only --> unverifiable
  user_provided --> publish
  cart_ok --> publish
  brand_display --> publish: giai đoạn 1, chưa thử giỏ
  cart_failed --> review
  unverifiable --> review
  hint_only --> review
```

Ở giai đoạn 1 chưa có thử giỏ, nên `brand_display` được đăng thẳng. Từ giai đoạn 2, `brand_display` vẫn đi qua thử giỏ nếu thử được.

## 3. Tech stack

| Lớp | Chọn | Lý do |
| --- | --- | --- |
| Ngôn ngữ | TypeScript trên Node 22, pnpm | Cùng ngôn ngữ với coupon-aggregator, dễ chuyển code sang sau này |
| Kiểm dữ liệu | Zod | Một schema dùng cho đầu ra của model, DB và CSV |
| HTTP | `undici` (fetch có sẵn của Node) với cookie jar `tough-cookie` | Nhẹ, đủ cho JSON endpoint và cart API |
| Đọc HTML | `cheerio` | Đọc meta, JSON-LD, thanh thông báo |
| Lấy nội dung chính | `@mozilla/readability` + `linkedom` | Rút gọn trang sale và trang chính sách trước khi gửi model |
| Trình duyệt headless | Playwright (Chromium) | Trang render bằng JS và thử giỏ trên site không có API |
| Gọi model | Vercel AI SDK (`ai`) với `@ai-sdk/openai-compatible` | Đổi nhà cung cấp bằng biến môi trường, có `generateObject` theo schema Zod |
| Hàng đợi | BullMQ + Redis 7 | Thử lại, giới hạn tốc độ theo domain, chạy song song có kiểm soát |
| CSDL | Postgres 16 + Drizzle ORM | Giống repo coupon-aggregator |
| Duyệt | NocoDB nối thẳng vào Postgres | Long đã dùng NocoDB |
| Lên lịch | n8n (đã có trên VPS) | Gọi `POST /jobs` theo lịch |
| API nhỏ | Hono | Nhận job từ n8n, trả trạng thái |
| Log | pino, ghi JSON | Đọc được trong Dokploy, đếm chi phí theo brand |
| Test | Vitest + fixtures HTML lưu sẵn | Chạy không cần mạng |
| Triển khai | Docker image trên Dokploy (Contabo VPS) | Hạ tầng Long đang dùng |
| Agent trình duyệt thật | `claude --chrome` trên máy Long | Chỉ cho phần nhỏ code site lạ hoặc bị chặn |

Model mặc định cho các lần gọi một lần là một model nhỏ, rẻ (ví dụ Haiku, DeepSeek Flash hoặc Qwen4 qua Synthetic). Long đã chốt DeepSeek V4.1 Flash qua Synthetic làm mặc định (26/12/2026); model vẫn đọc từ biến môi trường, không ghi cứng trong code.

MCP server (C11) dùng `@modelcontextprotocol/sdk`, chạy stdio cho Claude Code và Streamable HTTP cho Hermes. Trình duyệt luôn đi qua interface `BrowserDriver` (mục 7, C5), engine mặc định là Playwright.

## 4. Cài đặt môi trường và cấu trúc repo

### Cần có

- Node 22 và pnpm 9 trên máy dev.
- Docker để chạy Postgres và Redis khi dev. Trên VPS thì dùng Postgres và Redis do Dokploy quản lý.
- Một key của nhà cung cấp model, đặt trong biến môi trường. Không dán key vào chat, issue hay file commit.

### Cấu trúc repo

```text
brand-offer-harness/
├─ config/
│  ├─ harness.yaml          # cấu hình chạy (xem dưới)
│  ├─ enums.json            # enum xuất từ coupon-aggregator
│  ├─ categories.csv        # 43 slug category
│  └─ blocklists.json       # domain affiliate, coupon site đang tắt
├─ prompts/
│  ├─ about.md
│  ├─ categories.md
│  ├─ extract-offers.md
│  └─ topup-search.md       # bounded hoặc bản sửa từ prompt của Long
├─ src/
│  ├─ cli.ts                # pnpm harness run|export|eval
│  ├─ api.ts                # Hono: POST /jobs, GET /runs/:id
│  ├─ mcp.ts                # MCP server (C11)
│  ├─ browser/              # driver.ts, playwright.ts, remote-cdp.ts
│  ├─ worker.ts             # BullMQ worker
│  ├─ pipeline/
│  │  ├─ run-brand.ts       # điều phối các bước cho một brand
│  │  ├─ resolve-link.ts
│  │  ├─ probe.ts
│  │  ├─ brand-info.ts
│  │  ├─ collect-pages.ts
│  │  ├─ extract-offers.ts
│  │  ├─ exclusive-codes.ts
│  │  ├─ hints/             # tenereteam.ts, hotdeals.ts (giai đoạn 3)
│  │  ├─ topup-agent.ts     # giai đoạn 3
│  │  ├─ filter.ts
│  │  ├─ verify/            # shopify.ts, woocommerce.ts, bigcommerce.ts, magento.ts, playwright.ts
│  │  ├─ score.ts
│  │  ├─ title.ts
│  │  └─ validate.ts
│  ├─ llm/gateway.ts        # một chỗ duy nhất gọi model
│  ├─ net/http.ts           # fetch có giới hạn tốc độ, cookie, timeout
│  ├─ db/schema.ts          # Drizzle
│  ├─ export/csv.ts, review.ts
│  └─ schema.ts             # Zod: Brand, Candidate, Offer
├─ eval/
│  ├─ gold/                 # 30 brand mẫu có đáp án (C0)
│  └─ fixtures/             # HTML, JSON lưu sẵn cho test
├─ test/
├─ docker-compose.dev.yml
├─ Dockerfile
└─ .env.example
```

### Biến môi trường

```bash
# .env.example — chỉ tên biến, không có giá trị thật
LLM_BASE_URL=https://api.synthetic.new/openai/v1   # hoặc nhà cung cấp khác
LLM_API_KEY=
LLM_MODEL_SMALL=                                   # DeepSeek V4.1 Flash trên Synthetic; cho about, categories, trích offer
LLM_MODEL_AGENT=                                   # DeepSeek V4.1 Flash trên Synthetic; cho agent tìm thêm
SEARCH_PROVIDER=                                   # brave (mặc định) | serper (dự phòng) | crawl4ai | exa | tavily | mcp
CRAWL4AI_API_KEY=                                  # khi fetch.provider hoặc SEARCH_PROVIDER là crawl4ai
SERPER_API_KEY=                                    # khi dùng serper làm dự phòng
SEARCH_MCP_URL=                                    # khi SEARCH_PROVIDER=mcp
SEARCH_API_KEY=
DATABASE_URL=postgres://harness:harness@localhost:5432/harness
REDIS_URL=redis://localhost:6379
API_TOKEN=                                         # n8n gửi kèm khi gọi POST /jobs
MCP_TOKEN=                                         # agent gửi kèm khi gọi MCP server qua HTTP
```

Địa chỉ `LLM_BASE_URL` ở trên chỉ là ví dụ. Cần lấy đúng địa chỉ từ trang tài liệu của nhà cung cấp.

### File cấu hình

```yaml
# config/harness.yaml
concurrency: 4                 # số brand chạy cùng lúc
per_domain_rps: 0.2            # tối đa 1 request mỗi 5 giây trên một domain (Manjeri trả 429 ở mức 2 giây)
http_timeout_ms: 15000
user_agent: "ProductInsightResearchBot/1.0"
min_offers: 3
max_offers: 8                  # tối đa offer xuất cho một brand
max_codes: 5                   # trong đó tối đa 5 offer kind=code
publish_threshold: 0.6
recheck_days: 7                # chạy lại brand sau bao nhiêu ngày
skip_if_unchanged: true        # bỏ gọi model nếu hash trang không đổi
llm:
  max_input_chars: 12000       # cắt đoạn gửi model
  max_calls_per_brand: 6
topup:
  mode: bounded                # bounded | long_prompt | off
  max_tool_calls: 6
  max_search_queries: 4
hints:
  tenereteam: { enabled: true, min_interval_s: 10 }
  hotdeals:   { enabled: true, min_interval_s: 10 }
  simplycodes: { enabled: false }
  worthepenny: { enabled: false }
verify:
  enabled: false               # bật ở giai đoạn 2
  playwright_fallback: true
  max_codes_per_brand: 5       # bằng max_codes
  localize: true               # POST /localization theo market trước khi thêm hàng (Shopify)
  clear_retry: { after_min: 10, max_tries: 3 }
```

### Chạy khi dev

```yaml
# docker-compose.dev.yml
services:
  postgres:
    image: postgres:16
    environment: { POSTGRES_USER: harness, POSTGRES_PASSWORD: harness, POSTGRES_DB: harness }
    ports: ["5432:5432"]
  redis:
    image: redis:7
    ports: ["6379:6379"]
```

```bash
pnpm install
pnpm exec playwright install chromium
docker compose -f docker-compose.dev.yml up -d
pnpm db:migrate
pnpm harness run --input links.txt --out out/      # chạy trực tiếp, không qua hàng đợi
pnpm harness export --run <run_id> --out out/      # xuất lại file từ DB
pnpm harness eval --gold eval/gold                 # chấm trên bộ brand mẫu
pnpm test
```

## 5. Dữ liệu

### Enum

Giá trị dưới đây lấy từ repo coupon-aggregator ngày 26/12/2026 (đọc code và migration, chưa đối chiếu DB thật). Repo không dùng `pgEnum`: mỗi enum là cột `text` với `enum:` của Drizzle và CHECK constraint.

| Trường | Giá trị trong DB | Giá trị ghi vào CSV import |
| --- | --- | --- |
| market | Bảng `markets`: `US` (USD), `UK` (GBP), `CA` (CAD), `AU` (AUD), `DE` (EUR, de-DE), `EU` (EUR, en-IE) | Mã market, ví dụ `US` |
| brand\_type | `dtc`, `saas` | `dtc` hoặc `saas` |
| kind | `code`, `deal` | `code` hoặc `deal` |
| discount\_type | `percent`, `amount`, `up_to_percent`, `free_shipping`, `free_trial`, `other` | Nhãn hiển thị: `% off`, `amount off`, `up to % off`, `free shipping`, `free trial`, `other` |
| categories | 43 category ở `drizzle/0018_category_list.sql`: 26 nhóm DTC, 17 nhóm SaaS | **Tên hiển thị**, ví dụ `Health & Wellness`, cách nhau bằng dấu gạch đứng. Category phải cùng nhóm với brand\_type |
| exclusive | boolean | `yes`, `no` hoặc trống. `yes` chỉ dùng cho kind=code |

`config/enums.json` và `config/categories.csv` (cột name, slug, group) ghi đúng các giá trị này. Harness dùng giá trị DB trong code và chỉ đổi sang nhãn hiển thị và tên category lúc xuất CSV. Bản đầy đủ, có đường dẫn file trong repo, nằm ở `coupon-aggregator-audit/repo-audit-2026-12-26.md` trong thư mục của kênh.

### Schema Zod (`src/schema.ts`)

```ts
import { z } from "zod";

export const Market = z.enum(["US", "UK", "CA", "AU", "DE", "EU"]);   // đọc từ config/enums.json khi khởi động
export const BrandType = z.enum(["dtc", "saas"]);
export const Kind = z.enum(["code", "deal"]);
export const DiscountType = z.enum(["percent", "amount", "up_to_percent", "free_shipping", "free_trial", "other"]);

export const Evidence = z.object({
  url: z.string().url(),
  quote: z.string().max(400),          // đoạn chữ nguyên văn trên trang
  fetched_at: z.string(),
});

export const Brand = z.object({
  brand: z.string(),
  domain: z.string(),                  // registrable domain, không www
  affiliate_link: z.string(),
  platform: z.enum(["shopify", "woocommerce", "bigcommerce", "magento", "other"]),
  currency: z.string().nullable(),
  market: Market.nullable(),
  brand_type: BrandType.nullable(),
  logo: z.string().url().nullable(),
  about: z.string().min(300).max(500).nullable(),   // chữ thường, câu đầu <= 155 ký tự
  categories: z.array(z.string()).min(1).max(2),   // slug trong code, đổi sang tên lúc xuất
  evidence: z.record(Evidence),
  notes: z.array(z.string()),
});

export const VerifyStatus = z.enum([
  "user_provided", "cart_ok", "brand_display",
  "cart_failed", "unverifiable", "hint_only", "coupons_disabled",
]);

export const Candidate = z.object({
  kind: Kind,
  code: z.string().nullable(),
  discount_type: DiscountType,
  value: z.number().nullable(),         // percent và up_to_percent: 0.01–100; amount: theo tiền tệ của market
  min_order: z.number().positive().nullable(),
  product: z.string().nullable(),       // sản phẩm hoặc collection khi offer không áp cho cả site
  first_order_only: z.boolean(),
  ends: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  target_url: z.string().url().nullable(),   // deal bắt buộc có; với code thì importer bỏ qua
  source: z.enum(["brand_site", "exclusive", "tenereteam", "hotdeals", "topup"]),
  evidence: Evidence,
  status: VerifyStatus,
});

export const Offer = Candidate.extend({
  title: z.string().max(60),
  exclusive: z.boolean(),
  score: z.number().min(0).max(1),
});
```

### Bảng Postgres (Drizzle)

| Bảng | Trường chính | Dùng để |
| --- | --- | --- |
| `runs` | id, started\_at, input\_count, status, cost\_usd | Mỗi lần chạy một lô |
| `brands` | domain (khóa), brand, platform, currency, market, brand\_type, logo, about, categories, evidence (jsonb), last\_run\_at | Một dòng mỗi brand, cập nhật mỗi lần chạy |
| `pages` | domain, url, kind (home, sale, shipping, policy), sha256, fetched\_at | Biết trang có đổi không để bỏ gọi model |
| `candidates` | run\_id, domain, các trường của Candidate | Mọi ứng viên, kể cả bị loại, để debug |
| `verifications` | candidate\_id, method, result, cart\_total\_before, cart\_total\_after, message, at | Kết quả thử giỏ |
| `offers` | domain, các trường của Offer, published (bool) | Offer cuối cùng |
| `llm_calls` | run\_id, domain, step, model, input\_tokens, output\_tokens, cost\_usd, ms | Đếm chi phí |
| `exclusive_codes` | domain, code, discount\_type, value, min\_order, ends, note, added\_by | Long nhập code độc quyền (xem ngay dưới) |
| `browser_jobs` | candidate\_id, domain, code, status, result, screenshot\_note | Hàng cho agent trình duyệt thật |

### Bảng code độc quyền

Long nhập vào bảng `exclusive_codes` qua NocoDB (NocoDB nối vào cùng Postgres). Quy tắc:

- `domain` ghi dạng `kiyomatcha.com`, không `www`, để khớp với bảng `brands`.
- Harness đọc bảng này mỗi lần chạy brand, tạo Candidate với `source=exclusive`, `status=user_provided`, `exclusive=true`.
- Code độc quyền không đi qua thử giỏ và luôn được xuất, trừ khi `ends` đã qua.
- Harness không bao giờ ghi vào bảng này.

### Định dạng `offers.csv`

18 cột theo `BULK_COLUMNS` của importer (`src/modules/offers/domain/bulk-parse.ts`):

```text
brand,market,brand_type,categories,domain,affiliate_link,logo,about,kind,code,target_url,discount_type,value,min_order,product,title,ends,exclusive
```

Quy tắc của importer mà `export/csv.ts` phải theo:

- UTF-8, ngăn cách bằng dấu phẩy, tối đa 500 dòng mỗi file. Lô lớn hơn thì tách thành `offers-001.csv`, `offers-002.csv` và giữ các dòng cùng brand trong cùng một file.
- `brand` và `market` bắt buộc. Brand mới cần `brand_type` và ít nhất một category. Các dòng cùng brand phải ghi giống hệt nhau phần brand, nếu không importer báo `Rows disagree on the Brand definition`.
- `categories` là tên hiển thị cách nhau bằng dấu gạch đứng, cùng nhóm DTC hoặc SaaS với `brand_type`.
- Dòng có bất kỳ ô offer nào thì cần `kind` và `discount_type`. `kind=code` cần `code`; `kind=deal` cần `target_url` và không có `code`.
- `value` để trống với `free shipping`, `free trial`, `other`. Percent từ 0.01 đến 100. `min_order` lớn hơn 0 hoặc để trống.
- `ends` dạng `YYYY-MM-DD`. Dòng đã quá hạn chỉ lưu được dạng draft, nên harness không xuất offer đã quá `ends`.
- `exclusive` là `yes` hoặc `no`, và `yes` chỉ cho code.
- `logo` ghi ở dòng đầu của mỗi brand, `about` ghi ở dòng đầu của mỗi cặp brand và market, các dòng sau để trống. Theo repo (đọc 26/12/2026): importer không lấy theo dòng đầu mà báo lỗi nếu các dòng có giá trị khác nhau, còn ô trống thì bỏ qua. About lưu theo Store (brand × market), nên mỗi market của cùng brand cần about riêng. Brand đã có logo, Store đã có about thì importer bỏ qua, nên để trống (Long xác nhận 26/12/2026). `logo` là URL ảnh gốc trên site brand; coupon-aggregator tự tải ảnh về, đổi sang webp 64/128/256 px và lưu lên R2, harness không tải hay xử lý ảnh (mục 11).

## 6. Giai đoạn 1: dùng được (C0–C4)

Kết quả của giai đoạn này: `pnpm harness run --input links.txt` chạy hết danh sách, mỗi brand ra brand info và các offer lấy từ site brand cộng code độc quyền, xuất `offers.csv` và `review.md`. Chưa thử giỏ.

### C0. Chuẩn bị (1–1.5 ngày)

Tiến độ C0 (26/12/2026): đã có `config/enums.json` và 30 file đáp án nháp trong thư mục `harness-c0` (21 US, 5 UK, 3 AU, 1 CA; 21 category). Importer nhận category theo tên, nên đáp án ghi tên. Offer trong bản nháp chép từ file 19/12 và chưa kiểm trên site. Còn lại: chạy `capture_fixtures.py` trên máy Long để quét 30 site và lưu 10 bộ fixture, rồi Long sửa `gold_review.csv`.

Kết quả quét 30 site (26/12/2026, máy Long): cả 30 đều là Shopify, không site nào chặn. Không code nào trong bản nháp hiện trên trang chủ; trang chủ chỉ có 4 code mới (SPRING10, DEC15, XMAS40, CANMAKEGIFT), hai code đầu có thể đã hết hạn. Vì vậy chỉ quét trang chủ không đủ để kiểm đáp án: code phải được kiểm bằng thử giỏ hoặc Long xác nhận. Bộ mẫu lấy từ UpPromote (app của Shopify) nên thiếu WooCommerce, Magento và BigCommerce; trước C5 nên thay khoảng 6 brand bằng brand không dùng Shopify từ tab Impact, Awin và Postaffiliatepro.

Tiến độ C1–C4 (26/12/2026): code đã lên repo riêng `minhlong49th/brand-offer-harness` (nhánh main, 67 test chạy qua, gồm migration chạy trên PGlite và một lần chạy lại dùng Postgres). Chưa chạy với model thật và site thật: còn chờ bước chạy `pnpm harness run gold` trên máy Long với key Synthetic, thử import `offers.csv` vào coupon-aggregator, và chạy C2 trên 10 bộ fixture (cần thêm meta.json).

1. Xuất enum thật từ repo coupon-aggregator, ghi vào `config/enums.json`. Có thể nhờ Claude Code đọc các `pgEnum` trong `src/db/schema` của repo rồi xuất JSON. Đã làm ngày 26/12/2026, kết quả ở mục 5.
2. Kiểm importer nhận category dạng slug hay tên. Nếu là tên, thêm bước đổi slug sang tên trong `export/csv.ts`.
3. Lập bộ 30 brand mẫu từ `productinsight-uppromote-100-brands.csv`: chọn 30 brand khác category, mỗi brand ghi đáp án bằng tay vào `eval/gold/<domain>.json` (market, brand\_type, categories, và các offer Long thấy đúng trên site vào ngày lập).
4. Lưu HTML và JSON của 10 brand trong bộ mẫu vào `eval/fixtures/` để test chạy không cần mạng.

**Xong khi:** có `enums.json` thật, 30 file đáp án, 10 bộ fixture.

### C1. Nền móng (1–1.5 ngày)

- Khởi tạo repo theo cấu trúc mục 4, Zod schema mục 5, Drizzle migration cho các bảng.
- `net/http.ts`: một hàm `get()` dùng chung cho mọi request ra ngoài, có timeout, giới hạn tốc độ theo domain, cookie jar riêng cho mỗi brand, và ghi log URL đã gọi.
- Loader cho `harness.yaml`, kiểm bằng Zod khi khởi động.

```ts
// src/net/http.ts (rút gọn)
import Bottleneck from "bottleneck";
import { CookieJar } from "tough-cookie";
const limiters = new Map<string, Bottleneck>();

function limiterFor(host: string, rps: number) {
  if (!limiters.has(host)) limiters.set(host, new Bottleneck({ minTime: 1000 / rps, maxConcurrent: 1 }));
  return limiters.get(host)!;
}

export async function get(url: string, opts: { jar?: CookieJar; accept?: string } = {}) {
  const u = new URL(url);
  assertAllowed(u);                       // chặn affiliate tracking domain, chặn IP nội bộ
  return limiterFor(u.host, cfg.per_domain_rps).schedule(async () => {
    const res = await fetch(u, {
      headers: { "user-agent": cfg.user_agent, accept: opts.accept ?? "*/*", ...(await cookieHeader(opts.jar, u)) },
      redirect: "follow",
      signal: AbortSignal.timeout(cfg.http_timeout_ms),
    });
    await storeCookies(opts.jar, u, res);
    log.info({ url: u.href, status: res.status }, "http");
    return res;
  });
}
```

`assertAllowed` có một danh sách domain theo dõi affiliate (awin1.com, shareasale.com, sjv.io, pxf.io, uppromote.com, goaffpro.com và các domain tương tự) và từ chối mọi request tới đó, để harness không bao giờ tạo click giả.

**Xong khi:** `pnpm test` chạy, migration tạo đủ bảng, một test gọi `get()` vào domain theo dõi thì bị từ chối.

### C2. Công cụ đọc site (2–3 ngày)

#### Bước 1. Lấy domain từ affiliate link (script, không mở link)

```ts
// src/pipeline/resolve-link.ts
export type Resolved = { domain: string; landing: string } | { needs_domain: true; network: string };

export function resolveLink(link: string): Resolved {
  const u = new URL(link.trim());
  const host = u.hostname.replace(/^www\./, "");
  const p = u.searchParams;

  // Awin: https://www.awin1.com/cread.php?awinmid=...&ued=<url đích>
  if (host.endsWith("awin1.com") && p.get("ued")) return fromUrl(p.get("ued")!);
  // ShareASale (nay thuộc Awin): ...&urllink=<url đích, có thể thiếu https://>
  if (host.endsWith("shareasale.com") && p.get("urllink")) return fromUrl(withScheme(p.get("urllink")!));
  // Impact và các shortlink khác: không đọc được đích nếu không mở link
  if (/(sjv\.io|pxf\.io|ojrq\.net|evyy\.net)$/.test(host)) return { needs_domain: true, network: "impact" };
  // UpPromote (sca_ref), GoAffPro (ref), link thẳng tới site brand
  return fromUrl(u.href);
}

function fromUrl(raw: string): Resolved {
  const u = new URL(raw);
  return { domain: registrable(u.hostname), landing: `${u.origin}/` };
}
```

`registrable()` dùng thư viện `tldts` để lấy domain gốc (ví dụ `shop.brand.co.uk` thành `brand.co.uk`). Link `needs_domain` đi thẳng vào review để Long điền domain, không chạy tiếp.

#### Bước 2. Nhận diện nền tảng và đọc dữ liệu có cấu trúc

```ts
// src/pipeline/probe.ts
export async function probe(domain: string, jar: CookieJar) {
  const base = `https://${domain}`;
  const home = await get(`${base}/`, { jar });
  const html = await home.text();
  const $ = cheerio.load(html);
  const jsonld = readJsonLd($);                       // mọi <script type="application/ld+json">

  // Shopify
  const meta = await tryJson(`${base}/meta.json`, jar);
  if (meta?.myshopify_domain) {
    const products = await tryJson(`${base}/products.json?limit=250`, jar);
    return { platform: "shopify", currency: meta.currency, name: meta.name,
             vendors: countVendors(products?.products ?? []), html, $, jsonld };
  }
  // WooCommerce
  const woo = await tryJson(`${base}/wp-json/wc/store/v1/products?per_page=20`, jar);
  if (Array.isArray(woo)) {
    return { platform: "woocommerce", currency: woo[0]?.prices?.currency_code ?? null,
             vendors: null, html, $, jsonld };
  }
  // Nhận diện qua HTML
  const platform = /cdn\d*\.bigcommerce\.com|stencil-utils/.test(html) ? "bigcommerce"
                 : /Magento_|mage\/cookies|requirejs-config/.test(html) ? "magento" : "other";
  return { platform, currency: currencyFromJsonLd(jsonld), vendors: null, html, $, jsonld };
}
```

#### Bước 3. market và brand\_type (luật cố định)

```ts
const CURRENCY_MARKET: Record<string, string> = { USD: "US", GBP: "UK", CAD: "CA", AUD: "AU" };

export function decideMarket(currency: string | null, p: Probe) {
  if (currency && CURRENCY_MARKET[currency]) return CURRENCY_MARKET[currency];
  if (currency === "EUR") {
    // DE (de-DE) khi site tiếng Đức hoặc domain .de; còn lại EU (en-IE)
    return p.lang?.startsWith("de") || p.domain.endsWith(".de") ? "DE" : "EU";
  }
  return null;                          // null: ghi chú, đưa vào review
}

export function decideBrandType(p: Probe): "dtc" | "saas" | null {
  const sellsProducts = p.platform !== "other" || p.jsonld.some(isProductLd);   // có giỏ hàng, sản phẩm vật lý
  const looksSaas = /\/(pricing|plans)\b/.test(p.navHrefs) &&
                    /(per month|\/mo\b|free trial|sign up|start free|billed (monthly|annually))/i.test(p.text);
  if (sellsProducts && !looksSaas) return "dtc";
  if (looksSaas && !sellsProducts) return "saas";
  return null;                          // không rõ: model quyết kèm lý do, hoặc đưa vào review
}
```

brand\_type trong repo là `dtc` hoặc `saas`, không phải `brand` hoặc `retailer` như bản trước đã đoán, nên luật đếm vendor của `probe_brand.py` không còn dùng. Brand bán hàng qua Shopify, WooCommerce, BigCommerce hoặc Magento gần như luôn là `dtc`. Market EUR được tách thành DE hoặc EU theo ngôn ngữ trang và đuôi domain; trường hợp không rõ đi vào review.

#### Bước 4. Tên và logo

Thứ tự ưu tiên cho tên: JSON-LD `Organization.name`, `og:site_name`, `meta.json` `name`, rồi `<title>` đã bỏ phần sau dấu `|` hoặc `-`. Cho logo: JSON-LD `logo`, `apple-touch-icon`, `link[rel=icon]` lớn nhất, rồi `og:image`. Mỗi giá trị lưu kèm URL và đoạn HTML làm bằng chứng.

Importer của coupon-aggregator chỉ nhận logo là PNG, JPEG hoặc WebP (kiểm theo nội dung file), tối đa 5 MB và 25 megapixel, qua `https`, không IP, tối đa 3 lần redirect, tải trong 10 giây. SVG, GIF và ICO bị từ chối, và ảnh nhỏ hơn 256 px bị phóng to nên mờ. Vì vậy `brand-info.ts` bỏ qua ứng viên SVG, GIF, ICO; gửi HEAD (hoặc GET vài KB đầu) để kiểm Content-Type và dung lượng; ưu tiên ảnh vuông từ 256 px trở lên. Không có ứng viên nào đạt thì để trống `logo` và ghi `logo_missing` vào review. Logo lỗi không làm hỏng việc tạo brand, nhưng brand sẽ không có logo.

#### Bước 5. Thu thập trang có offer

```ts
// src/pipeline/collect-pages.ts
const SHOPIFY_PATHS = ["/collections/sale", "/policies/shipping-policy", "/pages/shipping"];
const LINK_HINT = /(sale|offer|promo|discount|deal|clearance|shipping|bundle|gift)/i;

export async function collectPages(p: Probe, jar: CookieJar) {
  const urls = new Set<string>();
  if (p.platform === "shopify") SHOPIFY_PATHS.forEach(x => urls.add(abs(p, x)));
  p.$("header a, nav a, footer a").each((_, a) => {
    const href = p.$(a).attr("href"); const text = p.$(a).text();
    if (href && sameSite(p, href) && (LINK_HINT.test(href) || LINK_HINT.test(text))) urls.add(abs(p, href));
  });
  const pages = [{ url: p.home, kind: "home", text: visibleText(p.$) }];
  for (const url of [...urls].slice(0, 6)) {
    const res = await get(url, { jar }); if (!res.ok) continue;
    let html = await res.text();
    if (looksJsRendered(html)) html = await renderWithPlaywright(url);   // chỉ khi cần
    pages.push({ url, kind: guessKind(url), text: readable(html) });
  }
  return pages;  // mỗi trang được tính sha256 và so với bảng pages
}
```

Thanh thông báo đầu trang (announcement bar) thường là nơi có code. `visibleText` lấy riêng các phần tử có class chứa `announcement`, `promo`, `banner`, `marquee` và đặt lên đầu.

**Xong khi:** chạy trên 10 bộ fixture, bước 1–5 cho đúng domain, nền tảng, tiền tệ của cả 10, và market, brand\_type khớp đáp án ở ít nhất 9 brand.

### C3. Cổng gọi model và prompt (1–1.5 ngày)

Mọi lần gọi model đi qua một hàm. Hàm này ép đầu ra theo schema Zod, ghi số token và chi phí vào `llm_calls`, và từ chối khi brand đã vượt `max_calls_per_brand`.

```ts
// src/llm/gateway.ts
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateObject } from "ai";

const provider = createOpenAICompatible({ name: "llm", baseURL: env.LLM_BASE_URL, apiKey: env.LLM_API_KEY });

export async function callJson<T>(ctx: BrandCtx, step: string, schema: z.ZodType<T>, prompt: string, input: string) {
  if (ctx.llmCalls >= cfg.llm.max_calls_per_brand) throw new BudgetError(step);
  const started = Date.now();
  const { object, usage } = await generateObject({
    model: provider(env.LLM_MODEL_SMALL),
    schema,
    system: prompt,
    prompt: input.slice(0, cfg.llm.max_input_chars),
    temperature: 0,
    maxRetries: 2,
  });
  ctx.llmCalls++;
  await db.insert(llmCalls).values({ runId: ctx.runId, domain: ctx.domain, step, model: env.LLM_MODEL_SMALL,
    inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cost: price(usage), ms: Date.now() - started });
  return object;
}
```

Một số model qua API tương thích OpenAI không hỗ trợ đầu ra theo schema. Khi đó `generateObject` cần chế độ `mode: "json"` và Zod kiểm lại sau. Bài so sánh model ở C9 sẽ cho biết model nào dùng được.

#### Prompt trích offer (`prompts/extract-offers.md`, rút gọn)

```text
You extract promotions from text copied from one brand's own website.
Return JSON matching the schema. Rules:
- Only promotions open to ordinary customers. Skip affiliate, influencer, employee and referral offers.
- "code" must be copied exactly as written in the text. Never invent or guess a code.
- "quote" must be a verbatim substring of the text (max 300 chars) that shows the offer.
- value and min_order are numbers only. ends is YYYY-MM-DD only if the text states a date.
- If the text has no promotion, return {"offers": []}.
Currency of this store: {{currency}}. Today: {{today}}.
```

Sau khi model trả về, code kiểm lại bằng luật: `quote` phải nằm nguyên văn trong text của trang, và `code` phải nằm trong `quote`. Sai một trong hai thì bỏ ứng viên đó. Đây là chỗ chặn model tự bịa code.

#### Lọc trước khi gọi model

```ts
const SIGNAL = /(\d{1,3}\s?%|[$£€]\s?\d+|\bcode\b|promo|coupon|discount|free (shipping|delivery|gift)|\bbogo\b|buy \d+ get|save \d+)/i;

export function snippets(text: string, radius = 240) {
  const out: string[] = [];
  for (const m of text.matchAll(new RegExp(SIGNAL, "gi"))) {
    out.push(text.slice(Math.max(0, m.index! - radius), m.index! + radius));
  }
  return mergeOverlaps(out).join("\n---\n");
}
```

Trang không có đoạn nào khớp thì không gọi model.

#### About và categories

- **About:** gửi nội dung trang About (hoặc meta description và đoạn đầu trang chủ) cho model, yêu cầu viết theo chuẩn SEO: 2–3 câu, 300–500 ký tự, chữ thường không markdown. Câu đầu tối đa 155 ký tự, có tên brand và brand bán gì, để dùng được làm meta description. Chỉ nói điều trang nói, không nhắc code, giảm giá hay lời quảng cáo. Long đã duyệt quy tắc này (26/12/2026). validate.ts kiểm độ dài, câu đầu và ký tự markdown; about không đạt thì gọi model viết lại một lần, vẫn không đạt thì vào review. Theo repo (đọc 26/12/2026): about lưu theo Store (brand × market) và hiện trong phần FAQ của trang Store dưới dạng đoạn chữ thường, mỗi dòng một đoạn, không render markdown. Trang Store hiện chỉ đặt title, chưa dùng about làm meta description, nên câu đầu 155 ký tự hiện là để sẵn cho sau này. Viết about thành một đoạn, không xuống dòng.
- **Categories:** gửi tên brand, about, 20 tên sản phẩm hoặc `product_type` đầu tiên, và danh sách category cùng nhóm với brand\_type (26 cái cho dtc, 17 cái cho saas). Schema chỉ cho phép các slug có trong nhóm đó của `categories.csv`, nên model không trả được giá trị ngoài danh sách.

**Xong khi:** trên 30 brand mẫu, categories khớp đáp án ở ít nhất 24 brand, không có code nào không nằm nguyên văn trên trang.

### C4. Điều phối và xuất file (1.5–2 ngày)

```ts
// src/pipeline/run-brand.ts
export async function runBrand(link: string, ctx: RunCtx): Promise<BrandResult> {
  const r = resolveLink(link);
  if ("needs_domain" in r) return toReview(link, "Không đọc được domain từ link, cần Long điền");

  const jar = new CookieJar();
  const p = await probe(r.domain, jar);
  const brand = await brandInfo(p, ctx);                      // tên, logo, market, brand_type, about, categories

  const pages = await collectPages(p, jar);
  const changed = await markChangedPages(r.domain, pages);    // so sha256 với bảng pages
  let cands = changed.length || !cfg.skip_if_unchanged
    ? await extractOffers(changed, p, ctx)
    : await lastCandidates(r.domain);

  cands.push(...await exclusiveCodes(r.domain, link));        // code Long nhập
  cands = dedupe(dropExpired(cands));

  if (countUsable(cands) < cfg.min_offers && cfg.topup.mode !== "off") {
    cands.push(...await hintsAndTopup(brand, cands, ctx));    // giai đoạn 3
    cands = dedupe(await recheckSources(cands));
  }
  if (cfg.verify.enabled) cands = await verifyAll(cands, p, jar, ctx);  // giai đoạn 2

  const offers = cands.map(c => ({ ...c, score: score(c), title: makeTitle(c, brand.market), exclusive: c.source === "exclusive" }));
  return { brand, offers: offers.filter(o => validate(o, brand).ok) };
}
```

Mỗi bước bọc trong `try/catch` riêng. Một bước lỗi thì ghi lý do vào `brand.notes` và chạy tiếp, không dừng cả brand.

#### Khử trùng

Hai ứng viên là một nếu trùng `kind`, `code` (viết hoa để so), `discount_type`, `value` và `min_order`. Khi trùng, giữ cái có nguồn mạnh hơn theo thứ tự: `exclusive`, `brand_site`, `tenereteam`, `hotdeals`, `topup`.

#### Title

`title.ts` dựng title bằng template theo `title-rules.md` của skill, ví dụ:

```ts
export function makeTitle(o: Candidate, market: string) {
  const cur = { US: "$", UK: "£", CA: "C$", AU: "A$", DE: "€", EU: "€" }[market] ?? "$";
  const head = o.discount_type === "percent" ? `${o.value}% Off`
             : o.discount_type === "up_to_percent" ? `Up to ${o.value}% Off`
             : o.discount_type === "amount" ? `${cur}${o.value} Off`
             : o.discount_type === "free_shipping" ? "Free Shipping"
             : o.discount_type === "free_trial" ? "Free Trial" : null;
  if (!head) return null;                                     // "other": gọi model viết title
  const scope = o.first_order_only ? "Your First Order" : o.product ?? "Sitewide";
  const min = o.min_order ? ` on Orders ${cur}${o.min_order}+` : "";
  const code = o.kind === "code" ? " w/Code" : "";
  if (o.discount_type === "free_shipping") return fit60(`${head}${min || " Sitewide"}${code}`);
  if (o.discount_type === "free_trial") return fit60(`${head}${o.product ? ` of ${o.product}` : ""}${code}`);
  return fit60(`${head} ${scope}${min}${code}`);
}
```

Chỉ offer `discount_type=other` (quà tặng, BOGO, bundle) mới gọi model viết title.

#### Kiểm và xuất

- `validate.ts` viết lại luật của `validate_csv.py`: enum đúng, categories 1–2 slug hợp lệ, `code` trống khi `kind=deal`, `value` trống khi `free_shipping`, `ends` đúng dạng ngày, title tối đa 60 ký tự và không chứa code, `target_url` cùng domain với brand.
- `export/csv.ts` ghi offer điểm từ 0.6 trở lên vào `offers.csv`. Brand chưa đủ 3 offer đăng được vẫn xuất các offer đã có, và có mục trong review. Brand có nhiều hơn max\_offers offer đạt ngưỡng thì chỉ xuất max\_offers offer: xếp theo điểm, giữ tối đa max\_codes code, và ưu tiên có đủ loại (một free shipping, một offer cho đơn đầu) khi điểm gần nhau. Phần còn lại vẫn lưu trong offers với published=false.
- `export/review.ts` ghi `review.md` và đánh dấu `needs_review` trong Postgres để NocoDB hiện.

**Xong khi:** chạy 30 brand mẫu bằng một lệnh, `offers.csv` qua được `validate.ts` và import thử vào coupon-aggregator trên máy Long không lỗi, chi phí model trung bình mỗi brand được in ra cuối lần chạy.

## 7. Giai đoạn 2: tự xác minh (C5, C8)

Kết quả của giai đoạn này: code được thử trong giỏ hàng bằng script trước khi đăng, và harness chạy nền trên VPS theo lịch của n8n.

### C5. Thử code trong giỏ (2–4 ngày)

#### Thứ tự chọn cách thử

```mermaid
flowchart TD
  A[code cần thử] --> B{nền tảng}
  B -->|shopify| S[Cart AJAX API]
  B -->|woocommerce| W[Store API]
  B -->|bigcommerce| BC[Storefront API]
  B -->|magento| MG[GraphQL guest cart]
  B -->|other| PW[Playwright theo kịch bản]
  S & W & BC & MG -->|lỗi kỹ thuật, bị chặn| PW
  PW -->|thất bại, CAPTCHA, cần email| BJ[browser_jobs: agent trên máy Long]
  BJ -->|không làm được| U[unverifiable, vào review]
  S & W & BC & MG & PW & BJ -->|có giảm giá| OK[cart_ok]
  S & W & BC & MG & PW & BJ -->|báo code sai| F[cart_failed]
```

Lỗi kỹ thuật (timeout, 403, 429) khác với store trả lời code sai. Chỉ khi store trả lời rõ là code không dùng được thì mới ghi `cart_failed`.

#### Chọn sản phẩm để thêm vào giỏ

Lấy một sản phẩm còn hàng, giá thấp nhất mà vẫn đạt `min_order` của offer (tăng số lượng nếu cần). Nếu offer chỉ áp cho một collection, lấy sản phẩm trong collection đó. Với Shopify, lấy từ `/products.json` hoặc `/collections/<handle>/products.json`.

#### Shopify

```mermaid
sequenceDiagram
  participant H as harness
  participant S as store Shopify
  H->>S: POST /cart/add.js {items:[{id: variantId, quantity}]}
  S-->>H: cookie cart
  H->>S: GET /cart.js
  S-->>H: total_price trước
  H->>S: POST /cart/update.js {discount: CODE}
  H->>S: GET /cart.js
  S-->>H: total_price sau, thông tin discount
  H->>H: so sánh, ghi verifications
```

```ts
// src/pipeline/verify/shopify.ts
export async function verifyShopify(base: string, code: string, variantId: number, qty: number) {
  const jar = new CookieJar();                                   // giỏ mới cho mỗi code
  await post(`${base}/cart/add.js`, { items: [{ id: variantId, quantity: qty }] }, jar);
  const before = await getJson(`${base}/cart.js`, jar);
  await post(`${base}/cart/update.js`, { discount: code }, jar);
  const after = await getJson(`${base}/cart.js`, jar);
  const applied = (after.discount_codes ?? []).some((d: any) => d.code?.toUpperCase() === code.toUpperCase() && d.applicable);
  const saved = before.total_price - after.total_price;          // đơn vị: cent
  return { result: applied && saved > 0 ? "cart_ok" : "cart_failed", before: before.total_price, after: after.total_price };
}
```

Shopify thêm tham số `discount` cho `/cart/update.js` từ tháng 5/2025 theo [changelog](https://shopify.dev/changelog/cart-ajax-api-discounts-support-on-cartupdatejs). Tên trường trong `/cart.js` báo code có áp dụng hay không (ở trên viết là `discount_codes[].applicable`) đã được xác nhận trên 6 store Shopify thật ngày 26/12/2026: code đúng có applicable: true, total\_discount lớn hơn 0 và cart\_level\_discount\_applications ghi loại và mức giảm (ví dụ value\_type percentage, value 10.0). Code sai hay không đủ điều kiện vẫn nằm trong discount\_codes nhưng applicable: false và total\_discount bằng 0, nên phải kiểm cả hai điều kiện như code ở trên. Giỏ tính theo tiền tệ của nơi gọi (Shopify Markets), nên đừng lấy số tiền trong giỏ làm value hay min\_order; mức giảm lấy từ cart\_level\_discount\_applications. Code bị từ chối có thể chỉ do giỏ thử không đủ điều kiện (đơn đầu tiên, mức chi tối thiểu), nên applicable: false với code lấy từ nguồn mới cần đi qua review thay vì bị xóa. Một số giảm giá chỉ tính ở bước checkout (ví dụ free shipping), nên giỏ không đổi tổng tiền. Khi đó ghi `unverifiable` chứ không ghi `cart_failed`.

#### WooCommerce

```ts
// src/pipeline/verify/woocommerce.ts
export async function verifyWoo(base: string, code: string, productId: number, qty: number) {
  const api = `${base}/wp-json/wc/store/v1`;
  const jar = new CookieJar();
  const first = await get(`${api}/cart`, { jar });              // lấy Nonce và Cart-Token từ header
  const h = { Nonce: first.headers.get("nonce") ?? "", "Cart-Token": first.headers.get("cart-token") ?? "" };
  await post(`${api}/cart/add-item`, { id: productId, quantity: qty }, jar, h);
  const res = await post(`${api}/cart/apply-coupon`, { code }, jar, h);
  if (!res.ok) {
    const e = await res.json();                                   // message có HTML entity, code bị hạ chữ thường
    if (e.code === "woocommerce_rest_cart_coupon_disabled") return { result: "coupons_disabled" };  // 404: store tắt coupon
    if (e.code === "woocommerce_rest_cart_coupon_error") return { result: "cart_failed", message: decode(e.message) };  // 400
    return { result: "unverifiable", message: decode(e.message) };
  }
  const cart = await res.json();
  return { result: Number(cart.totals?.total_discount ?? 0) > 0 ? "cart_ok" : "unverifiable" };
}
```

#### Kết quả thử thật trên store không dùng Shopify (26/12/2026)

Chạy trên máy Long với 15 domain từ tab Impact, Awin, Postaffiliatepro, chỉ dùng code bịa:

- 7 domain thật ra là Shopify. Brand đến từ network khác vẫn hay dùng Shopify, nên `probe.ts` phải nhận diện nền tảng từng site, không đoán theo network.
- WooCommerce (2 store): chạy được bằng HTTP, không cần trình duyệt. Code không tồn tại trả 400 `woocommerce_rest_cart_coupon_error`. Một store trả 404 `woocommerce_rest_cart_coupon_disabled`, tức store tắt coupon: ghi `coupons_disabled` cho brand, bỏ qua mọi code của brand đó và chỉ giữ deal.
- Magento (1 store): lỗi luôn nằm trong body GraphQL với HTTP 200, nên phải đọc `errors` và `user_errors`. Sản phẩm rẻ nhất cần chọn tùy chọn nên không vào được giỏ: chỉ chọn `SimpleProduct` không có tùy chọn bắt buộc, thử tối đa 3 sản phẩm. Chưa thấy phản hồi khi code sai.
- BigCommerce (1 store): có CSRF token trên trang chủ, nhưng tạo giỏ bằng HTTP trả `[]` và không có cart id. Tạm thời BigCommerce đi thẳng Playwright cho tới khi tìm ra cách gọi đúng.
- Nền tảng riêng (1 store): không trả JSON ở bước nhận diện nào, đi Playwright hoặc `unverifiable`.
- Bị chặn (3 store): một store trả 429, hai store trả trang kiểm tra “Just a moment...” của Cloudflare ngay từ máy nhà. Từ VPS khả năng bị chặn còn cao hơn. Harness dừng ở đó, ghi `unverifiable` và để agent trình duyệt hoặc review xử lý; gặp 429 thì đợi lần chạy sau, không thử lại ngay.

Vì vậy thứ tự trong `verifyAll` là Shopify, WooCommerce, Magento bằng HTTP; BigCommerce và nền tảng riêng bằng Playwright. Chưa có kết quả code sai cho Magento và BigCommerce, cần thử thêm ở C5 trước khi viết test.

#### Việc còn cần xử lý ở bước thử giỏ

- **Code có điều kiện:** giỏ thử chỉ có 1 sản phẩm rẻ nhất, nên code cần mức chi tối thiểu, chỉ áp cho một sản phẩm hay collection, hoặc chỉ cho đơn đầu sẽ bị từ chối dù còn dùng được. Khi biết `min_order`, tăng số lượng cho đủ mức; khi biết `product`, thêm đúng sản phẩm đó; code chỉ cho đơn đầu ghi `unverifiable`, không ghi `cart_failed`.
- **Market của giỏ:** Shopify tính giỏ theo quốc gia của nơi gọi, nên chạy từ VPS ở Đức sẽ ra giỏ EUR. Code chỉ dùng cho một market có thể bị từ chối sai. Cần thử đặt quốc gia của giỏ theo market của brand trước khi áp code (ví dụ qua `/localization` của Shopify) và ghi quốc gia đã dùng vào `verifications`.
- **Magento và BigCommerce:** chưa thấy phản hồi áp code. Thử lại Magento với `SimpleProduct` không có tùy chọn bắt buộc, và BigCommerce bằng Playwright, trên 3–5 store mỗi loại trước khi viết test.
- **Bị chặn từ VPS:** bài thử chạy từ máy nhà đã có 3/15 store bị chặn. Đầu C5 chạy lại cùng bài thử từ VPS trên 50 brand để đo tỷ lệ bị chặn thật. Nếu cao, dồn các store đó cho agent trình duyệt trên máy Long.
- **Giữ lịch sự với store:** mọi code của một brand thử trong cùng một giỏ, áp lần lượt và đọc /cart.js sau mỗi code, rồi luôn xóa giỏ (kể cả khi lỗi giữa chừng; nếu xóa bị 429 thì thử lại sau 10 phút, tối đa 3 lần), tối đa `max_codes_per_brand` code mỗi lần chạy, gặp 429 thì dừng brand đó tới lần chạy sau. Chỉ thử lại code đã `cart_ok` khi tới hạn `recheck_days`.

Thứ tự xử lý (đề xuất 26/12/2026):

| Điểm | Làm khi nào | Cách làm |
| --- | --- | --- |
| Quốc gia của giỏ | Ngay, trước khi viết C5 | Thử `cart_probe.py --country US` trên máy Long với SNORES10 và MNJLONG: xem giỏ có đổi sang USD và code còn áp không. Được thì thêm bước `localize(market)` vào `verify/shopify.ts`, trước `add.js` |
| Bị chặn từ VPS | Ngay, cùng lúc | Long chạy cùng script trên VPS Contabo với 15 domain đã thử. So số store bị chặn với máy nhà (3/15). Nhiều hơn hẳn thì C5 dồn store bị chặn cho agent trình duyệt trên máy Long ngay từ đầu |
| Code có điều kiện | Khi viết C5 | Luật trong code, không cần thử trước: tăng số lượng tới `min_order` (tối đa 10 món), thêm đúng `product` khi có, code chỉ cho đơn đầu ghi `unverifiable` |
| Giữ lịch sự với store | Khi viết C5 | Đã có trong `cart_probe.py` bản 2: luôn xóa giỏ trong `finally`, dừng domain khi gặp 403, 429 hay trang kiểm tra bot |
| Magento và BigCommerce | Sau C0 | Chờ bộ 30 brand vàng cho biết hai loại này chiếm bao nhiêu. Trong mẫu 15 domain hôm nay chỉ có 1 store mỗi loại. Trước đó hai loại này đi Playwright hoặc ghi `unverifiable` |

Kết quả thử quốc gia của giỏ (26/12/2026, máy Long ở Việt Nam):

| Store | Đặt US | Tiền tệ giỏ | Mã áp được | Giảm |
| --- | --- | --- | --- | --- |
| SnoreStop, SNORES10 | Không | VND | Có | 10% |
| SnoreStop, SNORES10 | Có | USD | Có | 10% |
| Manjeri Skincare, MNJLONG | Không | USD | Có | 15% |
| Manjeri Skincare, MNJLONG | Có | Không đo được, bị 429 | Không đo được | Không đo được |

Rút ra cho C5:

- **Đặt quốc gia chạy được:** `POST /localization` với `country_code` trả 200, và SnoreStop đổi giỏ từ VND sang USD mà mã vẫn áp. Vậy `verify/shopify.ts` luôn gọi `localize(market)` trước `add.js`, với market của brand (US, UK, CA, AU, DE, EU → nước đại diện, EU dùng DE hoặc FR). Store chỉ bán một tiền tệ như Manjeri thì bước này không đổi gì.
- **Rủi ro từ IP là thật:** không đặt quốc gia thì SnoreStop tính giỏ theo VND từ máy nhà, nên VPS ở Đức sẽ ra EUR.
- **429 đến nhanh hơn dự kiến:** Manjeri chặn sau khoảng 10 request trong vài chục giây. Mỗi domain chỉ thử tối đa 1 lần chạy mỗi phút, cách 5 giây mỗi request thay vì 2 giây, và gộp các code của một brand vào cùng một giỏ (áp lần lượt, đọc `/cart.js` sau mỗi code) thay vì mỗi code một giỏ mới.
- **Xóa giỏ có thể thất bại:** `/cart/clear.js` cũng nhận 429 nên giỏ một món bị bỏ lại. Harness giữ cookie của giỏ chưa xóa trong Redis và thử xóa lại sau 10 phút, tối đa 3 lần, rồi ghi log.

Thử giỏ 39 code của bộ mẫu C0 (26/12/2026, máy Long): 18 code áp được, 21 không. Không store nào chặn, mọi lần xóa giỏ đều thành công. Thêm ba luật cho C5:

- **Kiểm tiền tệ sau khi đặt quốc gia:** `POST /localization` trả 200 ở cả 24 store, nhưng 5 store vẫn tính giỏ theo VND, EUR hoặc CAD vì không bán cho nước đó. Sau `localize()`, so `cart.currency` với tiền tệ của market. Lệch thì ghi `unverifiable` với lý do `market_mismatch` và đưa vào review, không ghi `cart_failed`.
- **Đo giảm giá có sẵn trước khi áp code:** MIRANEST giảm 10 USD tự động với mọi code. Đọc `total_discount` trước khi áp, và chỉ tính code là áp được khi `applicable` là true và `total_discount` tăng.
- **Đọc giảm giá theo từng dòng hàng:** 4 code áp được nhưng `cart_level_discount_applications` trống, vì giảm nằm ở từng sản phẩm. Lấy `value_type` và `value` từ `items[].line_level_discount_allocations` khi mảng cấp giỏ trống.

Banner trên trang chủ có thể đã cũ: SPRING10 của Oxford Homeware hiện trên trang chủ nhưng không áp được, còn DEC15 vẫn áp được dù banner ghi đã hết giờ. Vì vậy offer chỉ thấy trên site brand vẫn cần thử giỏ trước khi đăng.

Các endpoint theo [tài liệu Store API](https://developer.woocommerce.com/docs/apis/store-api/resources-endpoints/cart). Store có thể tắt Store API hoặc chặn bằng plugin bảo mật; khi đó chuyển sang Playwright.

#### BigCommerce và Magento

- **BigCommerce:** tạo giỏ bằng `POST /api/storefront/carts` với `lineItems`, rồi thêm code bằng `POST /api/storefront/checkouts/{checkoutId}/coupons` theo [Storefront API](https://developer.bigcommerce.com/docs/rest-storefront/checkouts/checkout-coupons). Cần `productId`, đọc từ trang sản phẩm.
- **Magento:** gọi `/graphql` với `createGuestCart`, `addProductsToCart` (theo SKU), rồi [`applyCouponToCart`](https://developer.adobe.com/commerce/webapi/graphql/schema/cart/mutations/apply-coupon). Code sai thì GraphQL trả lỗi trong `errors`.

Hai nền tảng này ít gặp trong danh sách brand hiện tại, nên làm sau Shopify và WooCommerce. Nếu C5 trễ, có thể để chúng đi thẳng sang Playwright.

#### Playwright theo kịch bản (site khác)

1. Mở trang sản phẩm đã chọn, bấm nút có chữ “Add to cart” hoặc tương đương.
2. Mở trang giỏ (`/cart`, hoặc link giỏ trong header).
3. Tìm ô nhập code: `input` có `name`, `id` hoặc `placeholder` chứa `coupon`, `discount`, `promo`, `voucher`, `gift`. Nếu ô ẩn sau một link như “Have a code?”, bấm link đó.
4. Nhập code, bấm nút áp dụng, chờ tổng tiền đổi hoặc thông báo lỗi.
5. Đọc tổng tiền trước và sau, đọc thông báo lỗi nếu có.

Dừng ngay và ghi `unverifiable` khi ô nhập code chỉ có ở trang checkout cần email, khi gặp CAPTCHA hoặc trang chặn bot, hoặc sau 60 giây. Không bao giờ nhập email, địa chỉ, số điện thoại hay thẻ.

#### Interface `BrowserDriver`

Mọi chỗ cần trình duyệt (render trang JS ở C2, thử giỏ ở C5) chỉ gọi qua interface này, không gọi Playwright trực tiếp. Nhờ đó có thể đổi engine bằng cấu hình mà không sửa pipeline.

```ts
// src/browser/driver.ts
export interface BrowserPage {
  goto(url: string, opts?: { timeoutMs?: number }): Promise<{ status: number | null }>;
  html(): Promise<string>;
  text(): Promise<string>;
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  waitFor(selectorOrText: string, timeoutMs: number): Promise<boolean>;
  find(selectors: string[]): Promise<string | null>;   // trả selector đầu tiên có trên trang
  detectBlock(): Promise<"captcha" | "bot_wall" | "login_wall" | null>;
  close(): Promise<void>;
}

export interface BrowserDriver {
  name: string;
  newPage(ctx: { domain: string; locale?: string }): Promise<BrowserPage>;
  shutdown(): Promise<void>;
}
```

```ts
// src/browser/index.ts
export function makeDriver(cfg: Cfg): BrowserDriver {
  switch (cfg.browser.engine) {
    case "playwright": return new PlaywrightDriver(cfg.browser);   // mặc định
    case "remote_cdp": return new RemoteCdpDriver(cfg.browser);   // nối tới một Chromium chạy nơi khác qua CDP
    default: throw new Error(`Unknown browser engine ${cfg.browser.engine}`);
  }
}
```

- `detectBlock()` nhận ra trang CAPTCHA, trang chặn bot hoặc trang bắt đăng nhập. Khi nó trả khác `null`, pipeline dừng và ghi `unverifiable`, dù engine nào đang chạy.
- `fill()` từ chối mọi selector trỏ tới ô email, địa chỉ, điện thoại, thẻ hoặc mật khẩu (kiểm `type`, `name`, `autocomplete` của ô). Quy tắc này nằm trong interface để engine nào cũng phải theo.
- Thêm engine mới là viết một class mới và chạy lại bộ test của driver. Engine mới không được dùng để vượt lớp kiểm tra bot (xem mục 9).

Thêm vào `harness.yaml`:

```yaml
browser:
  engine: playwright           # playwright | remote_cdp
  headless: true
  page_timeout_ms: 60000
  max_pages: 2                 # số trang mở cùng lúc
```

#### Tải trang qua Crawl4AI Cloud (tùy chọn)

Long chốt thêm ngày 26/12/2026. `collect-pages.ts` và các trang gợi ý (Tenereteam, HotDeals) đọc trang qua một `PageFetcher`. Mặc định là `local`: `net/http.ts`, cần JS thì Playwright qua `BrowserDriver`. Khi VPS thiếu RAM để chạy nhiều Chromium cùng lúc, đổi sang `crawl4ai_cloud` bằng cấu hình.

```ts
// src/net/fetcher.ts
export interface PageFetcher {
  name: "local" | "crawl4ai_cloud";
  read(url: string, opts: { render: boolean }): Promise<{ status: number; markdown: string; html?: string; finalUrl: string }>;
}
```

```yaml
fetch:
  provider: local              # local | crawl4ai_cloud
  crawl4ai:
    mode_plain: true           # trang thường, 0.1 credit
    mode_browser: true         # trang cần JS, 0.8 credit
    mode_hard: false           # chế độ vượt chặn bot, luôn tắt
    proxy: none                # không dùng proxy datacenter hay residential
    monthly_credit_cap: 9000   # dừng gọi và quay về local khi gần hết 10.000 credit của gói Starter
```

Luật:

- Chỉ dùng để đọc trang (GET). Probe `/products.json`, thử giỏ và mọi bước cần cookie vẫn đi qua `net/http.ts` trên VPS.
- `assertAllowed()` chạy trước khi gửi URL đi, nên link affiliate và domain bị chặn không bao giờ tới Crawl4AI.
- Nếu Crawl4AI trả trang kiểm tra bot hoặc lỗi chặn, ghi `unverifiable` và dừng như với Playwright, không thử lại bằng `mode_hard`.
- Ghi credit đã dùng vào bảng `runs` để báo chi phí trong `review.md`.
- Trước khi trả tiền, kiểm lại nhà cung cấp: trang giá ghi rõ crawl4ai.com không liên quan tới crawl4ai.org.

Chi phí ước tính cho 1000 brand mỗi tháng: khoảng 800 credit nếu toàn trang thường (gói Free), khoảng 6.400 credit nếu toàn trang cần trình duyệt (gói Starter $10). Giá đọc trên [trang giá Crawl4AI](https://crawl4ai.com/pricing/) ngày 26/12/2026.

#### Hàng cho agent trên trình duyệt thật

Code ghi `unverifiable` mà có giá trị cao (ví dụ từ 15% trở lên) được ghi vào `browser_jobs`. Long chạy định kỳ trên máy mình:

```bash
pnpm harness browser-jobs export --out jobs.json      # trên VPS hoặc qua API
claude --chrome "Làm theo prompts/browser-verify.md với file jobs.json, ghi kết quả vào results.json"
pnpm harness browser-jobs import results.json
```

`prompts/browser-verify.md` lặp lại các quy tắc của Playwright ở trên (không nhập email, địa chỉ hay thẻ; gặp CAPTCHA thì bỏ qua; không bấm thanh toán) và yêu cầu ghi tổng tiền trước, sau cho mỗi code. Kết quả do agent ghi được đánh dấu `method=browser_agent` để chấm điểm thấp hơn một chút so với API.

**Xong khi:** trên 30 brand mẫu, script thử được ít nhất 70% số code (đo được tỉ lệ thật), không có code nào bị ghi `cart_failed` vì lỗi kỹ thuật, và mỗi lần thử ghi đủ tổng tiền trước, sau vào `verifications`.

### C8. Hàng đợi và lên lịch (1–2 ngày)

```mermaid
flowchart LR
  N[n8n Schedule 02:00] --> R[Đọc danh sách link cần chạy]
  R --> P[POST /jobs với API_TOKEN]
  P --> Q1[(queue brand)]
  Q1 --> W1[worker: runBrand]
  W1 --> Q2[(queue verify)]
  Q2 --> W2[worker: verify]
  W2 --> DONE[run hoàn tất]
  N2[n8n mỗi 15 phút] --> G[GET /runs/:id]
  G -->|xong| T[Gửi thông báo: số brand, số offer, số cần duyệt]
```

- **Hàng `brand`:** concurrency 4. Mỗi job là một brand, thử lại 2 lần với backoff 5 phút khi lỗi mạng.
- **Hàng `verify`:** concurrency 2, giới hạn theo domain bằng BullMQ group (một domain không có hai lần thử giỏ cùng lúc).
- **API:** `POST /jobs` nhận `{ links: string[], source: "n8n" }`, trả `run_id`. `GET /runs/:id` trả số brand xong, lỗi, cần duyệt, chi phí. Cả hai cần header `Authorization: Bearer <API_TOKEN>`.
- **Chọn link cần chạy:** n8n chọn brand có `last_run_at` cũ hơn `recheck_days`, hoặc brand mới Long vừa thêm vào bảng brand\_inputs (affiliate\_link, ghi chú, bật/tắt) trong NocoDB. n8n đọc bảng này qua node NocoDB có sẵn. Toàn bộ việc nhập và duyệt của Long nằm trong NocoDB, không dùng thêm Google Sheet.
- **Triển khai trên Dokploy:** một Docker image, hai service: `api` (Hono) và `worker` (BullMQ). Postgres và Redis dùng service Dokploy riêng. File xuất ghi vào volume `out/` và tải được qua `GET /runs/:id/files`.

**Xong khi:** n8n chạy một lô 50 link không cần người, run kết thúc với trạng thái và chi phí đúng, tắt worker giữa chừng rồi bật lại thì job tiếp tục, không chạy trùng brand.

## 8. Giai đoạn 3: tự động cao (C6, C7, C9, C10, C11)

Kết quả của giai đoạn này: brand thiếu offer được tìm thêm, mỗi offer có điểm để tự đăng, và có số đo để biết harness đúng đến đâu.

### C6. Lớp gợi ý và agent tìm thêm (2–3 ngày)

#### Tenereteam và HotDeals

- Chỉ chạy khi brand chưa đủ 3 offer dùng được, và site đó bật trong `hints`.
- Trước lần đầu, đọc `robots.txt` của site và bỏ đường dẫn bị cấm. Khoảng cách tối thiểu giữa hai request là `min_interval_s`.
- Tìm trang brand trên site bằng ô tìm kiếm của site hoặc bằng web search `site:tenereteam.com <brand>`, không đoán URL.
- Parser chỉ lấy code đã hiện trong HTML. Không bấm nút “Show code” hay “Get code”, vì nút này thường mở link affiliate của site.
- Mỗi ứng viên ghi `source=tenereteam` hoặc `hotdeals`, `status=hint_only`, kèm URL và đoạn chữ nguyên văn.
- Mỗi parser có test với HTML lưu sẵn. Khi site đổi giao diện và parser không tìm thấy cấu trúc quen, nó trả lỗi rõ thay vì trả danh sách rỗng.

#### Agent tìm thêm, chế độ `bounded`

```ts
// src/pipeline/topup-agent.ts
import { generateText, tool, stepCountIs } from "ai";

export async function topup(brand: Brand, have: Candidate[], ctx: BrandCtx) {
  let searches = 0;
  const found: RawFinding[] = [];
  await generateText({
    model: provider(env.LLM_MODEL_AGENT),
    system: await loadPrompt("topup-search", { brand: brand.brand, domain: brand.domain, have }),
    prompt: `Find up to ${cfg.min_offers - countUsable(have) + 2} more public offers for ${brand.domain}.`,
    stopWhen: stepCountIs(cfg.topup.max_tool_calls),
    tools: {
      web_search: tool({ inputSchema: z.object({ q: z.string() }), execute: async ({ q }) => {
        if (++searches > cfg.topup.max_search_queries) return "Search limit reached.";
        return search(q, { exclude: DISABLED_COUPON_SITES });
      }}),
      read_page: tool({ inputSchema: z.object({ url: z.string().url() }), execute: async ({ url }) => {
        if (!allowedForTopup(url, brand)) return "Not allowed.";
        return snippets(readable(await (await get(url)).text()));
      }}),
      report_offer: tool({ inputSchema: Finding, execute: async f => { found.push(f); return "ok"; } }),
    },
  });
  return found;                                   // chưa tin: đi qua recheckSources()
}
```

- `allowedForTopup` cho phép trang trên domain brand, trang của site gợi ý đang bật, và trang không nằm trong danh sách coupon site đang tắt. Nó chặn mọi domain theo dõi affiliate.
- `recheckSources` tải lại URL nguồn của từng ứng viên, kiểm `quote` và `code` có nguyên văn trên trang, và bỏ ứng viên khi gần code có chữ như “expired”, “no longer valid” hoặc ngày hết hạn đã qua.
- Ứng viên từ agent ghi `source=topup`, `status=hint_only`.

#### Chế độ `long_prompt`

Dùng khi Long chọn dùng prompt tìm coupon cũ. Prompt được sửa thành `prompts/topup-long.md` với các thay đổi:

- Một giới hạn duy nhất: tối đa 15 offer.
- Đầu ra là JSON theo schema `Finding` (kind, code, discount\_type, value, min\_order, ends, source\_url, quote), không phải bảng Markdown.
- Danh sách nguồn chỉ gồm site brand và các coupon site Long đã đồng ý.
- Giữ nguyên các luật loại trừ của Long (affiliate, influencer, nhân viên, referral, hết hạn).

Kết quả đi qua cùng `recheckSources` và thử giỏ như chế độ `bounded`. Chế độ này tốn hơn, khoảng $0.15–0.40 mỗi brand theo ước tính, chưa đo.

**Xong khi:** trên các brand mẫu thiếu offer, lớp gợi ý và agent nâng số brand đủ 3 offer dùng được, không có code nào không nằm nguyên văn trên trang nguồn, và không có request nào tới coupon site đang tắt.

#### Dịch vụ web search cho agent

Long đã chốt (26/12/2026): Brave làm mặc định, Serper làm dự phòng khi cần kết quả Google.

Ước tính khối lượng: khoảng một nửa trong 1000 brand mỗi tháng cần tìm thêm, mỗi brand tối đa 4 lượt tìm và thêm khoảng 2 lượt để tìm trang brand trên Tenereteam, HotDeals. Tổng khoảng 3.000 lượt tìm mỗi tháng (chưa đo).

| Dịch vụ | Giá | Miễn phí | Chi phí ước tính cho 3.000 lượt/tháng | Ghi chú |
| --- | --- | --- | --- | --- |
| [Brave Search API](https://api-dashboard.search.brave.com/documentation/pricing) (mặc định) | $5/1.000 | $5 mỗi tháng (khoảng 1.000 lượt) | Khoảng $10 | Chỉ mục độc lập, API chính thức, 50 request/giây |
| [Serper](https://apiserpent.com/blog/serper-pricing-credits-explained) (dự phòng) | $50 cho 50.000 lượt ($1/1.000) | 2.500 lượt một lần | Khoảng $3 | Kết quả Google, hỗ trợ `site:`. Credit hết hạn sau 6 tháng. Là bên thứ ba lấy kết quả Google, không phải API chính thức của Google. Giá lấy từ bài của một đối thủ, cần kiểm lại trên serper.dev |
| [Exa Lite](https://exa.ai/docs/changelog/pricing-update.md) | $4/1.000, kèm nội dung 10 kết quả | Không ghi | Khoảng $12 | Tìm theo ngữ nghĩa, trả luôn nội dung trang |
| [Tavily](https://docs.tavily.com/documentation/api-credits.md) | Basic 1 credit/lượt, $0.008/credit (gói tháng từ $30 cho 4.000) | 1.000 credit mỗi tháng | Khoảng $16, hoặc $30 gói tháng | Thiết kế cho agent, có extract |
| Anthropic web search | $10/1.000, cộng token | Không | Khoảng $30 cộng token | Chỉ dùng được với model Claude |

Giá đọc ngày 26/12/2026 trên các trang đã dẫn. Hàm `search()` đọc `SEARCH_PROVIDER`, nên đổi dịch vụ không cần sửa code. Tavily và Exa trả sẵn nội dung trang, nhưng pipeline vẫn tải lại trang nguồn để kiểm code, nên lợi đó nhỏ.

Gói Starter của Crawl4AI ($10/tháng) cũng có công cụ web search và kết quả Google. Theo bảng so sánh trên trang giá, 10.000 credit đổi được khoảng 9.090 lượt web search hoặc 8.928 lượt kết quả Google, tức khoảng 1.1 credit mỗi lượt (mình tính từ bảng, trang không ghi giá mỗi lượt). Trang cũng không ghi web search dùng công cụ nào và trả bao nhiêu kết quả. Nếu dùng cho cả tải trang lẫn tìm kiếm: 3.000 lượt tìm (khoảng 3.300 credit) cộng 800–6.400 credit tải trang là 4.100–9.700 credit, vừa sát hạn 10.000 credit; vượt thì $1 cho mỗi 1.000 credit. Vì vậy `crawl4ai` là một lựa chọn của `SEARCH_PROVIDER`: ở C6 chạy thử 50 brand với cả Brave và Crawl4AI, nếu Crawl4AI tìm ra số offer ngang hoặc hơn thì đổi làm mặc định. Brave vẫn giữ làm dự phòng, vì $5 miễn phí mỗi tháng của Brave đủ cho khoảng 1.000 lượt nên gần như không tốn thêm.

### C7. Chấm điểm và hàng duyệt (1–1.5 ngày)

#### Bảng điểm (`src/pipeline/score.ts`)

| Yếu tố | Điểm |
| --- | --- |
| Nguồn: code Long nhập | 1.0, luôn đăng |
| Nguồn: site brand | 0.70 |
| Nguồn: Tenereteam hoặc HotDeals | 0.35 |
| Nguồn: agent tìm thêm | 0.30 |
| Thử giỏ bằng API hoặc Playwright có giảm giá | +0.40 |
| Thử giỏ bằng agent trình duyệt có giảm giá | +0.30 |
| Thấy ở hai nguồn độc lập | +0.15 |
| Trang nguồn được tải trong 24 giờ qua | +0.05 |
| Thử giỏ báo code sai | điểm về 0; riêng code từ site brand hoặc có điều kiện (đơn đầu, mức chi tối thiểu) thì vào review |
| Đã qua ngày `ends` | điểm về 0 |

Điểm tối đa là 1. Ngưỡng đăng là 0.6. Con số 0.6 tự nó không có ý nghĩa; nó được đặt giữa hai mức để ra một luật: offer chỉ được đăng khi brand tự hiển thị nó, hoặc khi thử giỏ thành công.

- Site brand một mình: 0.70, đăng.
- Coupon site một mình: 0.35. Thấy ở hai nguồn và trang mới tải: 0.35 + 0.15 + 0.05 = 0.55, vẫn chưa đăng.
- Coupon site cộng thử giỏ bằng API: 0.75, đăng. Cộng thử bằng agent trình duyệt: 0.65, đăng.
- Agent tìm thêm cộng agent trình duyệt: 0.30 + 0.30 = 0.60, vừa đủ.

Ngưỡng nằm trong khoảng từ 0.56 đến 0.60 đều cho cùng kết quả. Lên 0.61–0.70 thì bỏ dần các offer chỉ được agent trình duyệt xác nhận; từ 0.71 trở lên thì cả offer trên site brand chưa thử giỏ cũng bị giữ lại. Các trọng số là điểm khởi đầu. Ở C9, xếp offer của 30 brand vàng theo mức điểm và đo tỷ lệ đúng ở mỗi mức. Nếu offer site brand chưa thử giỏ hay sai (ví dụ banner cũ còn treo), nâng ngưỡng lên 0.75 để cần thêm trang mới tải hoặc nguồn thứ hai.

#### Theo dõi ngưỡng sau khi triển khai

Long chốt (26/12/2026): dùng 0.6 khi ra mắt, rồi chọn lại theo dữ liệu thật.

Ghi lại cho mọi offer, kể cả offer bị giữ lại:

- Bảng `offer_scores`: offer\_id, điểm, từng thành phần điểm, nguồn, trạng thái thử giỏ, ngưỡng lúc đó, có được đăng không.
- Bảng `offer_outcomes`: mỗi lần biết kết quả thật của một offer, gồm lần thử giỏ sau, quyết định approve hoặc reject của Long trong NocoDB, offer biến mất khỏi trang nguồn, và báo cáo code lỗi từ coupon-aggregator nếu sau này có.
- Bảng `threshold_history`: ngày đổi, ngưỡng cũ, ngưỡng mới, lý do.

Báo cáo hằng tuần (n8n gọi `pnpm harness report thresholds`, ghi vào `review.md` và một view NocoDB), chia theo khoảng điểm 0.05:

- Số offer, tỷ lệ sau đó được xác nhận dùng được, tỷ lệ sai.
- Với offer dưới ngưỡng: số offer Long approve trong review, tức offer tốt đang bị bỏ lỡ.
- Ngưỡng thấp nhất mà tỷ lệ đúng của offer đã đăng vẫn đạt mục tiêu, và số offer sẽ thêm hoặc bớt nếu đổi sang ngưỡng đó.

Luật đổi ngưỡng: chỉ đề xuất khi có ít nhất 4 tuần và 200 offer đã biết kết quả. Mục tiêu tỷ lệ đúng mặc định là 90%, Long chỉnh trong `harness.yaml`. Báo cáo chỉ đề xuất; Long tự đổi `publish_threshold`, và mỗi lần đổi được ghi vào `threshold_history`. Trọng số từng nguồn cũng được chỉnh theo cách này: nếu offer site brand chưa thử giỏ sai nhiều thì hạ điểm nguồn đó.

```yaml
# thêm vào config/harness.yaml, cạnh publish_threshold: 0.6
threshold_tracking:
  target_precision: 0.9        # mục tiêu tỷ lệ đúng của offer đã đăng
  min_outcomes_for_change: 200
  min_weeks_for_change: 4
  bucket_size: 0.05
```

#### Hàng duyệt

- Mỗi mục có lý do cụ thể: `needs_domain`, `market_unknown`, `brand_type_unknown`, `few_offers`, `hint_only`, `cart_failed`, `unverifiable`, `title_by_model`.
- Long duyệt trong view NocoDB lọc `needs_review = true`: chọn `approve`, `reject` hoặc sửa giá trị rồi `approve`.
- Lần xuất sau lấy cả mục Long đã duyệt. Mục bị `reject` không xuất hiện lại cho đến khi trang nguồn thay đổi.

**Xong khi:** đổi ngưỡng hoặc trọng số trong cấu hình mà không sửa code, và quyết định của Long trong NocoDB được giữ qua các lần chạy.

### C9. Theo dõi, eval và so sánh model (1.5–2 ngày)

- **Báo cáo mỗi lần chạy:** số brand xong và lỗi, số offer trung bình mỗi brand, phần trăm brand đủ 3 offer, phần trăm code được thử giỏ, chi phí trung bình mỗi brand, lỗi theo bước.
- **`pnpm harness eval`** chạy 30 brand mẫu và so với đáp án:
  - Độ đúng của market, brand\_type.
  - Categories: số brand có ít nhất một slug trùng đáp án.
  - Offer: precision (offer đã đăng có trong đáp án) và recall (offer trong đáp án được tìm ra).
  - Số code bịa: phải bằng 0.
- **So sánh model:** chạy eval với từng model (ví dụ Haiku, DeepSeek Flash, Qwen4 qua Synthetic) bằng cách đổi biến môi trường, ra một bảng độ đúng và chi phí. Long chạy trên máy mình với key trong biến môi trường.

#### So sánh model trước khi chạy eval

Khối lượng giả định cho 1000 brand mỗi tháng (ước tính, chưa đo): mỗi brand 4–6 lần gọi một lần (about, categories, trích offer), khoảng 30 nghìn token vào và 3 nghìn token ra. Một nửa số brand chạy thêm agent tìm, khoảng 30 nghìn token vào và 2 nghìn token ra. Tổng khoảng 45 triệu token vào và 4 triệu token ra mỗi tháng, chưa tính cache hay batch. Lần chạy sau chỉ gọi lại trang đã đổi nên rẻ hơn.

| Model | Giá mỗi 1 triệu token (vào / ra) | Chi phí ước tính mỗi tháng | Độ đúng trên trang web thật | Độ đúng điền đủ schema |
| --- | --- | --- | --- | --- |
| [DeepSeek V4.1 Flash](https://api-docs.deepseek.com/quick_start/pricing) | $0.15 / $0.60 giờ thấp điểm, gấp đôi giờ cao điểm | Khoảng $9 (thấp điểm), $18 (cao điểm) | 99.5% | 92.0% (hạng 1) |
| Claude Haiku 5.5 | $0.10 / $0.50, batch giảm 50% | Khoảng $6.5, batch khoảng $3.3 | 95.0% | 86.0% |
| [GPT-6 Luna](https://developers.openai.com/api/docs/pricing.md) | $0.10 / $0.50, batch giảm 50% | Khoảng $6.5, batch khoảng $3.3 | 99.4% | 84.1% |
| [Qwen4 35B-A3B](https://apicostcalc.com/blog/qwen4-35b-a3b-cheap-open-weights-launch.html) | $0.06 / $0.36 (Qwen Cloud) | Khoảng $4 | 98.6% | Chưa có |
| [Gemini 3.1 Flash-Lite](https://aistudio.google.com/docs/pricing) | $0.25 / $1.50, batch giảm 50% | Khoảng $17, batch khoảng $8.6 | Chưa có | Chưa có |
| Claude Sonnet 5.6 (chỉ cho agent tìm thêm) | $2 / $10 | Khoảng $40 nếu chỉ chạy agent, khoảng $130 nếu chạy cả pipeline | 99.7% | Chưa có |

Hai cột độ đúng lấy từ hai bài test công khai tháng 12/2026, không phải dữ liệu của mình. [Bài test trích dữ liệu trên 192 trang web thật](https://webscraping.ai/blog/llm-web-extraction-benchmark) (18/12/2026) đo tỷ lệ trường đúng; bài này chỉ có một lần chạy, mẫu nhỏ, nên các model trên 99% coi như ngang nhau. [Bảng schema extraction của Pydantic](https://pydantic.dev/models/benchmarks/schema_extraction/) (7/12/2026) chỉ tính đạt khi mọi trường đều đúng, nên điểm thấp hơn. Giá Claude theo bảng giá API của Anthropic; các giá khác đọc ngày 26/12/2026 trên trang đã dẫn.

Ưu và nhược điểm khi dùng trong harness:

- **DeepSeek V4.1 Flash:** đứng đầu cả hai bài test, có JSON output và tool call, ngữ cảnh 1 triệu token, cache hit gần như miễn phí. Giờ cao điểm là 8–11 giờ và 13–17 giờ theo giờ Việt Nam các ngày trong tuần, nên lịch n8n chạy ban đêm sẽ ăn giá thấp điểm. Nhược điểm: chế độ JSON không ép đúng schema nên vẫn cần Zod kiểm và gọi lại, máy chủ ở Trung Quốc (dữ liệu là trang brand công khai nên ít rủi ro).
- **Claude Haiku 5.5:** giá thấp, ép đúng schema bằng structured outputs, có batch và cache. Trong bài test trang web, điểm thấp chủ yếu do 4/192 câu trả lời bọc kết quả trong khóa `properties`; dùng structured outputs thật thì lỗi này ít gặp. Nhược điểm: cần provider `@ai-sdk/anthropic` thay vì endpoint tương thích OpenAI để dùng được structured outputs, và nên đặt effort `low` để không tốn token suy nghĩ.
- **GPT-6 Luna:** cùng giá Haiku, ép schema bằng `json_schema`, có batch. Điểm điền đủ schema thấp nhất nhóm (84.1%).
- **Qwen4 35B-A3B:** rẻ nhất và nhanh nhất, mã nguồn mở Apache 2.0, sau này có thể tự chạy trên một GPU 24GB, nên ít phụ thuộc nhà cung cấp nhất. Nhược điểm: mới ra ngày 4/12/2026, ít nhà cung cấp, chưa rõ tool call; trong bài test có một lần dùng hết 16 nghìn token suy nghĩ rồi không trả gì, nên phải giới hạn token suy nghĩ.
- **Gemini 3.1 Flash-Lite:** làm cho tác vụ khối lượng lớn, có search grounding (5.000 lượt miễn phí mỗi tháng, sau đó $14/1.000) có thể thay Brave cho agent tìm thêm. Nhược điểm: giá ra cao hơn nhóm còn lại, chưa có điểm công khai cho việc trích dữ liệu, gói miễn phí dùng dữ liệu để cải thiện sản phẩm.
- **Claude Sonnet 5.6:** chỉ đáng dùng cho agent tìm thêm khi model rẻ tìm không ra, vì đắt gấp khoảng 20 lần.

Ngoài trả theo token, [Synthetic](https://synthetic.new/pricing) có gói Go $9/tháng gồm DeepSeek V4.1 Flash, nhưng trang không ghi rõ hạn mức theo gói, cần kiểm trước khi chọn.

Long đã chốt (26/12/2026): `LLM_MODEL_SMALL` và `LLM_MODEL_AGENT` mặc định là DeepSeek V4.1 Flash chạy qua Synthetic. Gói trả theo tháng nên giờ cao điểm không ảnh hưởng giá; trước khi chạy 1000 brand cần kiểm hạn mức của gói trên trang rate limits của Synthetic, vì trang giá không ghi. Dự phòng khi Synthetic hết hạn mức hoặc lỗi: gọi thẳng API DeepSeek (chạy giờ thấp điểm), chỉ đổi `LLM_BASE_URL` và `LLM_API_KEY`. Eval ở C9 vẫn chạy thêm Claude Haiku 5.5 và Qwen4 35B-A3B trên bộ 30 brand vàng để kiểm lựa chọn này.

**Xong khi:** có bảng so sánh ít nhất 2 model trên 30 brand mẫu và một model được chọn làm mặc định.

### C10. Chạy thử 50 brand (1–2 ngày)

1. Chọn 50 brand thật chưa có trong bộ mẫu, chạy qua n8n như lúc vận hành.
2. Long duyệt toàn bộ đầu ra, kể cả phần đã đăng, và ghi lại lỗi theo loại.
3. Đo thời gian Long bỏ ra để duyệt mỗi brand.
4. Sửa 3–5 lỗi hay gặp nhất, chạy lại eval. Nếu tỉ lệ brand đủ 3 offer còn thấp, bật topup.mode: long\_prompt chỉ cho các brand vẫn thiếu, chạy lại và so chi phí.

**Xong khi:** Long quyết định được có nâng lên 1000 brand mỗi tháng hay không, dựa trên tỉ lệ lỗi, chi phí thật và thời gian duyệt đã đo.

### C11. MCP server cho harness (khoảng 1 ngày)

Mục tiêu: các agent hỗ trợ MCP (Hermes, Claude Code, và harness khác khi có MCP) gọi được harness bằng lời, ví dụ Long nhắn qua Telegram “research 20 link này”. Lô hằng ngày vẫn chạy qua n8n và hàng đợi; MCP server chỉ là một cửa vào thêm, dùng chung hàng đợi và DB.

```mermaid
flowchart LR
  H[Hermes / Claude Code] -->|MCP| M[harness MCP server]
  N[n8n] -->|HTTP| A[harness API]
  M --> Q[(BullMQ)]
  A --> Q
  Q --> W[worker]
  W --> DB[(Postgres)]
  M -->|đọc| DB
```

#### Các tool

| Tool | Đầu vào | Trả về | Ghi chú |
| --- | --- | --- | --- |
| `research_brand` | `link` | `run_id` | Đưa một brand vào hàng đợi |
| `run_batch` | `links[]` (tối đa 50) | `run_id` | Lô lớn hơn thì dùng n8n |
| `get_run` | `run_id` | Trạng thái, số brand xong, số cần duyệt, chi phí | Chỉ đọc |
| `get_brand` | `domain` | Brand info và các offer đã đăng | Chỉ đọc |
| `list_review` | `run_id` tùy chọn | Các mục cần duyệt và lý do | Chỉ đọc. Duyệt vẫn làm trong NocoDB |
| `export` | `run_id` | Đường dẫn tải `offers.csv`, `review.md` | Không import vào coupon-aggregator |

Không có tool nào đổi cấu hình, sửa bảng `exclusive_codes`, duyệt offer hay import. Những việc đó vẫn do Long làm.

```ts
// src/mcp.ts (rút gọn)
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const server = new McpServer({ name: "brand-offer-harness", version: "1.0.0" });

server.tool("research_brand", { link: z.string().url() }, async ({ link }) => {
  const runId = await enqueue([link], "mcp");
  return { content: [{ type: "text", text: JSON.stringify({ run_id: runId }) }] };
});

server.tool("get_run", { run_id: z.string() }, async ({ run_id }) => ({
  content: [{ type: "text", text: JSON.stringify(await runSummary(run_id)) }],
}));
// run_batch, get_brand, list_review, export tương tự
```

- **Cách chạy:** `pnpm harness mcp --stdio` khi dùng trên máy (Claude Code), hoặc HTTP trên Dokploy cho Hermes. Bản HTTP đặt sau Cloudflare Tunnel hoặc chỉ mở trong mạng nội bộ, và cần header `Authorization: Bearer <MCP_TOKEN>`.
- **Giới hạn:** tối đa 50 link một lần gọi và 200 link mỗi ngày qua MCP, để một agent lỗi không đẩy hàng nghìn job.
- **Agent tìm thêm (C6) cũng có thể dùng MCP theo chiều ngược lại:** nối tới một MCP server web search có sẵn qua MCP client của AI SDK, thay cho tự viết hàm `search()`. Chọn qua `SEARCH_PROVIDER=mcp` và `SEARCH_MCP_URL`. Danh sách domain bị chặn vẫn áp lên kết quả.

**Xong khi:** từ Claude Code (stdio) và từ Hermes (HTTP), gọi `research_brand` rồi `get_run` ra đúng kết quả như chạy CLI; gọi không có token bị từ chối; vượt 50 link bị từ chối.

## 9. Rào chắn an toàn và quy tắc

Các quy tắc này nằm trong code, không chỉ trong prompt. Mỗi quy tắc có ít nhất một test.

| Quy tắc | Cách code bảo đảm |
| --- | --- |
| Không mở affiliate link, không tạo click giả | `resolveLink` chỉ đọc tham số. `assertAllowed` chặn mọi domain theo dõi affiliate ở tầng HTTP |
| Không bấm “Show code” trên coupon site | Parser chỉ đọc HTML có sẵn. Playwright không được dùng trên coupon site |
| Chỉ dùng coupon site đã đồng ý | `hints.<site>.enabled` mặc định `false`. `DISABLED_COUPON_SITES` bị chặn ở cả HTTP và agent |
| Tôn trọng robots.txt và tốc độ | Đọc robots.txt trước lần đầu, `per_domain_rps` và `min_interval_s` áp ở `net/http.ts` |
| Không bịa code | `quote` phải nằm nguyên văn trong trang đã tải, `code` phải nằm trong `quote` |
| Không nhập thông tin cá nhân khi thử giỏ | Script thử giỏ không có trường email, địa chỉ, thẻ. Playwright dừng khi trang đòi các trường này |
| Không thanh toán, không tạo tài khoản | Không gọi endpoint checkout hay đăng ký. Playwright có danh sách nút cấm bấm (Pay, Place order, Sign up, Create account) |
| Không vượt CAPTCHA | Gặp CAPTCHA hoặc trang chặn bot thì ghi `unverifiable` và dừng |
| Giới hạn chi phí | `max_calls_per_brand`, `max_tool_calls`, `max_search_queries`. Vượt thì dừng bước đó và ghi lý do |
| Không lộ key | Key chỉ ở biến môi trường. Logger che mọi header `authorization` và tham số có tên `key`, `token` |
| Không tự đăng | Harness chỉ xuất file. Long là người import vào coupon-aggregator |

Danh sách domain theo dõi affiliate và danh sách coupon site đang tắt nằm trong `config/blocklists.json`, để thêm domain mới không cần sửa code.

## 10. Tiêu chí xong và kiểm thử

### Tiêu chí theo giai đoạn

| Giai đoạn | Đạt khi |
| --- | --- |
| 1 | 30 brand mẫu chạy bằng một lệnh. market và brand\_type đúng ít nhất 27/30, categories đúng ít nhất 24/30. Không có code bịa. `offers.csv` import vào coupon-aggregator không lỗi |
| 2 | Script thử được ít nhất 70% số code trên brand mẫu. Không ghi `cart_failed` vì lỗi kỹ thuật. Lô 50 link chạy qua n8n không cần người |
| 3 | Ít nhất 80% brand mẫu có đủ 3 offer dùng được (con số mục tiêu, cần xác nhận sau C10). Precision của offer đã đăng từ 90% trở lên. Có bảng so sánh model và chi phí thật mỗi brand |

Các ngưỡng trên là mục tiêu ban đầu. Long chỉnh lại sau khi thấy kết quả thật của C9 và C10.

### Loại test

- **Unit test với fixture:** `resolveLink` cho từng dạng link (UpPromote, GoAffPro, Awin, ShareASale, Impact), lọc regex, kiểm `quote` và `code`, khử trùng, title, validate, bảng điểm.
- **Test parser:** mỗi parser của Tenereteam, HotDeals và từng loại thử giỏ có HTML hoặc JSON lưu sẵn, gồm cả trường hợp code đúng, code sai và trang lạ.
- **Test rào chắn:** request tới domain affiliate bị chặn, request tới coupon site đang tắt bị chặn, Playwright dừng khi gặp ô email.
- **Eval:** `pnpm harness eval` trên 30 brand mẫu, chạy trước mỗi lần đổi prompt, model hoặc bảng điểm.
- **Không gọi mạng trong CI:** test dùng fixture. Eval và chạy thử thật chỉ chạy tay.

### Gợi ý cách giao việc cho coding agent

Mỗi cụm C0–C10 là một issue hoặc một lần giao việc. Trong mỗi lần giao, đưa cho agent mục tương ứng của spec này, mục 5 (dữ liệu) và mục 9 (rào chắn), và yêu cầu agent viết test trước khi viết code. Cụm sau chỉ bắt đầu khi tiêu chí “Xong khi” của cụm trước đã đạt.

## 11. Câu hỏi còn mở

| Câu hỏi | Ảnh hưởng tới | Ai trả lời, khi nào |
| --- | --- | --- |
| Enum thật trong repo coupon-aggregator là gì? | Toàn bộ schema và CSV | Đã trả lời 26/12/2026, xem mục 5 |
| Importer nhận category dạng slug hay tên? | `export/csv.ts` | Đã trả lời 26/12/2026: tên hiển thị. about đã chốt 26/12/2026 (2–3 câu, 300–500 ký tự, chữ thường). logo: harness chỉ ghi URL ảnh gốc, coupon-aggregator tự tải về và lưu lên R2 (Long xác nhận 26/12/2026). Migration 0022–0024 không đổi tên category (Long xác nhận 26/12/2026), nên dùng 43 tên trong drizzle/0018. |
| Có dùng prompt tìm coupon cũ (chế độ `long_prompt`) không? | Chi phí và độ phủ ở C6 | Đã chốt: bounded trước, xét long\_prompt sau C10 |
| Dùng dịch vụ web search nào cho agent? | Cài đặt và chi phí C6 | Đã chốt: Brave mặc định, Serper dự phòng (xem C6) |
| Response của `/cart.js` báo code áp dụng bằng trường nào? | `verify/shopify.ts` | Đã trả lời 26/12/2026: discount\_codes\[\].applicable kèm total\_discount lớn hơn 0 (thử trên 6 store) |
| Thử giỏ từ IP của VPS có bị chặn nhiều không? | Có cần proxy nhà mạng hay chạy trên máy Long | Đo ở C5 |
| Model nào làm mặc định? | Chi phí và độ đúng | Đã chốt 26/12/2026: DeepSeek V4.1 Flash qua Synthetic; eval C9 vẫn so với Haiku 5.5 và Qwen4 |
| Ngưỡng đăng 0.6 và các trọng số có hợp không? | Số offer tự đăng và số mục cần duyệt | Sau C10 |

### Nguồn

- [Shopify changelog: discounts trên /cart/update.js](https://shopify.dev/changelog/cart-ajax-api-discounts-support-on-cartupdatejs)
- [WooCommerce Store API: Cart](https://developer.woocommerce.com/docs/apis/store-api/resources-endpoints/cart)
- [BigCommerce Storefront API: Checkout Coupons](https://developer.bigcommerce.com/docs/rest-storefront/checkouts/checkout-coupons)
- [Adobe Commerce GraphQL: applyCouponToCart](https://developer.adobe.com/commerce/webapi/graphql/schema/cart/mutations/apply-coupon)
- [Tài liệu harness: giới thiệu và kế hoạch](https://claude.ai/artifact/5uxFdD6EzxfSwGUxmFZwbh)
