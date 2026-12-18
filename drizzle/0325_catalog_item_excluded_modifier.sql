CREATE TABLE "catalog_item_excluded_modifier" (
	"id" text PRIMARY KEY NOT NULL,
	"catalog_item_id" text NOT NULL,
	"catalog_modifier_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "catalog_item_excluded_modifier" ADD CONSTRAINT "catalog_item_excluded_modifier_catalog_item_id_catalog_item_id_fk" FOREIGN KEY ("catalog_item_id") REFERENCES "public"."catalog_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_item_excluded_modifier" ADD CONSTRAINT "catalog_item_excluded_modifier_catalog_modifier_id_catalog_modifier_id_fk" FOREIGN KEY ("catalog_modifier_id") REFERENCES "public"."catalog_modifier"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalogItemExcludedModifier_catalogItemId_idx" ON "catalog_item_excluded_modifier" USING btree ("catalog_item_id");--> statement-breakpoint
CREATE INDEX "catalogItemExcludedModifier_catalogModifierId_idx" ON "catalog_item_excluded_modifier" USING btree ("catalog_modifier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalogItemExcludedModifier_catalogItemId_catalogModifierId_uidx" ON "catalog_item_excluded_modifier" USING btree ("catalog_item_id","catalog_modifier_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."catalog_item_excluded_modifier" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();