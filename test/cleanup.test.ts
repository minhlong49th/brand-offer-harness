import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cleanupTemp } from "../src/maintenance/cleanup.js";
import { makeMcpServer } from "../src/mcp.js";
import { PARTIAL_FILE, readPartial } from "../src/run.js";

process.env.HARNESS_CONFIG = "config/harness.yaml";

const NOW = Date.now();
const H = 3_600_000;
/** Đặt thời gian sửa cho file hay cả cây thư mục. */
function age(p: string, hours: number) {
  const t = new Date(NOW - hours * H);
  if (statSync(p).isDirectory()) for (const n of readdirSync(p)) age(join(p, n), hours);
  utimesSync(p, t, t);
}
function put(p: string, text = "x".repeat(100)) { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, text); }

function setup() {
  const base = mkdtempSync(join(tmpdir(), "cleanup-"));
  const tmp = join(base, "tmp"), out = join(base, "out"), outside = join(base, "outside");
  // Thư mục tạm của Chromium: cũ, mới, và một symlink mang tên giống hệt trỏ ra ngoài.
  put(join(tmp, "playwright_chromiumdev_profile-old1", "Default", "Cookies"), "c".repeat(1000));
  age(join(tmp, "playwright_chromiumdev_profile-old1"), 48);
  put(join(tmp, "playwright_chromiumdev_profile-new1", "Default", "Cookies"));
  put(join(tmp, "playwright-artifacts-abc", "trace.zip"), "z".repeat(500));
  age(join(tmp, "playwright-artifacts-abc"), 30);
  put(join(tmp, "someone-elses-file.txt")); age(join(tmp, "someone-elses-file.txt"), 100);
  put(join(tmp, "tsx-0", "cache.json")); age(join(tmp, "tsx-0"), 100);
  put(join(outside, "keep.txt")); age(join(outside, "keep.txt"), 100);
  symlinkSync(outside, join(tmp, "playwright_chromiumdev_profile-link"));
  // Lô đã xong (partial rồi results.json), lô đang chạy, lô vừa xong.
  const done = join(out, "runs", "2026-12-30T07-30-42-818Z");
  put(join(done, PARTIAL_FILE), `${JSON.stringify({ link: "https://a.example/", published: [] })}\n`);
  age(join(done, PARTIAL_FILE), 50);
  for (const f of ["results.json", "offers.csv", "review.md"]) put(join(done, f), f === "results.json" ? JSON.stringify([{ link: "https://a.example/", published: [] }]) : "data");
  for (const f of ["results.json", "offers.csv", "review.md"]) age(join(done, f), 49);
  const running = join(out, "runs", "2027-01-01T01-00-00-000Z");
  put(join(running, PARTIAL_FILE)); age(join(running, PARTIAL_FILE), 30);
  const fresh = join(out, "runs", "2027-01-01T04-00-00-000Z");
  put(join(fresh, PARTIAL_FILE)); age(join(fresh, PARTIAL_FILE), 2);
  put(join(fresh, "results.json"), "[]"); age(join(fresh, "results.json"), 1);
  put(join(out, "logs", "run-batch-02.log")); age(join(out, "logs", "run-batch-02.log"), 72);
  put(join(out, "logs", "run-batch-09.log"));
  put(join(out, "links", "batch-02.txt"));
  put(join(out, "run-20261231-abcde", "offers.csv"));
  return { roots: { tmpDir: tmp, outRoot: out, queueOutDir: out }, tmp, out, outside, done, running, fresh };
}

