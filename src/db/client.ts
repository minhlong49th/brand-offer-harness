import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";
import { pgStore, type Db, type Store } from "./store.js";
import { dbSink } from "./sink.js";
import type { CallSink } from "../llm/gateway.js";

/** Store Postgres khi có DATABASE_URL; trả kèm hàm đóng kết nối. */
export function openPgStore(url: string): { store: Store; sink: CallSink; db: Db; close: () => Promise<void> } {
  const client = postgres(url, { max: 5 });
  const db = drizzle(client, { schema }) as unknown as Db;
  return { store: pgStore(db), sink: dbSink(db), db, close: () => client.end() };
}
