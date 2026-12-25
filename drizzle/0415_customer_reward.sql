ALTER TYPE "public"."audit_resource" ADD VALUE 'customerRewardSetting';--> statement-breakpoint
ALTER TYPE "public"."user_coupon_source" ADD VALUE 'customerReward';--> statement-breakpoint
CREATE TABLE "customer_reward" (
	"id" text PRIMARY KEY NOT NULL,
	"setting_id" text NOT NULL,
	"board" "leaderboard_board",
	"max_rank" integer,
	"milestone_serial" integer,
	"coupon_id" text,
	"points" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "customer_reward_target" CHECK (("customer_reward"."board" IS NULL) = ("customer_reward"."max_rank" IS NULL) AND ("customer_reward"."board" IS NULL) <> ("customer_reward"."milestone_serial" IS NULL)),
	CONSTRAINT "customer_reward_prize" CHECK (("customer_reward"."coupon_id" IS NULL) <> ("customer_reward"."points" IS NULL)),
	CONSTRAINT "customer_reward_positive" CHECK ("customer_reward"."max_rank" > 0 AND "customer_reward"."points" > 0),
	CONSTRAINT "customer_reward_milestone_power_of_ten" CHECK ("customer_reward"."milestone_serial"::text ~ '^10*$')
);
--> statement-breakpoint
ALTER TABLE "customer_reward" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_reward_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"milestone_id" text,
	"settlement_id" text,
	"coupon_id" text,
	"points" integer,
	"issued_at" timestamp,
	"point_transaction_id" text,
	"user_coupon_id" text,
	"notified_at" timestamp,
	"revoked_at" timestamp,
	"revocation_notified_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "customer_reward_grant_source" CHECK (("customer_reward_grant"."milestone_id" IS NULL) <> ("customer_reward_grant"."settlement_id" IS NULL)),
	CONSTRAINT "customer_reward_grant_prize" CHECK (("customer_reward_grant"."coupon_id" IS NULL) <> ("customer_reward_grant"."points" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "customer_reward_grant" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_reward_setting" (
	"id" text PRIMARY KEY NOT NULL,
	"milestone_notice_remaining" integer NOT NULL,
	"organization_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "customer_reward_setting_id_scope" CHECK ("customer_reward_setting"."id" = COALESCE("customer_reward_setting"."organization_id", 'brand')),
	CONSTRAINT "customer_reward_setting_notice_not_negative" CHECK ("customer_reward_setting"."milestone_notice_remaining" >= 0)
);
--> statement-breakpoint
ALTER TABLE "customer_reward_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_reward" ADD CONSTRAINT "customer_reward_setting_id_customer_reward_setting_id_fk" FOREIGN KEY ("setting_id") REFERENCES "public"."customer_reward_setting"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_reward" ADD CONSTRAINT "customer_reward_coupon_id_coupon_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupon"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_reward_grant" ADD CONSTRAINT "customer_reward_grant_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_reward_grant" ADD CONSTRAINT "customer_reward_grant_milestone_id_customer_milestone_id_fk" FOREIGN KEY ("milestone_id") REFERENCES "public"."customer_milestone"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_reward_grant" ADD CONSTRAINT "customer_reward_grant_settlement_id_leaderboard_settlement_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."leaderboard_settlement"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_reward_grant" ADD CONSTRAINT "customer_reward_grant_coupon_id_coupon_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupon"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_reward_grant" ADD CONSTRAINT "customer_reward_grant_point_transaction_id_point_transaction_id_fk" FOREIGN KEY ("point_transaction_id") REFERENCES "public"."point_transaction"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_reward_grant" ADD CONSTRAINT "customer_reward_grant_user_coupon_id_user_coupon_id_fk" FOREIGN KEY ("user_coupon_id") REFERENCES "public"."user_coupon"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_reward_setting" ADD CONSTRAINT "customer_reward_setting_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customerReward_settingId_board_maxRank_idx" ON "customer_reward" USING btree ("setting_id","board","max_rank");--> statement-breakpoint
CREATE UNIQUE INDEX "customerReward_settingId_milestoneSerial_idx" ON "customer_reward" USING btree ("setting_id","milestone_serial");--> statement-breakpoint
CREATE INDEX "customerReward_couponId_idx" ON "customer_reward" USING btree ("coupon_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customerRewardGrant_milestoneId_idx" ON "customer_reward_grant" USING btree ("milestone_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customerRewardGrant_settlementId_userId_idx" ON "customer_reward_grant" USING btree ("settlement_id","user_id");--> statement-breakpoint
CREATE INDEX "customerRewardGrant_couponId_idx" ON "customer_reward_grant" USING btree ("coupon_id");--> statement-breakpoint
CREATE INDEX "customerRewardGrant_pointTransactionId_idx" ON "customer_reward_grant" USING btree ("point_transaction_id");--> statement-breakpoint
CREATE INDEX "customerRewardGrant_userCouponId_idx" ON "customer_reward_grant" USING btree ("user_coupon_id");--> statement-breakpoint
CREATE INDEX "customerRewardGrant_userId_idx" ON "customer_reward_grant" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."customer_reward" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."customer_reward_grant" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."customer_reward_setting" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