describe("cleanup_temp", () => {
  it("deletes only old Chromium temp folders and partial files of finished runs, never results, symlink targets or other files", () => {
    const s = setup();
    const r = cleanupTemp({ roots: s.roots, now: NOW });
    expect(r.deleted.map(d => [d.kind, d.path.split(/[\\/]/).slice(-2).join("/")]).sort()).toEqual([
      ["partials", `2026-12-30T07-30-42-818Z/${PARTIAL_FILE}`], ["tmp", "tmp/playwright-artifacts-abc"], ["tmp", "tmp/playwright_chromiumdev_profile-old1"]]);
    expect(r.freed_bytes).toBeGreaterThan(1500);
    expect(existsSync(join(s.tmp, "playwright_chromiumdev_profile-new1"))).toBe(true);
    expect(existsSync(join(s.tmp, "someone-elses-file.txt"))).toBe(true);
    expect(existsSync(join(s.tmp, "tsx-0"))).toBe(true);
    expect(existsSync(join(s.tmp, "playwright_chromiumdev_profile-link"))).toBe(true);
    expect(existsSync(join(s.outside, "keep.txt"))).toBe(true);
    for (const f of ["results.json", "offers.csv", "review.md"]) expect(existsSync(join(s.done, f))).toBe(true);
    expect(existsSync(join(s.running, PARTIAL_FILE))).toBe(true);
    expect(existsSync(join(s.fresh, PARTIAL_FILE))).toBe(true);
    expect(r.skipped.map(x => x.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/not finished/), expect.stringMatching(/finished less than/),
      expect.stringMatching(/changed less than/)]));
    // Log không bị xóa khi không chọn, chỉ được báo cùng các thư mục kết quả.
    expect(existsSync(join(s.out, "logs", "run-batch-02.log"))).toBe(true);
    expect(Object.keys(r.not_touched).sort()).toEqual(["batch_runs", "links", "logs", "queue_runs"]);
    expect(r.not_touched.batch_runs!.entries).toBe(3);
    // Lô đã xong vẫn chạy tiếp được: readPartial đọc results.json khi thiếu partial.
    expect(readPartial(s.done).map(x => x.link)).toEqual(["https://a.example/"]);
  });

  it("dry_run lists what would go without deleting; logs only when included and old enough", () => {
    const s = setup();
    const dry = cleanupTemp({ roots: s.roots, now: NOW, dryRun: true, include: ["tmp", "partials", "logs"] });
    expect(dry.dry_run).toBe(true);
    expect(dry.deleted).toHaveLength(4);
    expect(dry.deleted.find(d => d.kind === "logs")!.path).toMatch(/run-batch-02\.log$/);
    expect(existsSync(join(s.tmp, "playwright_chromiumdev_profile-old1"))).toBe(true);
    expect(existsSync(join(s.done, PARTIAL_FILE))).toBe(true);
    expect(existsSync(join(s.out, "logs", "run-batch-02.log"))).toBe(true);
    const real = cleanupTemp({ roots: s.roots, now: NOW, include: ["logs"] });
    expect(real.deleted.map(d => d.kind)).toEqual(["logs"]);
    expect(existsSync(join(s.out, "logs", "run-batch-02.log"))).toBe(false);
    expect(existsSync(join(s.out, "logs", "run-batch-09.log"))).toBe(true);
    expect(existsSync(join(s.tmp, "playwright_chromiumdev_profile-old1"))).toBe(true);
  });

  it("refuses thresholds under 1 hour, skips browser folders while a browser is busy, and ignores missing folders", () => {
    const s = setup();
    expect(() => cleanupTemp({ roots: s.roots, olderThanHours: 0.5 })).toThrow(/between/);
    const busy = cleanupTemp({ roots: s.roots, now: NOW, include: ["tmp"], browserBusy: true });
    expect(busy.deleted).toHaveLength(0);
    expect(existsSync(join(s.tmp, "playwright_chromiumdev_profile-old1"))).toBe(true);
    const none = cleanupTemp({ roots: { tmpDir: join(s.tmp, "nope"), outRoot: join(s.out, "nope"), queueOutDir: join(s.out, "nope") }, now: NOW });
    expect(none).toMatchObject({ deleted: [], freed_bytes: 0, not_touched: {} });
  });

  it("readPartial merges results.json with newer partial lines, partial wins for the same link", () => {
    const dir = mkdtempSync(join(tmpdir(), "rp-"));
    writeFileSync(join(dir, "results.json"), JSON.stringify([{ link: "a", costUsd: 1 }, { link: "b", costUsd: 1 }]));
    writeFileSync(join(dir, PARTIAL_FILE), `${JSON.stringify({ link: "b", costUsd: 2 })}\n${JSON.stringify({ link: "c", costUsd: 3 })}\n`);
    expect(readPartial(dir).map(r => [r.link, r.costUsd])).toEqual([["a", 1], ["b", 2], ["c", 3]]);
  });

  it("is exposed over MCP with no path input", async () => {
    const s = setup();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await makeMcpServer({ db: {} as never, queue: {} as never, cleanupRoots: s.roots }).connect(a);
    const c = new Client({ name: "t", version: "1" });
    await c.connect(b);
    const tool = (await c.listTools()).tools.find(t => t.name === "cleanup_temp")!;
    expect(Object.keys((tool.inputSchema as { properties: object }).properties).sort()).toEqual(["dry_run", "include", "older_than_hours"]);
    const r = JSON.parse(((await c.callTool({ name: "cleanup_temp", arguments: { dry_run: true } })).content as { text: string }[])[0]!.text);
    expect(r).toMatchObject({ dry_run: true, deleted_count: 3 });   // 2 thư mục Chromium cũ + partial của lô đã xong
    expect(existsSync(join(s.tmp, "playwright_chromiumdev_profile-old1"))).toBe(true);
    expect((await c.callTool({ name: "cleanup_temp", arguments: { include: ["runs"] } })).isError).toBe(true);
    expect((await c.callTool({ name: "cleanup_temp", arguments: { older_than_hours: 0 } })).isError).toBe(true);
    await c.close();
  });
});
