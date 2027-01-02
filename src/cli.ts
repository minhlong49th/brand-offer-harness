import { loadConfig } from "./config.js";
import { fatalCode } from "./fatal.js";
import { probeFixtures } from "./eval/probe-fixtures.js";
import { log } from "./log.js";
import { brandStep } from "./pipeline/brand-step.js";
import { research } from "./pipeline/research.js";
import { runBatch } from "./run.js";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { cfg } from "./config.js";
import { openPgStore } from "./db/client.js";
import { thresholdReport } from "./report/thresholds.js";

// Đọc .env trong thư mục chạy nếu có; biến đã đặt sẵn trong môi trường (Dokploy) được giữ nguyên.
if (existsSync(".env")) process.loadEnvFile(".env");

const [cmd, arg] = process.argv.slice(2);

async function main() {
  switch (cmd) {
    case "check-config": {
      const c = loadConfig();
      log.info({ concurrency: c.concurrency, per_domain_rps: c.per_domain_rps, publish_threshold: c.publish_threshold }, "config ok");
      return;
    }
    case "brand": {
      if (!arg) throw new Error("usage: pnpm harness brand <affiliate_link>");
      const r = await brandStep(arg);
      if (!r.ok) { console.log(JSON.stringify(r, null, 2)); return; }
      const { pages, ...d } = r.draft;
      console.log(JSON.stringify({ ...d, pages: pages.map(p => ({ url: p.url, kind: p.kind, chars: p.text.length, jsRendered: p.jsRendered })) }, null, 2));
      return;
    }
    case "research": {
      if (!arg) throw new Error("usage: pnpm harness research <affiliate_link>   (needs LLM_* env vars)");
      console.log(JSON.stringify(await research(arg), null, 2));
      return;
    }
    case "probe-fixtures": {
      const rows = await probeFixtures(arg);
      console.table(rows.map(r => ({ domain: r.domain, platform: r.platform, currency: r.currency, market: `${r.market}/${r.expectedMarket}`,
        brand_type: `${r.brandType}/${r.expectedBrandType}`, brand: r.brand, ok: r.ok, notes: r.notes.join(",") })));
      console.log(`${rows.filter(r => r.ok).length}/${rows.length} match gold`);
      return;
    }
    case "run": {
      if (!arg) throw new Error("usage: pnpm harness run <links.txt | gold> [--resume <thư mục lô>]");
      const i = process.argv.indexOf("--resume");
      const resume = i > 0 ? process.argv[i + 1] : undefined;
      if (i > 0 && !resume) throw new Error("--resume cần thư mục của lô, ví dụ /app/out/runs/2026-12-31T08-00-00-000Z");
      await (resume ? runBatch(arg, resume) : runBatch(arg));
      return;
    }
    case "export": {
      // Lô bị dừng giữa chừng: ghi offers.csv, review.md, results.json từ các brand đã xong.
      if (!arg) throw new Error("usage: pnpm harness export <thư mục lô>");
      const { exportPartial } = await import("./run.js");
      const r = exportPartial(arg);
      log.info({ out: arg, brands: r.brands, rows: r.rows.length, csv_errors: r.errors.length }, "exported partial batch");
      return;
    }
    case "cleanup": {
      // Giống MCP tool cleanup_temp, để chạy trong terminal của worker (mỗi container có thư mục tạm riêng):
      // pnpm -s harness cleanup [--dry-run] [--hours 24] [--include tmp,partials,logs]
      const { CLEANUP_KINDS, cleanupTemp, DEFAULT_HOURS } = await import("./maintenance/cleanup.js");
      const argv = process.argv.slice(3);
      const val = (flag: string) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
      const hours = val("--hours") !== undefined ? Number(val("--hours")) : DEFAULT_HOURS;
      const include = val("--include")?.split(",").map(s => s.trim()).filter(Boolean);
      const bad = include?.filter(k => !(CLEANUP_KINDS as readonly string[]).includes(k));
      if (bad?.length) throw new Error(`usage: pnpm harness cleanup [--dry-run] [--hours N] [--include ${CLEANUP_KINDS.join(",")}]; unknown: ${bad.join(",")}`);
      const r = cleanupTemp({ dryRun: argv.includes("--dry-run"), olderThanHours: hours,
        ...(include?.length ? { include: include as (typeof CLEANUP_KINDS)[number][] } : {}) });
      console.log(JSON.stringify(r, null, 2));
      return;
    }
    case "verify": {
      if (!arg) throw new Error("usage: pnpm harness verify <offers.csv>");
      const { runVerify } = await import("./verify-list/index.js");
      await runVerify(arg);
      return;
    }
    case "report": {
      if (arg !== "thresholds") throw new Error("usage: pnpm harness report thresholds");
      if (!process.env.DATABASE_URL) throw new Error("report thresholds needs DATABASE_URL");
      const pg = openPgStore(process.env.DATABASE_URL);
      try {
        const r = await thresholdReport(pg.db, cfg());
        mkdirSync("eval/reports", { recursive: true });
        const file = `eval/reports/thresholds-${new Date().toISOString().slice(0, 10)}.md`;
        writeFileSync(file, r.markdown);
        console.log(r.markdown);
        log.info({ file }, "threshold report written");
      } finally { await pg.close(); }
      return;
    }
    case "seed-prod":
    case "reuse": {
      // Chạy trong terminal của worker production: DATABASE_URL là database production, --from (hoặc DEV_DATABASE_URL) là database dev.
      //   pnpm -s harness seed-prod --from "$DEV_DATABASE_URL"
      //   pnpm -s harness reuse --from "$DEV_DATABASE_URL" [--dry-run] [--batch 50]
      const argv = process.argv.slice(3);
      const val = (flag: string) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
      const from = val("--from") ?? process.env.DEV_DATABASE_URL;
      if (!from) throw new Error(`usage: pnpm harness ${cmd} --from <database dev> (hoặc đặt DEV_DATABASE_URL)`);
      if (!process.env.DATABASE_URL) throw new Error(`${cmd} needs DATABASE_URL (database production)`);
      const { assertDifferentDbs, reuseDev, seedProd } = await import("./maintenance/reuse.js");
      const prod = openPgStore(process.env.DATABASE_URL);
      const dev = openPgStore(from, { checkName: false });
      try {
        const ids = await assertDifferentDbs(dev.db, prod.db);
        log.info({ from: ids.dev.db, to: ids.prod.db }, `${cmd}: dev -> production`);
        if (cmd === "seed-prod") { console.log(JSON.stringify(await seedProd(dev.db, prod.db), null, 2)); return; }
        const batch = val("--batch") ? Number(val("--batch")) : 50;
        if (!Number.isInteger(batch) || batch < 1 || batch > 50) throw new Error("--batch phải từ 1 đến 50 (một lô Hermes gửi tối đa 500 dòng)");
        const r = await reuseDev(dev.db, prod.db, { dryRun: argv.includes("--dry-run"), batch, log: m => console.log(m) });
        console.log(JSON.stringify(r, null, 2));
      } finally { await dev.close(); await prod.close(); }
      return;
    }
    case "dev-reuse": {
      // pnpm -s harness dev-reuse status            số brand dev đang chờ, đã dùng lại, phải chạy lại
      // pnpm -s harness dev-reuse snapshot [--from]  chụp database dev vào dev_reuse (worker tự làm khi khởi động)
      const argv = process.argv.slice(3);
      const sub = argv[0] ?? "status";
      if (!process.env.DATABASE_URL) throw new Error("dev-reuse needs DATABASE_URL (database production)");
      const { devReuseStatus, snapshotDev } = await import("./maintenance/dev-reuse.js");
      const prod = openPgStore(process.env.DATABASE_URL);
      try {
        if (sub === "snapshot") {
          const i = argv.indexOf("--from");
          const from = (i >= 0 ? argv[i + 1] : undefined) ?? process.env.DEV_DATABASE_URL;
          if (!from) throw new Error("usage: pnpm harness dev-reuse snapshot --from <database dev> (hoặc đặt DEV_DATABASE_URL)");
          const dev = openPgStore(from, { checkName: false });
          try {
            const { assertDifferentDbs } = await import("./maintenance/reuse.js");
            await assertDifferentDbs(dev.db, prod.db);
            console.log(JSON.stringify(await snapshotDev(dev.db, prod.db), null, 2));
          } finally { await dev.close(); }
        } else if (sub === "status") console.log(JSON.stringify(await devReuseStatus(prod.db), null, 2));
        else throw new Error("usage: pnpm harness dev-reuse status | snapshot [--from <database dev>]");
      } finally { await prod.close(); }
      return;
    }
    case "api": {
      const { serve } = await import("@hono/node-server");
      const { makeApi } = await import("./api.js");
      const { brandQueue, redisConnection } = await import("./queue/worker.js");
      if (!process.env.DATABASE_URL) throw new Error("api needs DATABASE_URL");
      const pg = openPgStore(process.env.DATABASE_URL);
      const token = process.env.API_TOKEN ?? "";
      if (token.length < 16) {
        // Mã thoát 20: đọc được nguyên nhân từ trạng thái container khi không xem được log.
        console.error(`[api] API_TOKEN ${token ? `chỉ có ${token.length} ký tự, cần 16 trở lên` : "chưa được đặt"}`);
        process.exit(20);
      }
      const app = makeApi({ db: pg.db, queue: brandQueue(redisConnection()), token });
      const port = Number(process.env.PORT ?? 3000);
      serve({ fetch: app.fetch, port });
      log.info({ port }, "harness api listening");
      return;
    }
    case "worker": {
      const { startBrandWorker, redisConnection } = await import("./queue/worker.js");
      const { lazyDriver } = await import("./browser/index.js");
      if (!process.env.DATABASE_URL) throw new Error("worker needs DATABASE_URL");
      const pg = openPgStore(process.env.DATABASE_URL);
      const c = cfg();
      const driver = c.verify.enabled && c.verify.playwright_fallback ? lazyDriver() : undefined;
      await pg.store.noteScoring(c.publish_threshold, { ...c.scoring });
      // Dùng lại dữ liệu dev (Long chọn 01/01/2027): chụp database dev một lần vào dev_reuse khi bảng còn trống, rồi thôi đọc nó.
      const { makeDevReuser, snapshotDev } = await import("./maintenance/dev-reuse.js");
      if (process.env.DEV_DATABASE_URL) {
        const dev = openPgStore(process.env.DEV_DATABASE_URL, { checkName: false });
        try {
          const { assertDifferentDbs } = await import("./maintenance/reuse.js");
          await assertDifferentDbs(dev.db, pg.db);
          const snap = await snapshotDev(dev.db, pg.db);
          if (snap.taken) log.info(snap, "dev reuse snapshot taken; DEV_DATABASE_URL is no longer needed and can be removed");
          else log.info("dev reuse snapshot already taken; DEV_DATABASE_URL is not read and can be removed");
        } catch (e) { log.error({ e: String(e).slice(0, 300) }, "dev reuse snapshot failed; every brand runs in full"); }
        finally { await dev.close().catch(() => undefined); }
      }
      const devReuse = makeDevReuser(pg.db);
      const w = startBrandWorker(redisConnection(), { db: pg.db, store: pg.store, sink: pg.sink, devReuse, ...(driver ? { driver } : {}) });
      const stop = async () => { log.info("worker stopping"); await w.close(); await driver?.shutdown(); await pg.close(); process.exit(0); };
      process.on("SIGTERM", stop); process.on("SIGINT", stop);
      log.info({ concurrency: c.queue.brand_concurrency }, "harness worker started");
      return;
    }
    case "due": {
      if (!process.env.DATABASE_URL) throw new Error("due needs DATABASE_URL");
      const { dueLinks } = await import("./queue/runs.js");
      const pg = openPgStore(process.env.DATABASE_URL);
      try { console.log((await dueLinks(pg.db)).join("\n")); } finally { await pg.close(); }
      return;
    }
    case "analytics": {
      // Báo cáo chỉ đọc giống MCP tool analytics, để chạy trong terminal worker: pnpm -s harness analytics sources [days]
      const { REPORTS, runReport } = await import("./analytics/reports.js");
      if (!arg || !(REPORTS as readonly string[]).includes(arg)) throw new Error(`usage: pnpm harness analytics <${REPORTS.join("|")}> [days]`);
      if (!process.env.DATABASE_URL) throw new Error("analytics needs DATABASE_URL");
      const pg = openPgStore(process.env.DATABASE_URL);
      try {
        const days = Number(process.argv[4]);
        console.log(JSON.stringify(await runReport(pg.db, arg as (typeof REPORTS)[number], Number.isFinite(days) && days > 0 ? { days } : {}), null, 2));
      } finally { await pg.close(); }
      return;
    }
    case "mcp": {
      const { makeMcpServer, makeMcpHttp } = await import("./mcp.js");
      const { brandQueue, redisConnection } = await import("./queue/worker.js");
      if (!process.env.DATABASE_URL) throw new Error("mcp needs DATABASE_URL");
      const pg = openPgStore(process.env.DATABASE_URL);
      // DATABASE_URL_RO: user Postgres chỉ có SELECT (docs/readonly-user.sql). Có thì MCP mở thêm sql_query.
      const ro = process.env.DATABASE_URL_RO ? (await import("./analytics/sql-query.js")).makeRoQuery(process.env.DATABASE_URL_RO) : null;
      const deps = { db: pg.db, queue: brandQueue(redisConnection()), ...(process.env.HARNESS_PUBLIC_URL ? { publicUrl: process.env.HARNESS_PUBLIC_URL } : {}),
        ...(ro ? { roQuery: ro.query } : {}) };
      if (arg === "--stdio") {
        const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
        await makeMcpServer(deps).connect(new StdioServerTransport());
        return;
      }
      const { serve } = await import("@hono/node-server");
      const port = Number(process.env.MCP_PORT ?? 3001);
      serve({ fetch: makeMcpHttp({ ...deps, token: process.env.MCP_TOKEN ?? "" }).fetch, port });
      log.info({ port }, "harness mcp listening on /mcp");
      return;
    }
    case "compare-models": {
      const { compareModels } = await import("./eval/compare-models.js");
      process.env.HARNESS_NO_DB ??= "1";      // so sánh không ghi vào DB thật
      const r = await compareModels("config/models.compare.json", arg ? arg.split(",") : undefined);
      console.log(r.markdown);
      log.info({ file: r.file }, "model comparison written");
      return;
    }
    case "probe-blocks": {
      const { probeBlocks } = await import("./eval/probe-blocks.js");
      const r = await probeBlocks(arg);
      log.info({ file: `${r.dir}/blocks.md`, blocked: r.blockedStores.length }, "block probe written");
      return;
    }
    case "eval": {
      if (!arg) throw new Error("usage: pnpm harness eval <eval/runs/<thời điểm>>");
      const { scoreRun } = await import("./eval/score-run.js");
      const r = scoreRun(arg);
      console.log(JSON.stringify(r.summary, null, 2));
      log.info({ file: `${arg}/eval.md` }, "eval written");
      return;
    }
    default:
      console.log("usage: pnpm harness check-config | brand <link> | research <link> | probe-fixtures [dir] | run <links.txt|gold> [--resume dir] | export <run dir> | verify <offers.csv> | report thresholds | analytics <report> [days] | seed-prod | reuse | dev-reuse status|snapshot | api | worker | due | probe-blocks [dir] | eval <run dir> | compare-models [label,...] | mcp [--stdio]");
      process.exitCode = cmd ? 1 : 0;
  }
}

const die = (kind: string) => (e: unknown) => {
  const code = fatalCode(e);
  const err = e as { code?: string; message?: string; stack?: string };
  console.error(`[harness] ${kind} (mã ${code}): ${err?.code ?? ""} ${err?.message ?? String(e)}`);
  if (err?.stack) console.error(err.stack);
  process.exit(code);
};
process.on("uncaughtException", die("lỗi không bắt được"));
process.on("unhandledRejection", die("promise bị từ chối"));
main().catch(e => {
  // Lệnh chạy lâu thì thoát hẳn với mã theo loại lỗi; lệnh ngắn giữ hành vi cũ.
  if (cmd === "api" || cmd === "worker") return die("không khởi động được")(e);
  log.error({ err: String(e) }, "failed"); process.exitCode = 1;
});
