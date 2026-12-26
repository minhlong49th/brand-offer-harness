import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("accepts config/harness.yaml", () => {
    const c = loadConfig("config/harness.yaml");
    expect(c.publish_threshold).toBe(0.6);
    expect(c.verify.max_codes_per_brand).toBeLessThanOrEqual(c.max_codes);
  });
  it("names the bad field when the file is wrong", () => {
    const dir = mkdtempSync(join(tmpdir(), "cfg-"));
    const p = join(dir, "bad.yaml");
    writeFileSync(p, readFileSync("config/harness.yaml", "utf8").replace("publish_threshold: 0.6", "publish_threshold: 1.6"));
    expect(() => loadConfig(p)).toThrow(/publish_threshold/);
  });
});
