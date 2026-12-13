CREATE TYPE "public"."purchase_order_source" AS ENUM('manual', 'auto');--> statement-breakpoint
ALTER TABLE "purchase_order" ADD COLUMN "source" "purchase_order_source" DEFAULT 'manual' NOT NULL;--> statement-breakpoint
UPDATE "purchase_order" SET "source" = 'auto' WHERE "created_by" IS NULL AND NOT EXISTS (SELECT 1 FROM "audit_log" WHERE "audit_log"."resource"::text = 'purchaseOrder' AND "audit_log"."resource_id" = "purchase_order"."id" AND "audit_log"."action"::text = 'create');
