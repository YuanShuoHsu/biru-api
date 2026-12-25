ALTER TYPE "public"."audit_resource" ADD VALUE 'referralSetting';--> statement-breakpoint
ALTER TYPE "public"."user_coupon_source" ADD VALUE 'referral';--> statement-breakpoint
CREATE TABLE "referral" (
	"id" text PRIMARY KEY NOT NULL,
	"referred_user_id" text,
	"referrer_user_id" text NOT NULL,
	"user_coupon_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "referral" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "referral_code" (
	"user_id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "referral_code_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "referral_code" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "referral_reward" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text,
	"referral_id" text NOT NULL,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "referral_reward" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "referral_setting" (
	"id" text PRIMARY KEY DEFAULT 'brand' NOT NULL,
	"is_enabled" boolean NOT NULL,
	"monthly_reward_limit" integer NOT NULL,
	"referred_coupon_id" text NOT NULL,
	"referrer_coupon_id" text,
	"referrer_points" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "referral_setting_single_row" CHECK ("referral_setting"."id" = 'brand'),
	CONSTRAINT "referral_setting_prize" CHECK (("referral_setting"."referrer_coupon_id" IS NULL) <> ("referral_setting"."referrer_points" IS NULL)),
	CONSTRAINT "referral_setting_positive" CHECK ("referral_setting"."monthly_reward_limit" > 0 AND "referral_setting"."referrer_points" > 0)
);
--> statement-breakpoint
ALTER TABLE "referral_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_reward_grant" DROP CONSTRAINT "customer_reward_grant_source";--> statement-breakpoint
ALTER TABLE "customer_reward_grant" ADD COLUMN "referral_reward_id" text;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_referred_user_id_user_id_fk" FOREIGN KEY ("referred_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_referrer_user_id_user_id_fk" FOREIGN KEY ("referrer_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_user_coupon_id_user_coupon_id_fk" FOREIGN KEY ("user_coupon_id") REFERENCES "public"."user_coupon"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_code" ADD CONSTRAINT "referral_code_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_reward" ADD CONSTRAINT "referral_reward_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_reward" ADD CONSTRAINT "referral_reward_referral_id_referral_id_fk" FOREIGN KEY ("referral_id") REFERENCES "public"."referral"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_setting" ADD CONSTRAINT "referral_setting_referred_coupon_id_coupon_id_fk" FOREIGN KEY ("referred_coupon_id") REFERENCES "public"."coupon"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_setting" ADD CONSTRAINT "referral_setting_referrer_coupon_id_coupon_id_fk" FOREIGN KEY ("referrer_coupon_id") REFERENCES "public"."coupon"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "referral_referredUserId_idx" ON "referral" USING btree ("referred_user_id");--> statement-breakpoint
CREATE INDEX "referral_createdAt_idx" ON "referral" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "referral_referrerUserId_idx" ON "referral" USING btree ("referrer_user_id");--> statement-breakpoint
CREATE INDEX "referral_userCouponId_idx" ON "referral" USING btree ("user_coupon_id");--> statement-breakpoint
CREATE UNIQUE INDEX "referralReward_referralId_active_idx" ON "referral_reward" USING btree ("referral_id") WHERE "referral_reward"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "referralReward_createdAt_idx" ON "referral_reward" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "referralReward_orderId_idx" ON "referral_reward" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "referralSetting_referredCouponId_idx" ON "referral_setting" USING btree ("referred_coupon_id");--> statement-breakpoint
CREATE INDEX "referralSetting_referrerCouponId_idx" ON "referral_setting" USING btree ("referrer_coupon_id");--> statement-breakpoint
ALTER TABLE "customer_reward_grant" ADD CONSTRAINT "customer_reward_grant_referral_reward_id_referral_reward_id_fk" FOREIGN KEY ("referral_reward_id") REFERENCES "public"."referral_reward"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customerRewardGrant_referralRewardId_idx" ON "customer_reward_grant" USING btree ("referral_reward_id");--> statement-breakpoint
ALTER TABLE "customer_reward_grant" ADD CONSTRAINT "customer_reward_grant_source" CHECK (num_nonnulls("customer_reward_grant"."milestone_id", "customer_reward_grant"."settlement_id", "customer_reward_grant"."referral_reward_id") = 1);--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."referral" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."referral_code" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."referral_reward" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."referral_setting" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
