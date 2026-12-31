import { readFileSync } from "node:fs";

const enums = JSON.parse(readFileSync(new URL("../../config/enums.json", import.meta.url), "utf8")) as {
  markets: Record<string, string>; categories: { dtc: string[]; saas: string[] };
};

export interface Row {
  brand: string; market: string; brand_type: string; categories: string; domain: string; affiliate_link: string;
  logo: string; about: string; kind: string; code: string; target_url: string; discount_type: string; value: string;
  min_order: string; product: string; title: string; ends: string; exclusive: string;
  /** "Y" khi harness đã xác minh: code qua thử giỏ, deal thấy trên chính site brand. Importer bỏ qua cột này. */
  Verified?: string;
}

export const COLUMNS: (keyof Row)[] = ["brand", "market", "brand_type", "categories", "domain", "affiliate_link", "logo", "about",
  "kind", "code", "target_url", "discount_type", "value", "min_order", "product", "title", "ends", "exclusive"];

/** Cột của offers.csv: 18 cột của importer và cột Verified (importer báo trong ignoredColumns rồi bỏ qua). */
export const EXPORT_COLUMNS: (keyof Row)[] = [...COLUMNS, "Verified"];

const LABELS = ["% off", "amount off", "up to % off", "free shipping", "free trial", "other"];
const NO_VALUE = ["free shipping", "free trial", "other"];

/** Luật của validate_csv.py viết lại cho một dòng xuất ra; trả danh sách lỗi, rỗng là đạt. */
export function validateRow(r: Row): string[] {
  const e: string[] = [];
  if (!r.brand) e.push("brand empty");
  if (!(r.market in enums.markets)) e.push(`market ${r.market}`);
  if (r.brand_type !== "dtc" && r.brand_type !== "saas") e.push(`brand_type ${r.brand_type}`);
  else {
    const cats = r.categories.split("|").map(s => s.trim()).filter(Boolean);
    if (cats.length !== 1) e.push("categories count");
    for (const c of cats) if (!enums.categories[r.brand_type as "dtc" | "saas"].includes(c)) e.push(`category ${c}`);
  }
  if (r.kind !== "code" && r.kind !== "deal") e.push(`kind ${r.kind}`);
  if (r.kind === "code" && !r.code) e.push("code empty");
  if (r.kind === "deal" && r.code) e.push("deal has code");
  if (!LABELS.includes(r.discount_type)) e.push(`discount_type ${r.discount_type}`);
  if (NO_VALUE.includes(r.discount_type) && r.value) e.push("value must be empty");
  if (!NO_VALUE.includes(r.discount_type) && !r.value) e.push("value missing");
  if (r.discount_type.includes("%") && r.value && (Number(r.value) <= 0 || Number(r.value) > 100)) e.push("percent out of range");
  if (r.min_order && !(Number(r.min_order) > 0)) e.push("min_order must be > 0");
  if (r.ends && !/^\d{4}-\d{2}-\d{2}$/.test(r.ends)) e.push("ends format");
  if (r.exclusive && r.exclusive !== "yes" && r.exclusive !== "no") e.push("exclusive yes/no");
  if (r.exclusive === "yes" && r.kind !== "code") e.push("only a code can be exclusive");
  if (r.Verified && r.Verified !== "Y") e.push("Verified must be Y or empty");
  if (!r.title || r.title.length > 60) e.push("title length");
  if (r.product && r.product.length > 60) e.push("product length");
  if (r.code && r.title.toUpperCase().includes(r.code.toUpperCase())) e.push("title contains code");
  if (r.target_url) {
    try {
      const h = new URL(r.target_url).hostname.replace(/^www\./, "");
      if (h !== r.domain && !h.endsWith(`.${r.domain}`)) e.push("target_url off domain");
    } catch { e.push("target_url invalid"); }
  }
  return e;
}
