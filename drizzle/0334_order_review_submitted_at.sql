ALTER TABLE "order_review" ADD COLUMN "submitted_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
UPDATE "order_review" SET "submitted_at" = "created_at";--> statement-breakpoint
CREATE INDEX "orderReview_submittedAt_idx" ON "order_review" USING btree ("submitted_at");