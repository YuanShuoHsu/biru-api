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
      'these stores have menu sections or items not linked to the brand catalog; run scripts/migrate-menu-catalog.ts --apply (it refuses once this migration has run) or delete those rows, then migrate again: %',
      "unlinked";
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "menu_item" ALTER COLUMN "name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "menu_section" ALTER COLUMN "name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "modifier" ALTER COLUMN "modifier_group_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "modifier" ALTER COLUMN "display_name" DROP NOT NULL;