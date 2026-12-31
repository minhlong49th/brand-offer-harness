import { z } from "zod";

export const Market = z.enum(["US", "UK", "CA", "AU", "DE", "EU"]);
export const BrandType = z.enum(["dtc", "saas"]);
export const Kind = z.enum(["code", "deal"]);
export const DiscountType = z.enum(["percent", "amount", "up_to_percent", "free_shipping", "free_trial", "other"]);
export const Platform = z.enum(["shopify", "woocommerce", "bigcommerce", "magento", "other"]);

export const Evidence = z.object({
  url: z.string().url(),
  quote: z.string().max(400), // đoạn chữ nguyên văn trên trang
  fetched_at: z.string(),
});

export const Brand = z.object({
  brand: z.string(),
  domain: z.string(), // registrable domain, không www
  affiliate_link: z.string(),
  platform: Platform,
  currency: z.string().nullable(),
  market: Market.nullable(),
  brand_type: BrandType.nullable(),
  logo: z.string().url().nullable(),
  about: z.string().min(300).max(500).nullable(), // chữ thường, câu đầu <= 155 ký tự
  categories: z.array(z.string()).min(1).max(1), // tên hiển thị của coupon-aggregator; Long (31/12): chỉ 1 category phù hợp nhất
  evidence: z.record(z.string(), Evidence),
  notes: z.array(z.string()),
});

export const VerifyStatus = z.enum([
  "user_provided", "cart_ok", "brand_display",
  "cart_failed", "unverifiable", "hint_only", "coupons_disabled",
]);

export const Candidate = z.object({
  kind: Kind,
  code: z.string().nullable(),
  discount_type: DiscountType,
  value: z.number().nullable(), // percent và up_to_percent: 0.01–100; amount: theo tiền tệ của market
  min_order: z.number().positive().nullable(),
  product: z.string().nullable(),
  first_order_only: z.boolean(),
  ends: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  target_url: z.string().url().nullable(), // deal bắt buộc có; với code thì importer bỏ qua
  source: z.enum(["brand_site", "exclusive", "tenereteam", "hotdeals", "goodshop", "slickdeals", "simplycodes", "topup"]),
  evidence: Evidence,
  status: VerifyStatus,
});

export const Offer = Candidate.extend({
  title: z.string().max(60),
  exclusive: z.boolean(),
  score: z.number().min(0).max(1),
});

export type Brand = z.infer<typeof Brand>;
export type Candidate = z.infer<typeof Candidate>;
export type Offer = z.infer<typeof Offer>;
