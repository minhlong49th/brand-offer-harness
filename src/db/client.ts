import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";
import { pgStore, type Db, type Store } from "./store.js";
import { dbSink } from "./sink.js";
import type { CallSink } from "../llm/gateway.js";

/** Tên database trong một URL Postgres, hoặc null khi URL không đọc được. */
export function dbNameOf(url: string): string | null {
  try { return decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) || null; } catch { return null; }
}

/**
 * Chặn trỏ nhầm môi trường: khi HARNESS_DB_NAME được đặt (ví dụ harness_prod trên compose production), DATABASE_URL phải
 * trỏ tới đúng database đó. Chỉ báo tên database, không in URL hay mật khẩu.
 */
export function checkDbName(url: string, expected = process.env.HARNESS_DB_NAME): void {
  if (!expected) return;
  const name = dbNameOf(url);
  if (name !== expected) throw new Error(`DATABASE_URL trỏ tới database "${name ?? "(không đọc được)"}" nhưng HARNESS_DB_NAME là "${expected}" (HARNESS_ENV=${process.env.HARNESS_ENV ?? "?"}). Dừng để không ghi nhầm môi trường.`);
}

/** Store Postgres khi có DATABASE_URL; trả kèm hàm đóng kết nối. checkName=false chỉ cho lệnh đọc DB khác (reuse, seed-prod). */
export function openPgStore(url: string, opts: { checkName?: boolean } = {}): { store: Store; sink: CallSink; db: Db; close: () => Promise<void> } {
  if (opts.checkName !== false) checkDbName(url);
  const client = postgres(url, { max: 5 });
  const db = drizzle(client, { schema }) as unknown as Db;
  return { store: pgStore(db), sink: dbSink(db), db, close: () => client.end() };
}
