CREATE TYPE "public"."spice_level" AS ENUM('NotSpicy', 'MildSpicy', 'LittleSpicy', 'MediumSpicy', 'ExtraSpicy');--> statement-breakpoint
ALTER TABLE "catalog_item" ADD COLUMN "recommended_spice_level" "spice_level";--> statement-breakpoint
ALTER TABLE "catalog_item" ADD COLUMN "fixed_spice_level" "spice_level";--> statement-breakpoint
ALTER TABLE "catalog_modifier" ADD COLUMN "spice_level" "spice_level";--> statement-breakpoint
CREATE UNIQUE INDEX "catalogModifier_catalogModifierGroupId_spiceLevel_uidx" ON "catalog_modifier" USING btree ("catalog_modifier_group_id","spice_level");--> statement-breakpoint
ALTER TABLE "catalog_item" ADD CONSTRAINT "catalogItem_spice_level" CHECK ("catalog_item"."recommended_spice_level" IS NULL OR "catalog_item"."fixed_spice_level" IS NULL);