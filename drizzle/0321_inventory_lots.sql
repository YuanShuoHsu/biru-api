CREATE TABLE "inventory_lot" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp,
	"ingredient_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"production_batch_id" text,
	"quantity" numeric(12, 3) NOT NULL,
	"receipt_id" text,
	"remaining" numeric(12, 3) NOT NULL,
	"transaction_id" text,
	"unit_cost" numeric(16, 6),
	"created_at" timestamp DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "inventoryLot_remaining_check" CHECK ("inventory_lot"."remaining" >= 0)
);
--> statement-breakpoint
CREATE TABLE "inventory_lot_allocation" (
	"id" text PRIMARY KEY NOT NULL,
	"lot_id" text NOT NULL,
	"quantity" numeric(12, 3) NOT NULL,
	"transaction_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "inventoryLotAllocation_quantity_check" CHECK ("inventory_lot_allocation"."quantity" <> 0)
);
--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD CONSTRAINT "inventory_lot_ingredient_id_ingredient_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredient"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD CONSTRAINT "inventory_lot_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD CONSTRAINT "inventory_lot_receipt_id_inventory_receipt_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."inventory_receipt"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD CONSTRAINT "inventory_lot_transaction_id_inventory_transaction_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."inventory_transaction"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_lot_allocation" ADD CONSTRAINT "inventory_lot_allocation_lot_id_inventory_lot_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."inventory_lot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_lot_allocation" ADD CONSTRAINT "inventory_lot_allocation_transaction_id_inventory_transaction_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."inventory_transaction"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inventoryLot_ingredientId_expiresAt_createdAt_idx" ON "inventory_lot" USING btree ("ingredient_id","expires_at","created_at") WHERE "remaining" > 0;--> statement-breakpoint
CREATE INDEX "inventoryLot_organizationId_idx" ON "inventory_lot" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "inventoryLot_receiptId_idx" ON "inventory_lot" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX "inventoryLot_transactionId_idx" ON "inventory_lot" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "inventoryLotAllocation_lotId_idx" ON "inventory_lot_allocation" USING btree ("lot_id");--> statement-breakpoint
CREATE INDEX "inventoryLotAllocation_transactionId_idx" ON "inventory_lot_allocation" USING btree ("transaction_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."inventory_lot" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."inventory_lot_allocation" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "inventory_lot" ("id", "ingredient_id", "organization_id", "quantity", "remaining", "unit_cost")
SELECT
	gen_random_uuid()::text,
	"id",
	"organization_id",
	"inventory_level",
	"inventory_level",
	CASE WHEN "recipe_id" IS NULL THEN "price" / nullif("eligible_quantity" * CASE WHEN "eligible_quantity_unit_code" IN ('KGM', 'LTR') THEN 1000 ELSE 1 END, 0) END
FROM "ingredient"
WHERE "inventory_level" > 0;
