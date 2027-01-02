CREATE TABLE "dev_reuse" (
	"link" text PRIMARY KEY NOT NULL,
	"domain" text NOT NULL,
	"brand" jsonb NOT NULL,
	"offers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"run_id" text,
	"offers_kept" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
