CREATE TYPE "public"."member_tier_change_reason" AS ENUM('qualified', 'expired', 'refund');--> statement-breakpoint
CREATE TYPE "public"."member_tier" AS ENUM('kitten', 'meowian', 'master');--> statement-breakpoint
CREATE TABLE "member_tier_history" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"from_tier" "member_tier" NOT NULL,
	"to_tier" "member_tier" NOT NULL,
	"reason" "member_tier_change_reason" NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_tier_status" (
	"user_id" text PRIMARY KEY NOT NULL,
	"tier" "member_tier" NOT NULL,
	"qualified_at" timestamp NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "member_tier_history" ADD CONSTRAINT "member_tier_history_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_tier_status" ADD CONSTRAINT "member_tier_status_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memberTierHistory_userId_createdAt_idx" ON "member_tier_history" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "memberTierStatus_expiresAt_idx" ON "member_tier_status" USING btree ("expires_at");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."member_tier_history" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."member_tier_status" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();