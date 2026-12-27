import { describe, expect, it } from "vitest";
import { describeUrl, exitCodeFor } from "../src/db/migrate.js";

describe("migrate diagnostics", () => {
  it("describes a URL without the password", () => {
    const d = describeUrl("postgresql://harness:s3cret@db-host:5432/harness");
    expect(d.ok).toBe(true);
    expect(d.text).toBe("host=db-host port=5432 db=harness user=harness");
    expect(d.text).not.toContain("s3cret");
  });
  it("flags missing and malformed URLs", () => {
    expect(describeUrl(undefined).ok).toBe(false);
    expect(describeUrl("not a url").ok).toBe(false);
  });
  it("maps errors to exit codes", () => {
    expect(exitCodeFor({ code: "ENOTFOUND" })).toBe(11);
    expect(exitCodeFor({ code: "ECONNREFUSED" })).toBe(12);
    expect(exitCodeFor({ code: "28P01" })).toBe(13);
    expect(exitCodeFor({ code: "3D000" })).toBe(14);
    expect(exitCodeFor({ code: "CONNECT_TIMEOUT" })).toBe(15);
    expect(exitCodeFor({ code: "42P07" })).toBe(16);
    expect(exitCodeFor(new Error("x"))).toBe(1);
  });
});
