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
  it("lets a local file hold only the values it changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "cfg-"));
    const p = join(dir, "harness.local.yaml");
    writeFileSync(p, "verify:\n  enabled: true\n  playwright_fallback: false\n");
    const c = loadConfig(p);
    expect(c.verify.enabled).toBe(true);
    expect(c.verify.playwright_fallback).toBe(false);
    expect(c.verify.max_codes_per_brand).toBe(loadConfig("config/harness.yaml").verify.max_codes_per_brand);
    expect(c.mcp.max_links_per_day).toBe(200);
  });
  it("keeps new sections when an old full local file lacks them", () => {
    const dir = mkdtempSync(join(tmpdir(), "cfg-"));
    const p = join(dir, "old.yaml");
    const base = readFileSync("config/harness.yaml", "utf8");
    writeFileSync(p, base.slice(0, base.indexOf("\nmcp:")) + "\n");
    expect(loadConfig(p).mcp.max_links_per_call).toBe(50);
  });
});
