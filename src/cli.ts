import { loadConfig } from "./config.js";
import { probeFixtures } from "./eval/probe-fixtures.js";
import { log } from "./log.js";
import { brandStep } from "./pipeline/brand-step.js";
import { research } from "./pipeline/research.js";
import { runBatch } from "./run.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { cfg } from "./config.js";
import { openPgStore } from "./db/client.js";
import { thresholdReport } from "./report/thresholds.js";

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
      if (!arg) throw new Error("usage: pnpm harness run <links.txt | gold>");
      await runBatch(arg);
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
    case "eval":
      log.error({ cmd }, "not implemented yet (C9)");
      process.exitCode = 2;
      return;
    default:
      console.log("usage: pnpm harness check-config | brand <link> | research <link> | probe-fixtures [dir] | run <links.txt|gold> | report thresholds | eval");
      process.exitCode = cmd ? 1 : 0;
  }
}

main().catch(e => { log.error({ err: String(e) }, "failed"); process.exitCode = 1; });
