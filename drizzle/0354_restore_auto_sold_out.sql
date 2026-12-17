UPDATE "offer"
SET "availability" = 'InStock', "auto_sold_out" = false, "updated_at" = now()
WHERE "auto_sold_out"
  AND "availability" = 'SoldOut'
  AND CASE
    WHEN jsonb_typeof("inventory_level" -> 'value') = 'number'
      THEN ("inventory_level" ->> 'value')::numeric >= 1
    ELSE true
  END;--> statement-breakpoint
UPDATE "modifier"
SET "availability" = 'InStock', "auto_sold_out" = false, "updated_at" = now()
WHERE "auto_sold_out"
  AND "availability" = 'SoldOut'
  AND CASE
    WHEN jsonb_typeof("inventory_level" -> 'value') = 'number'
      THEN ("inventory_level" ->> 'value')::numeric >= 1
    ELSE true
  END;
