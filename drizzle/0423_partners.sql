CREATE TYPE "public"."partner_commission_type" AS ENUM('fixed', 'percentage');--> statement-breakpoint
ALTER TYPE "public"."audit_resource" ADD VALUE 'partner';--> statement-breakpoint
ALTER TYPE "public"."audit_resource" ADD VALUE 'partnerCommissionPlan';--> statement-breakpoint
ALTER TYPE "public"."coupon_issue_trigger" ADD VALUE 'partner';--> statement-breakpoint
CREATE TABLE "partner" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"contact" text,
	"note" text,
	"commission_plan_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "partner" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "partner_code" (
	"coupon_id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"disabled_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "partner_code" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "partner_commission_plan" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"commission_type" "partner_commission_type" NOT NULL,
	"commission_value" numeric(10, 2) NOT NULL,
	"new_customer_commission_value" numeric(10, 2),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "partner_commission_plan_not_negative" CHECK ("partner_commission_plan"."commission_value" >= 0 AND "partner_commission_plan"."new_customer_commission_value" >= 0),
	CONSTRAINT "partner_commission_plan_percentage" CHECK ("partner_commission_plan"."commission_type" <> 'percentage' OR ("partner_commission_plan"."commission_value" <= 100 AND COALESCE("partner_commission_plan"."new_customer_commission_value", 0) <= 100))
);
--> statement-breakpoint
ALTER TABLE "partner_commission_plan" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "partner_order" (
	"order_id" text PRIMARY KEY NOT NULL,
	"coupon_id" text NOT NULL,
	"commission_type" "partner_commission_type" NOT NULL,
	"commission_value" numeric(10, 2) NOT NULL,
	"is_new_customer" boolean NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "partner_order" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "partner" ADD CONSTRAINT "partner_commission_plan_id_partner_commission_plan_id_fk" FOREIGN KEY ("commission_plan_id") REFERENCES "public"."partner_commission_plan"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_code" ADD CONSTRAINT "partner_code_coupon_id_coupon_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupon"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_code" ADD CONSTRAINT "partner_code_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_order" ADD CONSTRAINT "partner_order_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_order" ADD CONSTRAINT "partner_order_coupon_id_partner_code_coupon_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."partner_code"("coupon_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "partner_commissionPlanId_idx" ON "partner" USING btree ("commission_plan_id");--> statement-breakpoint
CREATE INDEX "partnerCode_partnerId_idx" ON "partner_code" USING btree ("partner_id");--> statement-breakpoint
CREATE INDEX "partnerOrder_couponId_idx" ON "partner_order" USING btree ("coupon_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."partner" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."partner_code" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."partner_commission_plan" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."partner_order" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
