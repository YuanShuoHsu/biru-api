ALTER TABLE "order" ADD COLUMN "fire_at" timestamp;--> statement-breakpoint
ALTER TABLE "order" ADD COLUMN "fired_at" timestamp;--> statement-breakpoint
UPDATE "order" SET "fire_at" = "payment_date", "fired_at" = "payment_date" WHERE "payment_date" IS NOT NULL AND "order_status" IN ('OrderProcessing', 'OrderPickupAvailable', 'OrderDelivered', 'OrderReturned');--> statement-breakpoint
CREATE INDEX "order_unfired_fireAt_idx" ON "order" USING btree ("fire_at") WHERE "order"."order_status" = 'OrderProcessing' and "order"."fired_at" is null;