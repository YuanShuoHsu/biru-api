ALTER TYPE "public"."audit_resource" ADD VALUE 'catalogItemComboGroup';--> statement-breakpoint
CREATE TABLE "catalog_item_combo_choice" (
	"id" text PRIMARY KEY NOT NULL,
	"catalog_item_combo_group_id" text NOT NULL,
	"choice_catalog_item_id" text,
	"choice_catalog_section_id" text,
	"price_adjustment" numeric(10, 2),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "catalogItemComboChoice_one_target" CHECK (num_nonnulls("catalog_item_combo_choice"."choice_catalog_item_id", "catalog_item_combo_choice"."choice_catalog_section_id") = 1),
	CONSTRAINT "catalogItemComboChoice_price_adjustment" CHECK ("catalog_item_combo_choice"."price_adjustment" >= 0)
);
--> statement-breakpoint
ALTER TABLE "catalog_item_combo_choice" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_item_combo_group" (
	"id" text PRIMARY KEY NOT NULL,
	"catalog_item_id" text NOT NULL,
	"display_name" jsonb NOT NULL,
	"min_selection_count" integer DEFAULT 1 NOT NULL,
	"max_selection_count" integer DEFAULT 1 NOT NULL,
	"included_price" numeric(10, 2),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "catalogItemComboGroup_selection_count" CHECK ("catalog_item_combo_group"."min_selection_count" >= 0 AND "catalog_item_combo_group"."max_selection_count" >= 1 AND "catalog_item_combo_group"."min_selection_count" <= "catalog_item_combo_group"."max_selection_count"),
	CONSTRAINT "catalogItemComboGroup_included_price" CHECK ("catalog_item_combo_group"."included_price" >= 0)
);
--> statement-breakpoint
ALTER TABLE "catalog_item_combo_group" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "catalog_item_add_on" ADD COLUMN "price" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "catalog_item_combo_choice" ADD CONSTRAINT "catalog_item_combo_choice_catalog_item_combo_group_id_catalog_item_combo_group_id_fk" FOREIGN KEY ("catalog_item_combo_group_id") REFERENCES "public"."catalog_item_combo_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_item_combo_choice" ADD CONSTRAINT "catalog_item_combo_choice_choice_catalog_item_id_catalog_item_id_fk" FOREIGN KEY ("choice_catalog_item_id") REFERENCES "public"."catalog_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_item_combo_choice" ADD CONSTRAINT "catalog_item_combo_choice_choice_catalog_section_id_catalog_section_id_fk" FOREIGN KEY ("choice_catalog_section_id") REFERENCES "public"."catalog_section"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_item_combo_group" ADD CONSTRAINT "catalog_item_combo_group_catalog_item_id_catalog_item_id_fk" FOREIGN KEY ("catalog_item_id") REFERENCES "public"."catalog_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalogItemComboChoice_choiceCatalogItemId_idx" ON "catalog_item_combo_choice" USING btree ("choice_catalog_item_id");--> statement-breakpoint
CREATE INDEX "catalogItemComboChoice_choiceCatalogSectionId_idx" ON "catalog_item_combo_choice" USING btree ("choice_catalog_section_id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalogItemComboChoice_groupId_choiceCatalogItemId_uidx" ON "catalog_item_combo_choice" USING btree ("catalog_item_combo_group_id","choice_catalog_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalogItemComboChoice_groupId_choiceCatalogSectionId_uidx" ON "catalog_item_combo_choice" USING btree ("catalog_item_combo_group_id","choice_catalog_section_id");--> statement-breakpoint
CREATE INDEX "catalogItemComboGroup_catalogItemId_idx" ON "catalog_item_combo_group" USING btree ("catalog_item_id");--> statement-breakpoint
ALTER TABLE "catalog_item_add_on" ADD CONSTRAINT "catalogItemAddOn_price" CHECK ("catalog_item_add_on"."price" >= 0);--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."catalog_item_combo_group" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."catalog_item_combo_choice" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();