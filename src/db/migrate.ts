/**
 * Chạy migration trong thư mục drizzle/ và in lỗi rõ ràng (drizzle-kit migrate nuốt lỗi kết nối).
 * Không in mật khẩu. Mã thoát cho biết loại lỗi, để xem được cả khi không đọc được log:
 *   0 xong · 10 thiếu DATABASE_URL · 11 không tìm thấy host · 12 bị từ chối kết nối
 *   13 sai user hoặc mật khẩu · 14 database không tồn tại · 15 hết thời gian chờ
 *   16 lỗi SQL trong migration · 17 DATABASE_URL sai định dạng · 18 DATABASE_URL khác HARNESS_DB_NAME · 1 lỗi khác
 */
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

export function describeUrl(raw: string | undefined): { ok: boolean; text: string } {
  if (!raw) return { ok: false, text: "DATABASE_URL chưa được đặt" };
  try {
    const u = new URL(raw);
    const db = u.pathname.replace(/^\//, "") || "(trống)";
    return { ok: true, text: `host=${u.hostname} port=${u.port || "5432"} db=${db} user=${decodeURIComponent(u.username) || "(trống)"}` };
  } catch {
    return { ok: false, text: "DATABASE_URL không đọc được như một URL" };
  }
}

export function exitCodeFor(e: unknown): number {
  const err = e as { code?: string; message?: string; cause?: { code?: string } };
  const code = err?.code ?? err?.cause?.code;
  const msg = String(err?.message ?? "");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return 11;
  if (code === "ECONNREFUSED") return 12;
  if (code === "28P01" || code === "28000") return 13;
  if (code === "3D000") return 14;
  if (code === "ETIMEDOUT" || code === "CONNECT_TIMEOUT" || /timeout/i.test(msg)) return 15;
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return 16;
  return 1;
}

const RETRYABLE = new Set([11, 12, 15]);

async function main(): Promise<number> {
  const raw = process.env.DATABASE_URL;
  const d = describeUrl(raw);
  if (!raw) { console.error(`[migrate] ${d.text}`); return 10; }
  if (!d.ok) { console.error(`[migrate] ${d.text}`); return 17; }
  console.log(`[migrate] kết nối ${d.text}`);
  const want = process.env.HARNESS_DB_NAME;
  const dbName = decodeURIComponent(new URL(raw).pathname.replace(/^\//, ""));
  if (want && dbName !== want) { console.error(`[migrate] DATABASE_URL trỏ tới database "${dbName}" nhưng HARNESS_DB_NAME là "${want}"; không chạy migration`); return 18; }
  let last = 1;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const sql = postgres(raw, { max: 1, connect_timeout: 10, onnotice: () => {} });
    try {
      await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
      console.log("[migrate] xong");
      await sql.end({ timeout: 5 });
      return 0;
    } catch (e) {
      last = exitCodeFor(e);
      const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
      const why = err?.cause?.message ?? err?.message ?? String(e);
      const code = err?.cause?.code ?? err?.code ?? "";
      console.error(`[migrate] lần ${attempt} lỗi (mã ${last}): ${code} ${String(why).split(raw).join("[DATABASE_URL]")}`);
      await sql.end({ timeout: 2 }).catch(() => {});
      if (!RETRYABLE.has(last) || attempt === 5) break;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  return last;
}

if (process.argv[1] && /migrate\.ts$/.test(process.argv[1])) {
  main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });
}
