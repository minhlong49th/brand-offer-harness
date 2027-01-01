import { lstatSync, readdirSync, realpathSync, rmSync, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";
import { cfg } from "../config.js";
import { PARTIAL_FILE, outRoot } from "../run.js";

/**
 * Dọn file tạm của harness (tool MCP cleanup_temp và lệnh `pnpm harness cleanup`).
 *
 * Chỉ xóa trong các thư mục gốc cố định (thư mục tạm của hệ điều hành, thư mục kết quả của harness) và chỉ các tên khớp
 * mẫu bên dưới. Không nhận đường dẫn từ người gọi, không đi theo symlink. Không bao giờ xóa thư mục kết quả của run
 * (offers.csv, results.json, review.md...), kết quả verify, file link, config, .env hay dữ liệu Postgres.
 */
export const CLEANUP_KINDS = ["tmp", "partials", "logs"] as const;
export type CleanupKind = (typeof CLEANUP_KINDS)[number];
export const DEFAULT_KINDS: CleanupKind[] = ["tmp", "partials"];
export const MIN_HOURS = 1;
export const MAX_HOURS = 24 * 90;
export const DEFAULT_HOURS = 24;

/** Thư mục tạm mà Chromium và Playwright để lại khi trình duyệt bị dừng giữa chừng (tiến trình bị kill, container khởi động lại). */
const TMP_PATTERNS: RegExp[] = [
  /^playwright_chromiumdev_profile-[\w-]+$/,
  /^playwright-artifacts-[\w-]+$/,
  /^\.org\.chromium\.Chromium\.[\w-]+$/,
  /^\.com\.google\.Chrome\.[\w-]+$/,
];
const MAX_WALK = 50_000;

export interface CleanupRoots { tmpDir: string; outRoot: string; queueOutDir: string }
export interface CleanupOpts {
  dryRun?: boolean; olderThanHours?: number; include?: readonly CleanupKind[]; now?: number;
  /** Đang có trình duyệt chạy trong tiến trình này (verify nền): bỏ qua file tạm của Chromium. */
  browserBusy?: boolean; roots?: Partial<CleanupRoots>;
}
export interface CleanupItem { kind: CleanupKind; path: string; bytes: number; age_hours: number }
export interface CleanupSkip { kind: CleanupKind; path: string; reason: string }
export interface FolderStat { path: string; entries: number; bytes: number; oldest?: string; newest?: string }
export interface CleanupResult {
  dry_run: boolean; older_than_hours: number; include: CleanupKind[]; roots: CleanupRoots;
  deleted: CleanupItem[]; skipped: CleanupSkip[]; errors: { path: string; error: string }[];
  freed_bytes: number; freed: string;
  /** Không xóa, chỉ báo dung lượng để Long quyết định. */
  not_touched: Record<string, FolderStat>;
}

export function defaultRoots(): CleanupRoots {
  return { tmpDir: tmpdir(), outRoot: outRoot(), queueOutDir: cfg().queue.out_dir };
}

export function human(bytes: number): string {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${i ? v.toFixed(1) : v} ${u[i]}`;
}

const lstat = (p: string): Stats | null => { try { return lstatSync(p); } catch { return null; } };
const real = (p: string): string | null => { try { return realpathSync(p); } catch { return null; } };
const ls = (p: string): string[] => { try { return readdirSync(p); } catch { return []; } };

/** Dung lượng và lần sửa mới nhất của một file hay cả cây thư mục, không đi theo symlink. */
function measure(p: string): { bytes: number; newest: number; entries: number } {
  const s = lstat(p);
  if (!s) return { bytes: 0, newest: 0, entries: 0 };
  let bytes = s.size, newest = s.mtimeMs, entries = 1;
  if (s.isDirectory()) {
    const stack = [p];
    while (stack.length && entries < MAX_WALK) {
      const dir = stack.pop()!;
      for (const name of ls(dir)) {
        const c = join(dir, name);
        const cs = lstat(c);
        if (!cs) continue;
        entries++; bytes += cs.size; newest = Math.max(newest, cs.mtimeMs);
        if (cs.isDirectory()) stack.push(c);
        if (entries >= MAX_WALK) break;
      }
    }
  }
  return { bytes, newest, entries };
}

/** Thư mục gốc hợp lệ: tồn tại, là thư mục thật (realpath), và không phải gốc ổ đĩa. */
function safeRoot(p: string): string | null {
  const r = real(resolve(p));
  if (!r || !lstat(r)?.isDirectory()) return null;
  if (parse(r).root === r) return null;
  return r;
}

/** Đường dẫn chỉ được xóa khi nó nằm ngay trong thư mục gốc đã kiểm và bản thân nó không phải symlink. */
function directChild(root: string, name: string): string | null {
  if (!name || name === "." || name === ".." || /[\\/]/.test(name)) return null;
  const p = join(root, name);
  if (dirname(p) !== root) return null;
  const s = lstat(p);
  if (!s || s.isSymbolicLink()) return null;
  return p;
}

function folderStat(dir: string, filter: (name: string, s: Stats) => boolean): FolderStat | null {
  const root = safeRoot(dir);
  if (!root) return null;
  let bytes = 0, entries = 0, oldest = Infinity, newest = 0;
  for (const name of ls(root)) {
    const p = directChild(root, name);
    const s = p ? lstat(p) : null;
    if (!p || !s || !filter(name, s)) continue;
    const m = measure(p);
    entries++; bytes += m.bytes; oldest = Math.min(oldest, m.newest); newest = Math.max(newest, m.newest);
    if (entries > 5000) break;
  }
  return { path: root, entries, bytes, ...(entries ? { oldest: new Date(oldest).toISOString(), newest: new Date(newest).toISOString() } : {}) };
}

let cleaning = false;

export function cleanupTemp(o: CleanupOpts = {}): CleanupResult {
  if (cleaning) throw new Error("a cleanup is already running");
  cleaning = true;
  try { return doCleanup(o); } finally { cleaning = false; }
}

function doCleanup(o: CleanupOpts): CleanupResult {
  const hours = o.olderThanHours ?? DEFAULT_HOURS;
  if (!Number.isFinite(hours) || hours < MIN_HOURS || hours > MAX_HOURS) throw new Error(`older_than_hours must be between ${MIN_HOURS} and ${MAX_HOURS}`);
  const include = [...new Set(o.include?.length ? o.include : DEFAULT_KINDS)].filter(k => (CLEANUP_KINDS as readonly string[]).includes(k));
  const roots: CleanupRoots = { ...defaultRoots(), ...o.roots };
  const now = o.now ?? Date.now();
  const cutoff = now - hours * 3_600_000;
  const dry = o.dryRun ?? false;
  const res: CleanupResult = { dry_run: dry, older_than_hours: hours, include, roots, deleted: [], skipped: [], errors: [], freed_bytes: 0, freed: "0 B", not_touched: {} };

  const remove = (kind: CleanupKind, root: string, p: string, m: { bytes: number; newest: number }) => {
    // Kiểm lại ngay trước khi xóa: vẫn nằm trong thư mục gốc, vẫn không phải symlink.
    const s = lstat(p);
    if (!s || s.isSymbolicLink() || dirname(p) !== root || real(dirname(p)) !== root) { res.skipped.push({ kind, path: p, reason: "changed before delete" }); return; }
    if (!dry) {
      try { rmSync(p, { recursive: true, force: true }); }
      catch (e) { res.errors.push({ path: p, error: String(e).slice(0, 200) }); return; }
    }
    res.deleted.push({ kind, path: p, bytes: m.bytes, age_hours: +((now - m.newest) / 3_600_000).toFixed(1) });
    res.freed_bytes += m.bytes;
  };

  if (include.includes("tmp")) {
    const root = safeRoot(roots.tmpDir);
    if (root) for (const name of ls(root)) {
      if (!TMP_PATTERNS.some(r => r.test(name))) continue;
      const p = directChild(root, name);
      if (!p) continue;
      if (o.browserBusy) { res.skipped.push({ kind: "tmp", path: p, reason: "a browser is in use in this process" }); continue; }
      const m = measure(p);
      if (m.newest > cutoff) { res.skipped.push({ kind: "tmp", path: p, reason: `changed less than ${hours} h ago (may be in use)` }); continue; }
      remove("tmp", root, p, m);
    }
  }

  // results.partial.jsonl chỉ để chạy tiếp lô bị dừng. Khi results.json đã ghi sau nó thì lô đã xong và results.json có đủ
  // dữ liệu (readPartial đọc results.json khi thiếu file này), nên xóa không mất gì.
  const runsRoot = safeRoot(join(roots.outRoot, "runs"));
  if (include.includes("partials") && runsRoot) {
    for (const name of ls(runsRoot)) {
      const dir = directChild(runsRoot, name);
      if (!dir || !lstat(dir)?.isDirectory()) continue;
      const partial = join(dir, PARTIAL_FILE), final = join(dir, "results.json");
      const ps = lstat(partial);
      if (!ps) continue;
      if (!ps.isFile()) { res.skipped.push({ kind: "partials", path: partial, reason: "not a regular file" }); continue; }
      const fs = lstat(final);
      if (!fs?.isFile() || fs.mtimeMs < ps.mtimeMs) { res.skipped.push({ kind: "partials", path: partial, reason: "run not finished (no results.json written after it)" }); continue; }
      if (Math.max(ps.mtimeMs, fs.mtimeMs) > cutoff) { res.skipped.push({ kind: "partials", path: partial, reason: `run finished less than ${hours} h ago` }); continue; }
      remove("partials", dir, partial, { bytes: ps.size, newest: ps.mtimeMs });
    }
  }

  const logsRoot = safeRoot(join(roots.outRoot, "logs"));
  if (include.includes("logs") && logsRoot) {
    for (const name of ls(logsRoot)) {
      if (!name.endsWith(".log")) continue;
      const p = directChild(logsRoot, name);
      const s = p ? lstat(p) : null;
      if (!p || !s?.isFile()) continue;
      if (s.mtimeMs > cutoff) { res.skipped.push({ kind: "logs", path: p, reason: `written less than ${hours} h ago (batch may still be running)` }); continue; }
      remove("logs", logsRoot, p, { bytes: s.size, newest: s.mtimeMs });
    }
  }

  // Chỉ báo, không xóa: kết quả các lần chạy, verify, file link, và log khi không chọn "logs".
  const dirs = (_: string, s: Stats) => s.isDirectory();
  const stats: [string, string, (n: string, s: Stats) => boolean][] = [
    ["batch_runs", join(roots.outRoot, "runs"), dirs],
    ["queue_runs", roots.queueOutDir, (n, s) => s.isDirectory() && n.startsWith("run-")],
    ["verify_runs", join(roots.outRoot, "verify"), dirs],
    ["mcp_verify_runs", roots.queueOutDir, (n, s) => s.isDirectory() && n.startsWith("verify-")],
    ["links", join(roots.outRoot, "links"), () => true],
    ...(include.includes("logs") ? [] : [["logs", join(roots.outRoot, "logs"), () => true] as [string, string, (n: string, s: Stats) => boolean]]),
  ];
  for (const [key, dir, f] of stats) { const st = folderStat(dir, f); if (st && st.entries) res.not_touched[key] = st; }
  res.freed = human(res.freed_bytes);
  return res;
}
