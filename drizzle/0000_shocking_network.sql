CREATE TABLE "brands" (
	"domain" text PRIMARY KEY NOT NULL,
	"brand" text NOT NULL,
	"affiliate_link" text NOT NULL,
	"platform" text DEFAULT 'other' NOT NULL,
	"currency" text,
	"market" text,
	"brand_type" text,
	"logo" text,
	"about" text,
	"categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_run_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "browser_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"candidate_id" integer NOT NULL,
	"domain" text NOT NULL,
	"code" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"result" text,
	"screenshot_note" text
);
--> statement-breakpoint
CREATE TABLE "candidates" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"domain" text NOT NULL,
	"kind" text NOT NULL,
	"code" text,
	"discount_type" text NOT NULL,
	"value" real,
	"min_order" real,
	"product" text,
	"first_order_only" boolean DEFAULT false NOT NULL,
	"ends" date,
	"target_url" text,
	"source" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"status" text NOT NULL,
	"dropped" text
);
--> statement-breakpoint
CREATE TABLE "exclusive_codes" (
	"id" serial PRIMARY KEY NOT NULL,
	"domain" text NOT NULL,
	"code" text NOT NULL,
	"discount_type" text NOT NULL,
	"value" real,
	"min_order" real,
	"ends" date,
	"note" text,
	"added_by" text DEFAULT 'long' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_calls" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"domain" text NOT NULL,
	"step" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer NOT NULL,
	"output_tokens" integer NOT NULL,
	"cost_usd" numeric(10, 6) NOT NULL,
	"ms" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offer_outcomes" (
	"id" serial PRIMARY KEY NOT NULL,
	"offer_id" integer NOT NULL,
	"outcome" text NOT NULL,
	"source" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offer_scores" (
	"id" serial PRIMARY KEY NOT NULL,
	"offer_id" integer NOT NULL,
	"score" real NOT NULL,
	"threshold" real NOT NULL,
	"published" boolean NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offers" (
	"id" serial PRIMARY KEY NOT NULL,
	"domain" text NOT NULL,
	"kind" text NOT NULL,
	"code" text,
	"discount_type" text NOT NULL,
	"value" real,
	"min_order" real,
	"product" text,
	"first_order_only" boolean DEFAULT false NOT NULL,
	"ends" date,
	"target_url" text,
	"source" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"status" text NOT NULL,
	"title" text NOT NULL,
	"exclusive" boolean DEFAULT false NOT NULL,
	"score" real NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pages" (
	"id" serial PRIMARY KEY NOT NULL,
	"domain" text NOT NULL,
	"url" text NOT NULL,
	"kind" text NOT NULL,
	"sha256" text NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" text PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"input_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"cost_usd" numeric(10, 4) DEFAULT '0' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "threshold_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"threshold" real NOT NULL,
	"reason" text NOT NULL,
	"decided_by" text DEFAULT 'long' NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"candidate_id" integer NOT NULL,
	"method" text NOT NULL,
	"result" text NOT NULL,
	"currency" text,
	"cart_total_before" integer,
	"cart_total_after" integer,
	"message" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "browser_jobs" ADD CONSTRAINT "browser_jobs_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_outcomes" ADD CONSTRAINT "offer_outcomes_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_scores" ADD CONSTRAINT "offer_scores_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verifications" ADD CONSTRAINT "verifications_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "candidates_run_domain_idx" ON "candidates" USING btree ("run_id","domain");--> statement-breakpoint
CREATE UNIQUE INDEX "exclusive_codes_domain_code_idx" ON "exclusive_codes" USING btree ("domain","code");--> statement-breakpoint
CREATE INDEX "offers_domain_idx" ON "offers" USING btree ("domain");--> statement-breakpoint
CREATE UNIQUE INDEX "pages_url_idx" ON "pages" USING btree ("url");--> statement-breakpoint
CREATE INDEX "pages_domain_idx" ON "pages" USING btree ("domain");