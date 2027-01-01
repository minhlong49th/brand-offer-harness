# Workflow Hermes: sheet → harness → bulk-import → sheet

`affiliate_pipeline.py` chạy trong Hermes Agent bằng một cron job kiểu chỉ chạy script, không gọi model. Mỗi lần chạy
(tick) làm một việc rồi thoát:

1. Cập nhật các Agent Import đã gửi: `saved` thành `Đã import`, `rejected` thành `Bị từ chối`, `expired` thành `Hết hạn`.
2. Nếu có lô harness đang chạy: gọi `get_run`. Khi lô xong, lấy `offers.csv` và `results.json` bằng `get_run_file`, chạy
   `check_sheet`, bỏ dòng lỗi (logo và about của dòng bị bỏ chuyển sang dòng còn lại của cùng brand), gọi `send_sheet`, rồi ghi
   kết quả từng brand vào sheet.
3. Nếu không có lô nào: chọn tối đa 50 brand approved chưa chạy (`Note` trống, có `Link affiliate`, `Harness Status` trống)
   và gọi `run_batch`. Hết brand mới thì chạy lại brand `Lỗi` một lần.

Run đã có sẵn của harness, ví dụ run `reuse` dùng lại dữ liệu dev (`docs/moi-truong-dev-prod.md`), được xếp hàng bằng
`python ~/.hermes/scripts/affiliate_pipeline.py --adopt-run <run_id> ...`. Khi còn run trong hàng, bước 3 nhận run đó thay cho
chọn brand mới, chỉ lấy brand có `Harness Status` còn trống, và tick sau gửi đi như bước 2.

Khi worker production tự dùng lại brand dev (bảng `dev_reuse`), lô thường không cần `--adopt-run`: brand nào trong kết quả có dòng
review "reused from dev database" thì Harness Note cũng ghi "(dùng lại từ dev)".

Script không bao giờ đọc ba cột `Link Login`, `User`, `Pass`, và chỉ ghi vào 4 cột `Harness Status`, `Harness Run`,
`Harness Updated`, `Harness Note`. Chuyện lạ ghi vào `~/.hermes/pipeline/anomalies.jsonl`.

## Cài

1. Chép `affiliate_pipeline.py` vào `~/.hermes/scripts/` (Hermes chỉ chạy script trong thư mục này).
2. Cài skill Google Workspace của Hermes và đăng nhập với quyền Sheets:
   `hermes skills install official/productivity/google-workspace`. Tài khoản đó cần quyền Editor trên sheet.
3. Thêm vào `~/.hermes/.env`:

   ```bash
   HARNESS_MCP_URL=http://<tên-container-mcp>:3001/mcp
   HARNESS_MCP_TOKEN=...            # trùng MCP_TOKEN của harness
   EVERYDAY_AUDIT_TOKEN=vsk_...     # key agent của coupon-aggregator
   PIPELINE_SHEET_ID=1vzNuyufc6t6VMUwVaT-jJRmQaGo2afSMG_1nTvAoTuc
   PIPELINE_MAX_WAITING=20          # bằng giới hạn import chờ duyệt trên web
   ```

   Tuỳ chọn: `BULK_IMPORT_URL` (mặc định https://everydayaudit.com/api/mcp), `PIPELINE_BATCH_SIZE` (50),
   `PIPELINE_TABS` (danh sách tab cách nhau bằng dấu phẩy; mặc định 27 tab hiện có), `PIPELINE_STATE_DIR`
   (mặc định `~/.hermes/pipeline`), `PIPELINE_GAPI` (lệnh gọi `google_api.py` của skill).
4. Thêm 4 cột Harness vào các tab: `python ~/.hermes/scripts/affiliate_pipeline.py --init-columns`. Lệnh này chỉ ghi dòng
   tiêu đề, ngay sau cột cuối có tiêu đề.
5. Thử: `python ~/.hermes/scripts/affiliate_pipeline.py --dry-run --limit 3`, rồi chạy không có `--dry-run` vài lần.
6. Hẹn giờ:

   ```bash
   hermes cron create "every 30m" --no-agent --script affiliate_pipeline.py --deliver telegram --name affiliate-pipeline
   ```

Trước khi deploy harness, tạm dừng job (`hermes cron pause <job_id>`) và chờ lô đang chạy xong.

## Test

```bash
python3 hermes/test_affiliate_pipeline.py
```
