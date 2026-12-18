ALTER TABLE "order_review" ADD COLUMN "reply_notified_at" timestamp;--> statement-breakpoint
UPDATE "order_review"
SET "reply_notified_at" = "replied_at"
WHERE "reply" IS NOT NULL;
