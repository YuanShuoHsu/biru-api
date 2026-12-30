CREATE TYPE "public"."inventory_transfer_status" AS ENUM('inTransit', 'received', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."transfer_shortage_reason" AS ENUM('notSent', 'damaged');--> statement-breakpoint
CREATE TABLE "inventory_transfer" (
	"id" text PRIMARY KEY NOT NULL,
	"cancelled_at" timestamp,
	"cancelled_by" text,
	"from_organization_id" text NOT NULL,
	"idempotency_key" text,
	"idempotency_fingerprint" text,
	"note" text,
	"received_at" timestamp,
	"received_by" text,
	"received_note" text,
	"sent_at" timestamp NOT NULL,
	"sent_by" text,
	"status" "inventory_transfer_status" DEFAULT 'inTransit' NOT NULL,
	"to_organization_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "inventoryTransfer_organizations_check" CHECK ("inventory_transfer"."from_organization_id" <> "inventory_transfer"."to_organization_id"),
	CONSTRAINT "inventoryTransfer_status_check" CHECK (("inventory_transfer"."received_at" is not null) = ("inventory_transfer"."status" = 'received') and ("inventory_transfer"."cancelled_at" is not null) = ("inventory_transfer"."status" = 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "inventory_transfer" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inventory_transfer_item" (
	"id" text PRIMARY KEY NOT NULL,
	"cost" numeric(12, 2),
	"ingredient_id" text,
	"ingredient_name" jsonb NOT NULL,
	"quantity" numeric(12, 3) NOT NULL,
	"received_ingredient_id" text,
	"received_quantity" numeric(12, 3),
	"shortage_reason" "transfer_shortage_reason",
	"sort_order" integer DEFAULT 0 NOT NULL,
	"transfer_id" text NOT NULL,
	"unit_code" "unit_code" NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "inventoryTransferItem_quantity_check" CHECK ("inventory_transfer_item"."quantity" > 0 and "inventory_transfer_item"."received_quantity" between 0 and "inventory_transfer_item"."quantity"),
	CONSTRAINT "inventoryTransferItem_shortage_check" CHECK (("inventory_transfer_item"."shortage_reason" is not null) = coalesce("inventory_transfer_item"."received_quantity" < "inventory_transfer_item"."quantity", false))
);
--> statement-breakpoint
ALTER TABLE "inventory_transfer_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "inventory_transaction" ADD COLUMN "transfer_item_id" text;--> statement-breakpoint
ALTER TABLE "inventory_transfer" ADD CONSTRAINT "inventory_transfer_cancelled_by_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfer" ADD CONSTRAINT "inventory_transfer_from_organization_id_organization_id_fk" FOREIGN KEY ("from_organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfer" ADD CONSTRAINT "inventory_transfer_received_by_user_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfer" ADD CONSTRAINT "inventory_transfer_sent_by_user_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfer" ADD CONSTRAINT "inventory_transfer_to_organization_id_organization_id_fk" FOREIGN KEY ("to_organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfer_item" ADD CONSTRAINT "inventory_transfer_item_ingredient_id_ingredient_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredient"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfer_item" ADD CONSTRAINT "inventory_transfer_item_received_ingredient_id_ingredient_id_fk" FOREIGN KEY ("received_ingredient_id") REFERENCES "public"."ingredient"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transfer_item" ADD CONSTRAINT "inventory_transfer_item_transfer_id_inventory_transfer_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."inventory_transfer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inventoryTransfer_cancelledBy_idx" ON "inventory_transfer" USING btree ("cancelled_by");--> statement-breakpoint
CREATE UNIQUE INDEX "inventoryTransfer_fromOrganizationId_idempotencyKey_uidx" ON "inventory_transfer" USING btree ("from_organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "inventoryTransfer_receivedBy_idx" ON "inventory_transfer" USING btree ("received_by");--> statement-breakpoint
CREATE INDEX "inventoryTransfer_sentBy_idx" ON "inventory_transfer" USING btree ("sent_by");--> statement-breakpoint
CREATE INDEX "inventoryTransfer_toOrganizationId_idx" ON "inventory_transfer" USING btree ("to_organization_id");--> statement-breakpoint
CREATE INDEX "inventoryTransferItem_ingredientId_idx" ON "inventory_transfer_item" USING btree ("ingredient_id");--> statement-breakpoint
CREATE INDEX "inventoryTransferItem_receivedIngredientId_idx" ON "inventory_transfer_item" USING btree ("received_ingredient_id");--> statement-breakpoint
CREATE INDEX "inventoryTransferItem_transferId_idx" ON "inventory_transfer_item" USING btree ("transfer_id");--> statement-breakpoint
ALTER TABLE "inventory_transaction" ADD CONSTRAINT "inventory_transaction_transfer_item_id_inventory_transfer_item_id_fk" FOREIGN KEY ("transfer_item_id") REFERENCES "public"."inventory_transfer_item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inventoryTransaction_transferItemId_idx" ON "inventory_transaction" USING btree ("transfer_item_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."inventory_transfer" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."inventory_transfer_item" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
