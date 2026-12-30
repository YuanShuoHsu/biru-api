ALTER TABLE "delivery_order" ADD COLUMN "commission_rate" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "delivery_platform_store" ADD COLUMN "commission_rate" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "delivery_platform_store" ADD CONSTRAINT "delivery_platform_store_commission_rate" CHECK ("delivery_platform_store"."commission_rate" BETWEEN 0 AND 100);