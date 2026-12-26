import { loadConfig } from "./config.js";
import { log } from "./log.js";

const [cmd] = process.argv.slice(2);

switch (cmd) {
  case "check-config": {
    const c = loadConfig();
    log.info({ concurrency: c.concurrency, per_domain_rps: c.per_domain_rps, publish_threshold: c.publish_threshold }, "config ok");
    break;
  }
  case "run":
  case "export":
  case "eval":
    log.error({ cmd }, "not implemented yet (C2-C4)");
    process.exitCode = 2;
    break;
  default:
    console.log("usage: pnpm harness check-config | run | export | eval");
    process.exitCode = cmd ? 1 : 0;
}
