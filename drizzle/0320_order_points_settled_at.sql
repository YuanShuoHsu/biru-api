ALTER TABLE "order" ADD COLUMN "points_settled_at" timestamp;--> statement-breakpoint
UPDATE "order"
SET "points_settled_at" = "point_transaction"."created_at"
FROM "point_transaction"
WHERE "point_transaction"."order_id" = "order"."id"
	AND "point_transaction"."type" = 'earn'
	AND "order"."payment_date" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "order_sellerId_pointsUnsettled_idx" ON "order" USING btree ("seller_id") WHERE "order"."points_settled_at" is null and "order"."payment_date" is not null and "order"."user_id" is not null;
