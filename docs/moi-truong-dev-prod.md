# Tách dev và production, dùng lại dữ liệu dev

Long chọn ngày 01/01/2027: production chạy trên một database mới (`harness_prod`). Dev (staging) là một environment riêng
trong project Dokploy `brand-offer-harness`, có Postgres và Redis riêng; dữ liệu của database hiện tại (lô 1 đến 8 của tháng
12/2026 và các lô Hermes sáng 01/01) được chép sang database `harness_dev` của staging. Brand dev đủ thông tin và còn offer dùng được sau khi kiểm lại thì được gửi vào
production mà không chạy lại; brand thiếu hoặc sai thì Hermes chạy lại như brand mới.

Lý do: khi trang brand không đổi, harness dùng lại ứng viên của lần chạy trước (`skip_if_unchanged`), giữ about và category
cũ, và so offer mới với mọi offer cũ của brand. Để dev và production chung một database thì dữ liệu thử đi thẳng vào
production, và báo cáo ngưỡng 0.6 trộn cả kết quả chạy thử.

## Hai môi trường

| | Production | Staging (dev) |
|---|---|---|
| Environment Dokploy | `production` | `staging` |
| Compose | compose hiện tại | `harness-dev` |
| Nhánh | `main`, tắt deploy tự động | `develop`, deploy tự động |
| Postgres | service hiện tại, database `harness_prod` (mới) | service `harness-db-staging`, database `harness_dev` (chép từ database hiện tại) |
| Redis | service hiện tại | service `harness-redis-staging` |
| MCP token | token hiện tại, Hermes trỏ vào đây | token khác, không gắn domain, không nối Hermes |
| Biến mới | `HARNESS_ENV=prod`, `HARNESS_DB_NAME=harness_prod` | `HARNESS_ENV=dev`, `HARNESS_DB_NAME=harness_dev` |

Host nội bộ của Postgres và Redis staging xem ở trang từng service trong Dokploy; user chỉ đọc của staging tạo lại theo
`docs/readonly-user.sql` trên `harness_dev`. `HARNESS_DB_NAME`: khi đặt, worker, api, mcp và migrate dừng nếu DATABASE_URL trỏ tới database khác tên (migrate thoát mã 18).
Volume `out` là volume riêng của từng compose.

## Các bước chuyển

Thay `<owner>` bằng user chủ database và `<db dev>` bằng tên database hiện tại (phần sau dấu `/` cuối của DATABASE_URL).
Không dán mật khẩu vào chat.

1. **Dừng Hermes:** `hermes cron pause <job_id>`, rồi chờ `python ~/.hermes/scripts/affiliate_pipeline.py --status` báo
   "Lô đang chạy: không".
2. **Sao lưu** trong terminal của service PostgreSQL: `pg_dump -U <owner> -d <db dev> -Fc -f /tmp/harness-dev-20270101.dump`.
3. **Tạo database production:** `psql -U <owner> -d <db dev> -c 'CREATE DATABASE harness_prod'`. Tạo user chỉ đọc cho nó
   theo `docs/readonly-user.sql`, với tên user mới (ví dụ `harness_prod_ro`) và `harness_prod`.
4. **Đổi Environment của compose production:** DATABASE_URL trỏ tới `harness_prod`, DATABASE_URL_RO trỏ tới user chỉ đọc mới,
   thêm `HARNESS_ENV=prod`, `HARNESS_DB_NAME=harness_prod` và tạm thêm `DEV_DATABASE_URL` trỏ tới `harness_dev` trên
   Postgres staging (hoặc tới `<db dev>`, bản gốc vẫn còn trên service production). Tắt Autodeploy.
   Deploy: service migrate tạo bảng trong `harness_prod`.
5. **Chép dữ liệu của Long** trong terminal worker production: `pnpm -s harness seed-prod`. Lệnh chép exclusive_codes,
   brand_inputs, ngưỡng đang dùng, brand đã duyệt (reviewed) và offer có quyết định approve hoặc reject. Chạy lại không tạo trùng.
6. **Xem trước:** `pnpm -s harness reuse --dry-run`. Lệnh in số brand dùng được và lý do chạy lại, ghi
   `out/reuse/plan-<thời điểm>.md`; không gọi mạng, không ghi database.
7. **Dùng lại từng lô 50 brand:** `pnpm -s harness reuse`. Mỗi lần gọi kiểm lại tối đa 50 brand (thử giỏ các mã, tải lại trang
   các deal), ghi brand và offer còn dùng được vào `harness_prod`, tạo một run `source = reuse` có offers.csv như lô thường và
   in `run_id`. Gọi lại đến khi `left` bằng 0. Brand đã quyết định nằm trong `out/reuse/state.json`; brand cần chạy lại nằm trong
   `out/reuse/rerun-links.txt`.
