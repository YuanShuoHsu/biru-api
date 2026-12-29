ALTER TABLE "partner" ADD COLUMN "results_token_hash" text;--> statement-breakpoint
ALTER TABLE "partner" ADD COLUMN "results_token_created_at" timestamp;--> statement-breakpoint
ALTER TABLE "partner" ADD CONSTRAINT "partner_results_token_hash_unique" UNIQUE("results_token_hash");