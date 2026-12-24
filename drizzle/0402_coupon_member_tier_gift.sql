ALTER TYPE "public"."coupon_issue_trigger" ADD VALUE 'memberTier';--> statement-breakpoint
ALTER TYPE "public"."user_coupon_source" ADD VALUE 'memberTier';--> statement-breakpoint
ALTER TABLE "coupon" ADD COLUMN "free_drink" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_coupon" ADD COLUMN "member_tier" "member_tier";--> statement-breakpoint
ALTER TABLE "user_coupon" ADD COLUMN "revoked_at" timestamp;