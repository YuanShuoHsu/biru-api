CREATE TYPE "public"."prepaid_ticket_status" AS ENUM('unused', 'redeemed', 'refunded', 'invalid');--> statement-breakpoint
CREATE TYPE "public"."prepaid_ticket_type" AS ENUM('paid', 'gift');--> statement-breakpoint
ALTER TYPE "public"."audit_resource" ADD VALUE 'prepaidPlan';--> statement-breakpoint
CREATE TABLE "prepaid_plan" (
	"id" text PRIMARY KEY NOT NULL,
	"name" jsonb NOT NULL,
	"catalog_item_id" text NOT NULL,
	"paid_quantity" integer NOT NULL,
	"gift_quantity" integer DEFAULT 0 NOT NULL,
	"unit_price" numeric(10, 2) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "prepaidPlan_paid_quantity" CHECK ("prepaid_plan"."paid_quantity" BETWEEN 1 AND 100),
	CONSTRAINT "prepaidPlan_gift_quantity" CHECK ("prepaid_plan"."gift_quantity" >= 0),
	CONSTRAINT "prepaidPlan_unit_price" CHECK ("prepaid_plan"."unit_price" >= 1 AND "prepaid_plan"."unit_price" = trunc("prepaid_plan"."unit_price"))
);
--> statement-breakpoint
ALTER TABLE "prepaid_plan" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "prepaid_purchase" (
	"order_id" text PRIMARY KEY NOT NULL,
	"gift_quantity" integer NOT NULL,
	"issue_requested_at" timestamp,
	"issue_checked_at" timestamp,
	"issue_error" text,
	"issued_at" timestamp,
	"escrow_expires_on" date,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "prepaid_purchase" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "prepaid_ticket" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"type" "prepaid_ticket_type" NOT NULL,
	"status" "prepaid_ticket_status" DEFAULT 'unused' NOT NULL,
	"ticket_no" text,
	"write_off_no" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "prepaid_ticket_ticket_no_unique" UNIQUE("ticket_no")
);
--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order" ADD COLUMN "prepaid_plan_id" text;--> statement-breakpoint
ALTER TABLE "prepaid_plan" ADD CONSTRAINT "prepaid_plan_catalog_item_id_catalog_item_id_fk" FOREIGN KEY ("catalog_item_id") REFERENCES "public"."catalog_item"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prepaid_purchase" ADD CONSTRAINT "prepaid_purchase_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD CONSTRAINT "prepaid_ticket_order_id_prepaid_purchase_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."prepaid_purchase"("order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prepaidPlan_catalogItemId_idx" ON "prepaid_plan" USING btree ("catalog_item_id");--> statement-breakpoint
CREATE INDEX "prepaidPurchase_unissued_idx" ON "prepaid_purchase" USING btree ("issue_checked_at") WHERE "prepaid_purchase"."issued_at" is null;--> statement-breakpoint
CREATE INDEX "prepaidTicket_orderId_idx" ON "prepaid_ticket" USING btree ("order_id");--> statement-breakpoint
ALTER TABLE "order" ADD CONSTRAINT "order_prepaid_plan_id_prepaid_plan_id_fk" FOREIGN KEY ("prepaid_plan_id") REFERENCES "public"."prepaid_plan"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_prepaidPlanId_idx" ON "order" USING btree ("prepaid_plan_id") WHERE "order"."prepaid_plan_id" is not null;--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."prepaid_plan" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."prepaid_purchase" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."prepaid_ticket" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();