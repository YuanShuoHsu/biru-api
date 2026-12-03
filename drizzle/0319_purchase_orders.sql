CREATE TYPE "public"."purchase_order_status" AS ENUM('draft', 'submitted', 'partiallyReceived', 'received', 'cancelled');--> statement-breakpoint
ALTER TYPE "public"."audit_resource" ADD VALUE 'purchaseOrder';--> statement-breakpoint
CREATE TABLE "purchase_order" (
	"id" text PRIMARY KEY NOT NULL,
	"created_by" text,
	"note" text,
	"organization_id" text NOT NULL,
	"status" "purchase_order_status" DEFAULT 'draft' NOT NULL,
	"submitted_at" timestamp,
	"supplier_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchase_order_item" (
	"id" text PRIMARY KEY NOT NULL,
	"eligible_quantity" numeric(12, 3) NOT NULL,
	"eligible_quantity_unit_code" "unit_code" NOT NULL,
	"ingredient_id" text NOT NULL,
	"purchase_order_id" text NOT NULL,
	"quantity" numeric(12, 3) NOT NULL,
	"unit_price" numeric(10, 2),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "supplier" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "supplier" ADD COLUMN "lead_days" integer;--> statement-breakpoint
ALTER TABLE "purchase_order" ADD CONSTRAINT "purchase_order_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order" ADD CONSTRAINT "purchase_order_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order" ADD CONSTRAINT "purchase_order_supplier_id_supplier_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."supplier"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_item" ADD CONSTRAINT "purchase_order_item_ingredient_id_ingredient_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredient"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_item" ADD CONSTRAINT "purchase_order_item_purchase_order_id_purchase_order_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchaseOrder_organizationId_createdAt_idx" ON "purchase_order" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "purchaseOrder_createdBy_idx" ON "purchase_order" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "purchaseOrder_supplierId_idx" ON "purchase_order" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "purchaseOrderItem_ingredientId_idx" ON "purchase_order_item" USING btree ("ingredient_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchaseOrderItem_purchaseOrderId_ingredientId_uidx" ON "purchase_order_item" USING btree ("purchase_order_id","ingredient_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."purchase_order" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."purchase_order_item" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();