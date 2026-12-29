ALTER TYPE "public"."audit_resource" ADD VALUE 'ingredientIncident';--> statement-breakpoint
CREATE TABLE "ingredient_incident" (
	"id" text PRIMARY KEY NOT NULL,
	"action" text,
	"created_by" text,
	"discovered_at" timestamp NOT NULL,
	"ingredient_name" jsonb,
	"lot_id" text,
	"order_id" text,
	"organization_id" text NOT NULL,
	"reason" text NOT NULL,
	"resolved_at" timestamp,
	"resolved_by" text,
	"supplier_lot_number" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ingredientIncident_resolved_check" CHECK ("ingredient_incident"."resolved_at" is null or "ingredient_incident"."action" is not null)
);
--> statement-breakpoint
ALTER TABLE "ingredient_incident" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ingredient_incident" ADD CONSTRAINT "ingredient_incident_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredient_incident" ADD CONSTRAINT "ingredient_incident_lot_id_inventory_lot_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."inventory_lot"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredient_incident" ADD CONSTRAINT "ingredient_incident_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredient_incident" ADD CONSTRAINT "ingredient_incident_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredient_incident" ADD CONSTRAINT "ingredient_incident_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingredientIncident_createdBy_idx" ON "ingredient_incident" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "ingredientIncident_lotId_idx" ON "ingredient_incident" USING btree ("lot_id");--> statement-breakpoint
CREATE INDEX "ingredientIncident_orderId_idx" ON "ingredient_incident" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "ingredientIncident_organizationId_discoveredAt_idx" ON "ingredient_incident" USING btree ("organization_id","discovered_at");--> statement-breakpoint
CREATE INDEX "ingredientIncident_resolvedBy_idx" ON "ingredient_incident" USING btree ("resolved_by");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."ingredient_incident" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
