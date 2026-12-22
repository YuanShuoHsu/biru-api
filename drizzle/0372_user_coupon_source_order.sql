ALTER TABLE "user_coupon" ADD COLUMN "source_order_id" text;--> statement-breakpoint
ALTER TABLE "user_coupon" ADD CONSTRAINT "user_coupon_source_order_id_order_id_fk" FOREIGN KEY ("source_order_id") REFERENCES "public"."order"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "userCoupon_sourceOrderId_couponId_unique" ON "user_coupon" USING btree ("source_order_id","coupon_id");--> statement-breakpoint
WITH "earned" AS (
  SELECT
    "coupon"."id" AS "coupon_id",
    "order"."id" AS "order_id",
    "order"."user_id",
    row_number() OVER (PARTITION BY "coupon"."id", "order"."user_id" ORDER BY "order"."payment_date", "order"."id") AS "position"
  FROM "coupon"
  JOIN "order" ON "order"."payment_date" >= COALESCE("coupon"."valid_from", "coupon"."created_at")
  JOIN "organization" ON "organization"."id" = "order"."seller_id"
  WHERE "coupon"."issue_trigger" = 'spend'
    AND "order"."user_id" IS NOT NULL
    AND "order"."order_status" NOT IN ('OrderCancelled', 'OrderProblem', 'OrderReturned')
    AND "organization"."currency" = "coupon"."discount_currency"
    AND ("coupon"."applicable_organization_ids" IS NULL OR "order"."seller_id" = ANY("coupon"."applicable_organization_ids"))
    AND (
      SELECT COALESCE(SUM("order_item"."unit_price" * "order_item"."order_quantity"), 0)
      FROM "order_item"
      WHERE "order_item"."order_id" = "order"."id"
    ) - COALESCE("order"."discount", 0) >= "coupon"."issue_min_spend"
), "issued" AS (
  SELECT
    "user_coupon"."id",
    "user_coupon"."coupon_id",
    "user_coupon"."user_id",
    row_number() OVER (PARTITION BY "user_coupon"."coupon_id", "user_coupon"."user_id" ORDER BY "user_coupon"."created_at", "user_coupon"."id") AS "position"
  FROM "user_coupon"
  JOIN "coupon" ON "coupon"."id" = "user_coupon"."coupon_id"
  WHERE "user_coupon"."source" = 'spend'
    AND "user_coupon"."created_at" >= COALESCE("coupon"."valid_from", "coupon"."created_at")
)
UPDATE "user_coupon"
SET "source_order_id" = "earned"."order_id"
FROM "issued"
JOIN "earned" ON "earned"."coupon_id" = "issued"."coupon_id"
  AND "earned"."user_id" = "issued"."user_id"
  AND "earned"."position" = "issued"."position"
WHERE "user_coupon"."id" = "issued"."id";
