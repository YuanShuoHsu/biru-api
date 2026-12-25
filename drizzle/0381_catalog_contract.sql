-- 不可復原：移除搬到品牌目錄後已沒有程式讀取的舊菜單欄位與三張舊表。
-- 沒連到目錄的 menu_section、menu_item 會讓下面的 SET NOT NULL 失敗，整個 migration 不生效
-- 沒連到目錄的選項列只掛在舊群組上，點餐與後台都讀不到
DELETE FROM "modifier" WHERE "catalog_modifier_id" IS NULL OR "menu_id" IS NULL;
--> statement-breakpoint
-- 每個上架列只留一直以來讀取的最早那筆 offer，才能改成一對一
DELETE FROM "offer"
WHERE "menu_item_id" IS NULL
  OR "id" <> (
    SELECT "first"."id" FROM "offer" AS "first"
    WHERE "first"."menu_item_id" = "offer"."menu_item_id"
    ORDER BY "first"."created_at", "first"."id"
    LIMIT 1
  );
--> statement-breakpoint
ALTER TABLE "menu_item" DROP CONSTRAINT "menuItem_fixed_sweetness_level";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP CONSTRAINT "menuItem_recommended_sweetness_level";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP CONSTRAINT "menu_item_menu_section_id_menu_section_id_fk";
--> statement-breakpoint
ALTER TABLE "menu_section" DROP CONSTRAINT "menu_section_parent_section_id_menu_section_id_fk";
--> statement-breakpoint
ALTER TABLE "modifier" DROP CONSTRAINT "modifier_modifier_group_id_modifier_group_id_fk";
--> statement-breakpoint
ALTER TABLE "offer" DROP CONSTRAINT "offer_menu_section_id_menu_section_id_fk";
--> statement-breakpoint
DROP TABLE "menu_item_add_on";
--> statement-breakpoint
DROP TABLE "menu_item_modifier_group";
--> statement-breakpoint
DROP TABLE "modifier_group";
--> statement-breakpoint
-- 這三張表的刪除紀錄已無處還原
DELETE FROM "deleted_record" WHERE "table_name" IN ('menu_item_add_on', 'menu_item_modifier_group', 'modifier_group');
--> statement-breakpoint
DROP INDEX "menuItem_menuSectionId_idx";
--> statement-breakpoint
DROP INDEX "menuSection_parentSectionId_idx";
--> statement-breakpoint
DROP INDEX "modifier_modifierGroupId_idx";
--> statement-breakpoint
DROP INDEX "offer_menuItemId_idx";
--> statement-breakpoint
DROP INDEX "offer_menuSectionId_idx";
--> statement-breakpoint
ALTER TABLE "menu_item" ALTER COLUMN "catalog_item_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "menu_section" ALTER COLUMN "catalog_section_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "modifier" ALTER COLUMN "menu_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "modifier" ALTER COLUMN "catalog_modifier_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "offer" ALTER COLUMN "menu_item_id" SET NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "offer_menuItemId_uidx" ON "offer" USING btree ("menu_item_id");
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "menu_section_id";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "name";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "description";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "image";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "suitable_for_diet";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "serving_temperatures";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "recommended_serving_temperature_level";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "sweetness";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "fixed_sweetness_level";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "recommended_sweetness_level";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "nutrition";
--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "sort_order";
--> statement-breakpoint
ALTER TABLE "menu_section" DROP COLUMN "parent_section_id";
--> statement-breakpoint
ALTER TABLE "menu_section" DROP COLUMN "name";
--> statement-breakpoint
ALTER TABLE "menu_section" DROP COLUMN "description";
--> statement-breakpoint
ALTER TABLE "menu_section" DROP COLUMN "image";
--> statement-breakpoint
ALTER TABLE "menu_section" DROP COLUMN "sort_order";
--> statement-breakpoint
ALTER TABLE "modifier" DROP COLUMN "modifier_group_id";
--> statement-breakpoint
ALTER TABLE "modifier" DROP COLUMN "display_name";
--> statement-breakpoint
ALTER TABLE "modifier" DROP COLUMN "image";
--> statement-breakpoint
ALTER TABLE "modifier" DROP COLUMN "sort_order";
--> statement-breakpoint
ALTER TABLE "offer" DROP COLUMN "menu_section_id";
