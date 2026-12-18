CREATE TYPE "public"."catalog_modifier_rule_kind" AS ENUM('requires', 'excludes');--> statement-breakpoint
CREATE TABLE "catalog_modifier_rule" (
	"id" text PRIMARY KEY NOT NULL,
	"catalog_modifier_id" text NOT NULL,
	"other_catalog_modifier_id" text NOT NULL,
	"kind" "catalog_modifier_rule_kind" NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "catalogModifierRule_not_self" CHECK ("catalog_modifier_rule"."catalog_modifier_id" <> "catalog_modifier_rule"."other_catalog_modifier_id")
);
--> statement-breakpoint
ALTER TABLE "catalog_modifier_rule" ADD CONSTRAINT "catalog_modifier_rule_catalog_modifier_id_catalog_modifier_id_fk" FOREIGN KEY ("catalog_modifier_id") REFERENCES "public"."catalog_modifier"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_modifier_rule" ADD CONSTRAINT "catalog_modifier_rule_other_catalog_modifier_id_catalog_modifier_id_fk" FOREIGN KEY ("other_catalog_modifier_id") REFERENCES "public"."catalog_modifier"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalogModifierRule_catalogModifierId_idx" ON "catalog_modifier_rule" USING btree ("catalog_modifier_id");--> statement-breakpoint
CREATE INDEX "catalogModifierRule_otherCatalogModifierId_idx" ON "catalog_modifier_rule" USING btree ("other_catalog_modifier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "catalogModifierRule_catalogModifierId_otherId_uidx" ON "catalog_modifier_rule" USING btree ("catalog_modifier_id","other_catalog_modifier_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."catalog_modifier_rule" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();