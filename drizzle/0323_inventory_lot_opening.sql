ALTER TABLE "ingredient" ADD COLUMN "opened_shelf_life_days" integer;--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD COLUMN "opened_at" timestamp;--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD COLUMN "opened_by" text;--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD CONSTRAINT "inventory_lot_opened_by_user_id_fk" FOREIGN KEY ("opened_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inventoryLot_openedBy_idx" ON "inventory_lot" USING btree ("opened_by");--> statement-breakpoint
ALTER TABLE "ingredient" ADD CONSTRAINT "ingredient_openedShelfLifeDays_check" CHECK ("ingredient"."opened_shelf_life_days" > 0);