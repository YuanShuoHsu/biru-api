ALTER TABLE "member_tier_history" ADD COLUMN "notified_at" timestamp;--> statement-breakpoint
ALTER TABLE "member_tier_status" ADD COLUMN "retention_reminded_at" timestamp;--> statement-breakpoint
UPDATE "member_tier_history" SET "notified_at" = now() AT TIME ZONE 'UTC';
