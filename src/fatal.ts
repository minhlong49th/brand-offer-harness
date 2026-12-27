/**
 * Mã thoát theo loại lỗi khi một lệnh chạy lâu (api, worker) chết, để đọc được nguyên nhân từ trạng thái container
 * khi không xem được log: 21 cổng đã bị dùng · 22 bị từ chối kết nối · 23 không tìm thấy host · 24 cấu hình sai
 * · 26 thiếu module · 27 sai mật khẩu Redis hoặc Postgres · 28 hết thời gian kết nối · 29 kết nối bị ngắt · 30 Redis đóng kết nối · 31 REDIS_URL không đọc được · 25 lỗi khác. (20 là API_TOKEN, ở cli.ts.)
 */
export function fatalCode(e: unknown): number {
  const err = e as { code?: string; name?: string; message?: string; cause?: { code?: string } };
  const code = err?.code ?? err?.cause?.code ?? "";
  const msg = String(err?.message ?? e);
  if (/REDIS_URL/.test(msg) || code === "ERR_INVALID_URL") return 31;
  if (code === "EADDRINUSE") return 21;
  if (code === "ECONNREFUSED") return 22;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return 23;
  if (err?.name === "ZodError" || /config|harness\.yaml|Missing or invalid env/i.test(msg)) return 24;
  if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") return 26;
  if (code === "28P01" || /WRONGPASS|NOAUTH|invalid password|password authentication failed/i.test(msg)) return 27;
  if (code === "ETIMEDOUT" || /ETIMEDOUT|timed out/i.test(msg)) return 28;
  if (code === "ECONNRESET" || code === "EPIPE") return 29;
  if (/Connection is closed|Stream isn't writeable/i.test(msg)) return 30;
  return 25;
}
