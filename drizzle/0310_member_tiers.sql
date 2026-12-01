CREATE TYPE "public"."member_tier_change_reason" AS ENUM('qualified', 'expired', 'refund');--> statement-breakpoint
CREATE TYPE "public"."member_tier" AS ENUM('starter', 'bronze', 'silver', 'gold');--> statement-breakpoint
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
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."member_tier_status" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "member_tier_status" ("user_id", "tier", "qualified_at", "expires_at", "created_at", "updated_at")
SELECT
	"user_id",
	CASE
		WHEN SUM("points") >= 200 THEN 'gold'::"member_tier"
		WHEN SUM("points") >= 100 THEN 'silver'::"member_tier"
		ELSE 'bronze'::"member_tier"
	END,
	now() AT TIME ZONE 'UTC',
	((((now() AT TIME ZONE 'Asia/Taipei')::date + interval '1 year')::date + 1)::timestamp AT TIME ZONE 'Asia/Taipei' - interval '1 millisecond') AT TIME ZONE 'UTC',
	now() AT TIME ZONE 'UTC',
	now() AT TIME ZONE 'UTC'
FROM "point_transaction"
WHERE "type" IN ('earn', 'revoke') AND "expires_at" > now() AT TIME ZONE 'UTC'
GROUP BY "user_id"
HAVING SUM("points") >= 40;--> statement-breakpoint
INSERT INTO "member_tier_history" ("id", "user_id", "from_tier", "to_tier", "reason", "created_at")
SELECT gen_random_uuid()::text, "user_id", 'starter', "tier", 'qualified', "qualified_at"
FROM "member_tier_status";
