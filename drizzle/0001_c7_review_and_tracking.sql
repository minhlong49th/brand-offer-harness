ALTER TABLE "brands" ADD COLUMN "needs_review" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "brands" ADD COLUMN "review_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "brands" ADD COLUMN "reviewed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "offer_scores" ADD COLUMN "run_id" text;--> statement-breakpoint
ALTER TABLE "offer_scores" ADD COLUMN "parts" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "offer_scores" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "offer_scores" ADD COLUMN "verify_status" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "offer_key" text NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "needs_review" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "review_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "decision" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "decided_source_sha" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "source_sha" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "threshold_history" ADD COLUMN "old_threshold" real;--> statement-breakpoint
ALTER TABLE "threshold_history" ADD COLUMN "scoring" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "offers_domain_key_idx" ON "offers" USING btree ("domain","offer_key");--> statement-breakpoint
-- View cho NocoDB: hàng duyệt offer. Long đặt decision = approve hoặc reject (và sửa giá trị nếu cần) trên bảng offers.
CREATE VIEW "v_review_offers" AS
  SELECT o.id, o.domain, o.kind, o.code, o.discount_type, o.value, o.min_order, o.ends, o.title, o.score, o.published,
         o.review_reasons, o.decision, o.source, o.status, o.evidence->>'url' AS source_url, o.evidence->>'quote' AS quote, o.updated_at
  FROM "offers" o WHERE o.active AND o.needs_review AND o.decision IS NULL;--> statement-breakpoint
-- View cho NocoDB: mỗi kết quả thật kèm điểm của offer ngay trước lúc đó và khoảng điểm 0.05.
CREATE VIEW "v_offer_outcomes_scored" AS
  SELECT oc.id, oc.offer_id, oc.outcome, oc.source AS outcome_source, oc.at, s.score, s.published, s.threshold,
         floor(s.score * 20) / 20 AS bucket
  FROM "offer_outcomes" oc
  JOIN LATERAL (SELECT * FROM "offer_scores" s WHERE s.offer_id = oc.offer_id AND s.at <= oc.at ORDER BY s.at DESC, s.id DESC LIMIT 1) s ON true;
