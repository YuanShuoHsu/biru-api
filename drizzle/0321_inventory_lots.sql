CREATE TABLE "inventory_lot" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_on" date,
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
CREATE INDEX "inventoryLot_ingredientId_expiresOn_createdAt_idx" ON "inventory_lot" USING btree ("ingredient_id","expires_on","created_at") WHERE "remaining" > 0;--> statement-breakpoint
CREATE INDEX "inventoryLot_organizationId_idx" ON "inventory_lot" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "inventoryLot_receiptId_idx" ON "inventory_lot" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX "inventoryLot_transactionId_idx" ON "inventory_lot" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "inventoryLotAllocation_lotId_idx" ON "inventory_lot_allocation" USING btree ("lot_id");--> statement-breakpoint
CREATE INDEX "inventoryLotAllocation_transactionId_idx" ON "inventory_lot_allocation" USING btree ("transaction_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."inventory_lot" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."inventory_lot_allocation" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "inventory_lot" ("id", "ingredient_id", "organization_id", "quantity", "remaining", "unit_cost")
WITH "unit_factor" ("code", "factor") AS (
	VALUES ('GRM'::"unit_code", 1::numeric), ('KGM', 1000), ('LTR', 1000), ('MLT', 1), ('H87', 1)
),
"package_unit_price" ("ingredient_id", "unit_price") AS (
	SELECT g."id", g."price" / nullif(g."eligible_quantity" * f."factor", 0)
	FROM "ingredient" g
	LEFT JOIN "unit_factor" f ON f."code" = g."eligible_quantity_unit_code"
)
SELECT
	gen_random_uuid()::text,
	i."id",
	i."organization_id",
	i."inventory_level",
	i."inventory_level",
	CASE WHEN i."recipe_id" IS NULL
		THEN p."unit_price"
		ELSE (
			SELECT CASE WHEN count(*) = count(mp."unit_price") THEN sum(ml."required_quantity" * mp."unit_price") END
			FROM "recipe_ingredient" ml
			INNER JOIN "package_unit_price" mp ON mp."ingredient_id" = ml."ingredient_id"
			WHERE ml."recipe_id" = i."recipe_id"
		) / nullif((
			SELECT r."recipe_yield_quantity" * f."factor"
			FROM "recipe" r
			LEFT JOIN "unit_factor" f ON f."code" = r."recipe_yield_unit_code"
			WHERE r."id" = i."recipe_id"
		), 0)
	END
FROM "ingredient" i
INNER JOIN "package_unit_price" p ON p."ingredient_id" = i."id"
WHERE i."inventory_level" > 0;
