CREATE TABLE "ingredient_price_history" (
	"id" text PRIMARY KEY NOT NULL,
	"ingredient_id" text NOT NULL,
	"price" numeric(10, 2) NOT NULL,
	"eligible_quantity" numeric(12, 3) NOT NULL,
	"eligible_quantity_unit_code" "unit_code" NOT NULL,
	"supplier_id" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ingredient_price_history" ADD CONSTRAINT "ingredient_price_history_ingredient_id_ingredient_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredient"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredient_price_history" ADD CONSTRAINT "ingredient_price_history_supplier_id_supplier_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."supplier"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredient_price_history" ADD CONSTRAINT "ingredient_price_history_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingredientPriceHistory_ingredientId_createdAt_idx" ON "ingredient_price_history" USING btree ("ingredient_id","created_at");--> statement-breakpoint
CREATE INDEX "ingredientPriceHistory_createdBy_idx" ON "ingredient_price_history" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "ingredientPriceHistory_supplierId_idx" ON "ingredient_price_history" USING btree ("supplier_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."ingredient_price_history" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "ingredient_price_history" ("id", "ingredient_id", "price", "eligible_quantity", "eligible_quantity_unit_code", "supplier_id", "created_by", "created_at")
SELECT gen_random_uuid()::text, "ingredient"."id", "ingredient"."price", "ingredient"."eligible_quantity", "ingredient"."eligible_quantity_unit_code", "ingredient"."supplier_id", "actor"."id", coalesce("quoted"."created_at", "ingredient"."created_at")
FROM "ingredient"
LEFT JOIN LATERAL (
	SELECT "audit_log"."created_at", "audit_log"."actor_id"
	FROM "audit_log"
	WHERE "audit_log"."resource" = 'ingredient'
		AND "audit_log"."resource_id" = "ingredient"."id"
		AND "audit_log"."action" IN ('create', 'update')
		AND "audit_log"."changes" ?| array['price', 'eligibleQuantity', 'eligibleQuantityUnitCode', 'supplierId']
	ORDER BY "audit_log"."created_at" DESC
	LIMIT 1
) "quoted" ON true
LEFT JOIN "user" "actor" ON "actor"."id" = "quoted"."actor_id"
WHERE "ingredient"."recipe_id" IS NULL
	AND "ingredient"."price" IS NOT NULL
	AND "ingredient"."eligible_quantity" IS NOT NULL
	AND "ingredient"."eligible_quantity_unit_code" IS NOT NULL;
