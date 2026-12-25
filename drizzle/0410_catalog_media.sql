CREATE TYPE "public"."catalog_media_type" AS ENUM('image', 'video', 'model');--> statement-breakpoint
CREATE TABLE "catalog_media" (
	"id" text PRIMARY KEY NOT NULL,
	"catalog_item_id" text,
	"catalog_modifier_id" text,
	"type" "catalog_media_type" DEFAULT 'image' NOT NULL,
	"image" text NOT NULL,
	"url" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "catalogMedia_one_owner" CHECK (num_nonnulls("catalog_media"."catalog_item_id", "catalog_media"."catalog_modifier_id") = 1),
	CONSTRAINT "catalogMedia_url" CHECK (("catalog_media"."type" = 'image') = ("catalog_media"."url" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "catalog_media" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "catalog_media" ADD CONSTRAINT "catalog_media_catalog_item_id_catalog_item_id_fk" FOREIGN KEY ("catalog_item_id") REFERENCES "public"."catalog_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_media" ADD CONSTRAINT "catalog_media_catalog_modifier_id_catalog_modifier_id_fk" FOREIGN KEY ("catalog_modifier_id") REFERENCES "public"."catalog_modifier"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalogMedia_catalogItemId_idx" ON "catalog_media" USING btree ("catalog_item_id");--> statement-breakpoint
CREATE INDEX "catalogMedia_catalogModifierId_idx" ON "catalog_media" USING btree ("catalog_modifier_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."catalog_media" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
