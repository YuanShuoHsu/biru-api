ALTER TYPE "public"."audit_resource" ADD VALUE 'promotion';--> statement-breakpoint
CREATE TABLE "promotion" (
	"id" text PRIMARY KEY NOT NULL,
	"name" jsonb NOT NULL,
	"discount_type" "coupon_discount_type" NOT NULL,
	"discount_value" numeric(10, 2) NOT NULL,
	"is_member_only" boolean DEFAULT false NOT NULL,
	"applicable_organization_ids" text[],
	"catalog_item_ids" text[] NOT NULL,
	"catalog_section_ids" text[] NOT NULL,
	"available_hours" text,
	"valid_from" timestamp,
	"valid_through" timestamp,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "promotion_discount_value" CHECK ("promotion"."discount_value" > 0),
	CONSTRAINT "promotion_discount_percentage" CHECK ("promotion"."discount_type" <> 'percentage' OR "promotion"."discount_value" <= 100)
);
--> statement-breakpoint
ALTER TABLE "promotion" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_item" ADD COLUMN "promotions" jsonb;--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."promotion" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();