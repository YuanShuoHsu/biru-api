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
  AND "transaction"."created_at" < "ingredient"."created_at" + interval '5 seconds'
  AND NOT EXISTS (
    SELECT 1
    FROM "inventory_transaction" AS "earlier"
    WHERE "earlier"."ingredient_id" = "transaction"."ingredient_id"
      AND ("earlier"."created_at", "earlier"."id") < ("transaction"."created_at", "transaction"."id")
  );--> statement-breakpoint
UPDATE "deleted_record" AS "transaction"
SET "data" = jsonb_set("transaction"."data", '{opening_stock}', 'true')
FROM "deleted_record" AS "ingredient"
WHERE "transaction"."table_name" = 'inventory_transaction'
  AND "ingredient"."table_name" = 'ingredient'
  AND "ingredient"."batch_id" = "transaction"."batch_id"
  AND "ingredient"."record_id" = "transaction"."data" ->> 'ingredient_id'
  AND ("transaction"."data" ->> 'quantity')::numeric > 0
  AND "transaction"."data" ->> 'order_id' IS NULL
  AND "transaction"."data" ->> 'production_batch_id' IS NULL
  AND "transaction"."data" ->> 'waste_reason' IS NULL
  AND "transaction"."data" ->> 'receipt_id' IS NULL
  AND ("transaction"."data" ->> 'created_at')::timestamp >= ("ingredient"."data" ->> 'created_at')::timestamp
  AND ("transaction"."data" ->> 'created_at')::timestamp < ("ingredient"."data" ->> 'created_at')::timestamp + interval '5 seconds'
  AND NOT EXISTS (
    SELECT 1
    FROM "deleted_record" AS "earlier"
    WHERE "earlier"."batch_id" = "transaction"."batch_id"
      AND "earlier"."table_name" = 'inventory_transaction'
      AND "earlier"."data" ->> 'ingredient_id' = "transaction"."data" ->> 'ingredient_id'
      AND (("earlier"."data" ->> 'created_at')::timestamp, "earlier"."record_id") < (("transaction"."data" ->> 'created_at')::timestamp, "transaction"."record_id")
  );
