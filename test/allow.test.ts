import { describe, expect, it } from "vitest";
import { assertAllowed, NotAllowedError } from "../src/net/allow.js";

const ok = (u: string) => expect(() => assertAllowed(new URL(u))).not.toThrow();
const no = (u: string) => expect(() => assertAllowed(new URL(u))).toThrow(NotAllowedError);

describe("assertAllowed", () => {
  it("allows a brand's own pages", () => {
    ok("https://snorestop.com/");
    ok("https://www.pediped.com/collections/sale");
    ok("https://manjeriskincare.com/products.json?limit=250");
  });
  it("refuses affiliate tracking domains, so no fake clicks", () => {
    no("https://www.awin1.com/cread.php?awinmid=1");
    no("https://track.uppromote.com/x");
    no("https://example.sjv.io/c/1/2/3");
    no("https://shareasale.com/r.cfm?b=1");
  });
  it("refuses a brand URL that carries an affiliate parameter", () => {
    no("https://snorestop.com/collections/all?sca_ref=11610261.TWHUW22BJX");
    no("https://brand.com/?irclickid=abc");
  });
  it("refuses private addresses and disabled coupon sites", () => {
    no("http://127.0.0.1:8080/");
    no("http://localhost/");
    no("http://192.168.1.10/");
    no("https://simplycodes.com/store/x.com");
  });
});
