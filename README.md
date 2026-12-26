# brand-offer-harness

Harness research brand và offer từ affiliate link cho coupon-aggregator. Spec: "Spec triển khai harness research brand và offer" (claude.ai).

## Trạng thái

- **C0 (đang làm):** `config/enums.json` lấy từ repo coupon-aggregator; `eval/gold/` có 30 file đáp án nháp, offer chưa được Long duyệt.
- **C1 (xong khung):** Zod schema (`src/schema.ts`), 12 bảng Drizzle (`src/db/schema.ts`, migration trong `drizzle/`), loader `harness.yaml` kiểm bằng Zod, `net/http.ts` với giới hạn tốc độ theo domain, cookie jar riêng, kiểm từng bước redirect, chặn domain theo dõi affiliate, tham số affiliate và IP nội bộ. Gateway gọi model trong `src/llm/gateway.ts`.
- **C2 (code bước 1–5):** `resolve-link.ts` (không mở link affiliate), `probe.ts` (nền tảng, tiền tệ gốc tách khỏi tiền tệ hiển thị theo IP), `decide.ts` (market, brand_type), `brand-info.ts` (tên, logo đạt yêu cầu importer), `collect-pages.ts`. Chạy thử: `pnpm harness brand <link>`, `pnpm harness probe-fixtures`.
- **C3 (code xong, chưa chạy với model thật):** gateway gọi model qua API tương thích OpenAI, prompt trong `prompts/`, trích offer có kiểm quote và code nằm nguyên văn trên trang, about theo luật SEO (viết lại một lần rồi vào review), categories chỉ nhận tên trong nhóm của brand_type. Chạy thử: `pnpm harness research <link>` với biến LLM_* trong `.env`.
- **C4 (code xong, chưa chạy thật):** `run-brand.ts` nối C2, C3 với khử trùng, bảng điểm, title theo template và chọn offer (ngưỡng 0.6, tối đa 8 offer, 5 code). `export/csv.ts` ghi 18 cột theo importer, logo và about chỉ ở dòng đầu; `validate-offer.ts` kiểm từng dòng; `review.md` liệt kê brand cần duyệt. Chạy: `pnpm harness run gold` hoặc `pnpm harness run links.txt`, kết quả ở `eval/runs/<thời điểm>/`.
- **Lưu và chạy lại:** có `DATABASE_URL` thì lần chạy ghi runs, brands, pages, candidates, offers, offer_scores, llm_calls vào Postgres (`src/db/store.ts`). Trang không đổi sha256 thì dùng lại ứng viên lần trước, không gọi model. Brand đã có thì giữ about và categories cũ. Code Long nhập vào bảng `exclusive_codes` (sửa được trong NocoDB) luôn được thêm với điểm 1. Offer loại other được model viết title, title có code thì bị bỏ.
- **Chưa làm:** C5 trở đi (thử giỏ, lịch chạy, agent tìm thêm, chấm điểm chi tiết, eval).

## Chạy

```bash
pnpm install
pnpm test          # 67 test, gồm migration chạy trên PGlite
pnpm typecheck
pnpm harness check-config
docker compose -f docker-compose.dev.yml up -d && pnpm db:migrate
```

Biến môi trường xem `.env.example`. Key chỉ để trong `.env` trên máy, không commit.
