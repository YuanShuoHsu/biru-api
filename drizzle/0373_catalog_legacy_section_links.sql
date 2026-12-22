DO $$
DECLARE "unlinked" text;
BEGIN
  SELECT string_agg(DISTINCT o."slug", ', ' ORDER BY o."slug") INTO "unlinked"
  FROM (
    SELECT "menu_id" FROM "menu_section" WHERE "catalog_section_id" IS NULL
    UNION
    SELECT "menu_id" FROM "menu_item" WHERE "catalog_item_id" IS NULL
  ) u
  JOIN "menu" m ON m."id" = u."menu_id"
  JOIN "organization" o ON o."id" = m."organization_id";

  IF "unlinked" IS NOT NULL THEN
    RAISE EXCEPTION
      'these stores have menu sections or items not linked to the brand catalog, so clearing their legacy section links would lose where they belong; link or delete those rows (the migration script no longer runs after 0367), then migrate again: %',
      "unlinked";
  END IF;
END $$;--> statement-breakpoint
UPDATE "menu_item" SET "menu_section_id" = NULL WHERE "menu_section_id" IS NOT NULL;--> statement-breakpoint
UPDATE "offer" SET "menu_section_id" = NULL WHERE "menu_section_id" IS NOT NULL;--> statement-breakpoint
UPDATE "menu_section" SET "parent_section_id" = NULL WHERE "parent_section_id" IS NOT NULL;--> statement-breakpoint
UPDATE "offer" o SET "price" = NULL, "price_specification" = NULL
FROM "menu_item" i
JOIN "catalog_item" c ON c."id" = i."catalog_item_id"
WHERE i."id" = o."menu_item_id"
  AND c."owner_organization_id" IS NULL
  AND o."price" = c."suggested_price"
  AND o."price_specification" IS NOT DISTINCT FROM c."price_specification";--> statement-breakpoint
UPDATE "modifier" m SET "price_adjustment" = NULL
FROM "catalog_modifier" c
JOIN "catalog_modifier_group" g ON g."id" = c."catalog_modifier_group_id"
WHERE c."id" = m."catalog_modifier_id"
  AND g."owner_organization_id" IS NULL
  AND m."price_adjustment" = c."price_adjustment";