8. **Gửi qua Hermes:** `python ~/.hermes/scripts/affiliate_pipeline.py --adopt-run <run_id> [<run_id> ...]`, rồi
   `hermes cron resume <job_id>`. Mỗi tick nhận một run trong hàng, chỉ lấy brand có Harness Status còn trống trên sheet, gửi
   send_sheet và ghi "(dùng lại từ dev)" vào Harness Note. Hết hàng thì Hermes quay lại chọn brand mới như cũ, gồm cả brand
   cần chạy lại.
9. **Dọn:** khi `reuse` báo `left: 0` và mọi run đã gửi, xóa `DEV_DATABASE_URL` khỏi compose production.
10. **Staging (đã tạo 01/01/2027):** environment `staging` có `harness-db-staging`, `harness-redis-staging` và compose
    `harness-dev`. Còn lại: chép database hiện tại sang `harness_dev` (`pg_dump -Fc` trên Postgres production,
    `pg_restore --no-owner` vào `harness_dev`), gắn nguồn GitHub nhánh `develop` và `./docker-compose.yml`, điền Environment
    như bảng trên, deploy, rồi bật Autodeploy. Staging không dùng chung database với production nên deploy được trước các
    bước 1 đến 9. Thử nghiệm gửi vào staging của coupon-aggregator bằng tay, hoặc bằng một bản sao sheet.

## Dùng lại tự động trong worker (thay cho bước 6 đến 9)

Long chọn ngày 01/01/2027 (giữ production trên database `harness`, không tạo `harness_prod`): thay vì chạy `harness reuse`
nhiều lần rồi `--adopt-run`, worker production tự dùng lại brand dev khi Hermes gửi tới link đó lần đầu.

1. **Chụp một lần:** deploy production có `DEV_DATABASE_URL` trỏ tới `harness_dev`. Khi khởi động, worker thấy bảng `dev_reuse`
   còn trống thì đọc database dev một lần, phân loại theo luật ở mục dưới (không gọi mạng) và ghi vào `dev_reuse`: brand đủ thông
   tin là `pending`, brand thiếu hoặc sai là `rerun`, brand production đã chạy là `skipped`. Log worker ghi
   "dev reuse snapshot taken". Từ đó worker không đọc database dev nữa: xóa `DEV_DATABASE_URL` khỏi compose production được
   ngay, và dữ liệu thử trên staging sau này không vào production.
2. **Bật lại cron Hermes** như cũ. Không cần `--adopt-run`.
3. **Khi gặp link `pending`:** worker kiểm lại offer dev (thử giỏ các mã, tải lại trang deal, mã riêng của Long giữ nguyên).
   Còn offer thì ghi brand và offer vào production và trả kết quả như một brand chạy xong, không gọi LLM; Hermes ghi
   "(dùng lại từ dev)" vào Harness Note. Hết offer hoặc lỗi thì chạy đầy đủ như brand mới. Mỗi link chỉ xét một lần, nên lần
   kiểm lại định kỳ sau này luôn chạy đầy đủ. Lỗi khi tra bảng `dev_reuse` không làm hỏng brand: worker chạy đầy đủ.
4. **Tự dừng:** khi không còn dòng `pending`, log worker ghi "dev reuse finished" và worker thôi tra bảng.
5. **Xem tiến độ** trong terminal worker: `cd /app && pnpm -s harness dev-reuse status` (số dòng theo trạng thái và lý do).

Dùng một trong hai cách: `harness reuse` dừng với lỗi khi bảng `dev_reuse` đã có dữ liệu.

## Dùng lại theo luật nào

- Brand dùng lại khi có market, brand_type, một category hợp brand_type, logo, about đúng luật (brand đã duyệt thì chỉ cần có),
  trang chủ không bị chặn, và còn ít nhất một offer sau các bước dưới.
- Offer xét: đang active và đăng, không bị reject, chưa hết hạn; deal chỉ khi thấy trên chính site brand; dòng CSV qua kiểm tra
  của code hiện tại.
- Kiểm lại: code phải áp được trong giỏ, deal phải còn trên trang. Mã riêng của Long giữ nguyên, không thử giỏ.
- Không chép pages và candidates sang production, nên lần chạy sau của production trích offer bằng code hiện tại.

## Quy trình sau khi tách

1. Mỗi chức năng làm trên nhánh riêng, PR vào `develop`; compose dev deploy tự động và chạy migration trên database dev trước.
2. Thử trên dev (gold set, một lô nhỏ, import staging nếu cần).
3. PR từ `develop` vào `main`.
4. Dừng cron Hermes, chờ lô đang chạy xong, deploy tay compose production, bật lại cron.
