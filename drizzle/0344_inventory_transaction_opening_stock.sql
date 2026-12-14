ALTER TABLE "inventory_transaction" ADD COLUMN "opening_stock" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "inventory_transaction" AS "transaction"
SET "opening_stock" = true
FROM "ingredient"
WHERE "ingredient"."id" = "transaction"."ingredient_id"
  AND "transaction"."quantity" > 0
  AND "transaction"."order_id" IS NULL
  AND "transaction"."production_batch_id" IS NULL
  AND "transaction"."waste_reason" IS NULL
  AND "transaction"."receipt_id" IS NULL
  AND "transaction"."created_at" >= "ingredient"."created_at"
  AND "transaction"."created_at" < "ingredient"."created_at" + interval '1 minute'
  AND NOT EXISTS (
    SELECT 1
    FROM "inventory_transaction" AS "earlier"
    WHERE "earlier"."ingredient_id" = "transaction"."ingredient_id"
      AND ("earlier"."created_at", "earlier"."id") < ("transaction"."created_at", "transaction"."id")
  );
