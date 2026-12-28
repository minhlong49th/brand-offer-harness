import { describe, expect, it } from "vitest";
import { parseRedisUrl } from "../src/queue/worker.js";

describe("parseRedisUrl", () => {
  it("reads a normal Dokploy URL", () => {
    expect(parseRedisUrl("redis://default:abc123@brandofferharness-harnessredis-cidiog:6379"))
      .toEqual({ host: "brandofferharness-harnessredis-cidiog", port: 6379, username: "default", password: "abc123" });
  });
  it("keeps passwords with characters new URL() rejects", () => {
    const p = parseRedisUrl("redis://default:a#b/c?d e@my-redis:6380/2");
    expect(p).toEqual({ host: "my-redis", port: 6380, db: 2, username: "default", password: "a#b/c?d e" });
  });
  it("accepts quotes, spaces, no scheme and password-only auth", () => {
    expect(parseRedisUrl(' "redis://:pw@h:6379" ')).toEqual({ host: "h", port: 6379, password: "pw" });
    expect(parseRedisUrl("h:6390")).toEqual({ host: "h", port: 6390 });
    expect(parseRedisUrl("rediss://h")).toEqual({ host: "h", port: 6379, tls: true });
  });
  it("explains what is wrong without echoing the password", () => {
    expect(() => parseRedisUrl("")).toThrow(/trống/);
    expect(() => parseRedisUrl("postgres://x@h:5432/db")).toThrow(/redis:\/\//);
    try { parseRedisUrl("redis://u:secret@bad host:1"); } catch (e) { expect(String(e)).not.toContain("secret"); }
  });
});

import { outRoot } from "../src/run.js";
describe("outRoot", () => {
  it("defaults to eval and follows HARNESS_OUT_DIR", () => {
    const old = process.env.HARNESS_OUT_DIR;
    delete process.env.HARNESS_OUT_DIR;
    expect(outRoot()).toBe("eval");
    process.env.HARNESS_OUT_DIR = "/app/out/";
    expect(outRoot()).toBe("/app/out");
    if (old === undefined) delete process.env.HARNESS_OUT_DIR; else process.env.HARNESS_OUT_DIR = old;
  });
});
