# brand-offer-harness

Harness research brand và offer từ affiliate link cho coupon-aggregator. Spec: "Spec triển khai harness research brand và offer" (claude.ai).

## Trạng thái

- **C0 (đang làm):** `config/enums.json` lấy từ repo coupon-aggregator; `eval/gold/` có 30 file đáp án nháp, offer chưa được Long duyệt.
- **C1 (xong khung):** Zod schema (`src/schema.ts`), 12 bảng Drizzle (`src/db/schema.ts`, migration trong `drizzle/`), loader `harness.yaml` kiểm bằng Zod, `net/http.ts` với giới hạn tốc độ theo domain, cookie jar riêng, kiểm từng bước redirect, chặn domain theo dõi affiliate, tham số affiliate và IP nội bộ. Gateway gọi model trong `src/llm/gateway.ts`.
- **C2 (code bước 1–5):** `resolve-link.ts` (không mở link affiliate), `probe.ts` (nền tảng, tiền tệ gốc tách khỏi tiền tệ hiển thị theo IP), `decide.ts` (market, brand_type), `brand-info.ts` (tên, logo đạt yêu cầu importer), `collect-pages.ts`. Chạy thử: `pnpm harness brand <link>`, `pnpm harness probe-fixtures`.
- **C3–C4:** chưa làm.

## Chạy

```bash
pnpm install
pnpm test          # 51 test, gồm migration chạy trên PGlite
pnpm typecheck
pnpm harness check-config
docker compose -f docker-compose.dev.yml up -d && pnpm db:migrate
```

Biến môi trường xem `.env.example`. Key chỉ để trong `.env` trên máy, không commit.
