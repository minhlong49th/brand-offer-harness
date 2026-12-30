-- User Postgres chỉ đọc cho agent (MCP tool sql_query, hoặc một Postgres MCP khác).
-- Chạy một lần bằng user chủ của database harness (ví dụ trong terminal của service PostgreSQL trên Dokploy: psql -U <user chủ> -d <tên database>).
-- Thay <mật khẩu> bằng mật khẩu bạn tự đặt, <tên database> và <user chủ> bằng giá trị của DATABASE_URL hiện tại.
-- Không dán mật khẩu này vào chat.

CREATE ROLE harness_ro LOGIN PASSWORD '<mật khẩu>';
GRANT CONNECT ON DATABASE "<tên database>" TO harness_ro;
GRANT USAGE ON SCHEMA public TO harness_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO harness_ro;
-- Bảng mới do migration sau này tạo (bằng user chủ) cũng cho harness_ro đọc.
ALTER DEFAULT PRIVILEGES FOR ROLE "<user chủ>" IN SCHEMA public GRANT SELECT ON TABLES TO harness_ro;
-- Thêm một lớp an toàn: mọi giao dịch của user này chỉ đọc, và câu lệnh dừng sau 30 giây.
ALTER ROLE harness_ro SET default_transaction_read_only = on;
ALTER ROLE harness_ro SET statement_timeout = '30s';

-- Kiểm tra (phải báo lỗi "permission denied" hoặc "read-only transaction"):
--   psql "postgres://harness_ro:<mật khẩu>@<host>:5432/<tên database>" -c "DELETE FROM runs"
-- Rồi đặt trong Environment của compose harness trên Dokploy:
--   DATABASE_URL_RO=postgres://harness_ro:<mật khẩu>@<host nội bộ của Postgres>:5432/<tên database>
