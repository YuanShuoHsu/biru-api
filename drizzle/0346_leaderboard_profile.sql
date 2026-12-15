CREATE TYPE "public"."leaderboard_display" AS ENUM('anonymous', 'name', 'nickname');--> statement-breakpoint
CREATE TYPE "public"."moderation_status" AS ENUM('pending', 'passed', 'rejected');--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "leaderboard_consent_at" timestamp;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "leaderboard_display" "leaderboard_display" DEFAULT 'anonymous' NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "leaderboard_nickname" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "leaderboard_nickname_member_avatar" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "leaderboard_nickname_moderation_status" "moderation_status" DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "name_moderation_status" "moderation_status" DEFAULT 'pending' NOT NULL;