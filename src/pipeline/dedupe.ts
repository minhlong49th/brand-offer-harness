import type { Candidate } from "../schema.js";

export const RANK: Candidate["source"][] = ["exclusive", "brand_site", "tenereteam", "hotdeals", "simplycodes", "goodshop", "slickdeals", "topup"];
const key = (c: Candidate) => [c.kind, (c.code ?? "").toUpperCase(), c.discount_type, c.value ?? "", c.min_order ?? ""].join("|");

/** Trùng kind, code (viết hoa), discount_type, value, min_order là một; giữ nguồn mạnh hơn. Trả kèm số nguồn thấy offer. */
export function dedupe(cands: Candidate[]): { c: Candidate; sources: Set<string> }[] {
  const m = new Map<string, { c: Candidate; sources: Set<string> }>();
  for (const c of cands) {
    const k = key(c);
    const cur = m.get(k);
    if (!cur) { m.set(k, { c, sources: new Set([c.source]) }); continue; }
    cur.sources.add(c.source);
    if (RANK.indexOf(c.source) < RANK.indexOf(cur.c.source)) cur.c = c;
  }
  return [...m.values()];
}
