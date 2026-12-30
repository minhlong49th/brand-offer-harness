import postgres from "postgres";

/**
 * SQL tự do cho agent, chỉ đọc. An toàn nằm ở ba lớp: user Postgres chỉ có SELECT (docs/readonly-user.sql),
 * giao dịch READ ONLY với statement_timeout, và câu lệnh chỉ được là một SELECT hoặc WITH.
 */
export const MAX_ROWS = 200;

export function checkQuery(q: string): string | null {
  const s = q.trim().replace(/;\s*$/, "");
  if (!s) return "empty query";
  if (s.length > 8000) return "query is longer than 8000 characters";
  if (!/^(select|with)\b/i.test(s)) return "only SELECT or WITH queries are allowed";
  // Dấu ; giữa câu là nhiều câu lệnh; bỏ qua ; nằm trong chuỗi '...'.
  if (/;/.test(s.replace(/'(?:[^']|'')*'/g, "''"))) return "one statement per call";
  return null;
}

export type RoQuery = (q: string) => Promise<{ rows: Record<string, unknown>[]; truncated: boolean }>;

export function makeRoQuery(url: string, timeoutMs = 15000): { query: RoQuery; close: () => Promise<void> } {
  const client = postgres(url, { max: 2, idle_timeout: 60 });
  const query: RoQuery = async q => {
    const bad = checkQuery(q);
    if (bad) throw new Error(bad);
    const s = q.trim().replace(/;\s*$/, "");
    const rows = await client.begin("read only", async tx => {
      await tx.unsafe(`SET LOCAL statement_timeout = ${Math.trunc(timeoutMs)}`);
      return tx.unsafe(`SELECT * FROM (${s}) AS agent_q LIMIT ${MAX_ROWS + 1}`);
    }) as unknown as Record<string, unknown>[];
    return { rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS };
  };
  return { query, close: () => client.end() };
}
