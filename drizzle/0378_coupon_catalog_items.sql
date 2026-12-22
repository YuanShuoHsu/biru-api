-- 優惠券的指定品項改存目錄品項 id：門市上架列 id 換成它連結的目錄品項，對不到的照舊保留
UPDATE "coupon"
SET "menu_item_ids" = (
  SELECT array_agg("mapped"."id" ORDER BY "mapped"."position")
  FROM (
    SELECT COALESCE("menu_item"."catalog_item_id", "target"."id") AS "id", min("target"."position") AS "position"
    FROM unnest("coupon"."menu_item_ids") WITH ORDINALITY AS "target"("id", "position")
    LEFT JOIN "menu_item" ON "menu_item"."id" = "target"."id"
    GROUP BY 1
  ) AS "mapped"
)
WHERE EXISTS (
  SELECT 1
  FROM "menu_item"
  WHERE "menu_item"."id" = ANY("coupon"."menu_item_ids")
    AND "menu_item"."catalog_item_id" <> "menu_item"."id"
);
