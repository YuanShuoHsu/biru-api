ALTER TYPE "public"."waste_reason" ADD VALUE 'unsafe' BEFORE 'other';--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD COLUMN "held_at" timestamp;--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD COLUMN "held_by" text;--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD COLUMN "held_quantity" numeric(12, 3);--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD COLUMN "hold_reason" text;--> statement-breakpoint
ALTER TABLE "inventory_transaction" ADD COLUMN "lot_hold" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory_transaction" ADD COLUMN "supplier_lot_number" text;--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD CONSTRAINT "inventory_lot_held_by_user_id_fk" FOREIGN KEY ("held_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inventoryLot_heldBy_idx" ON "inventory_lot" USING btree ("held_by");--> statement-breakpoint
ALTER TABLE "inventory_lot" ADD CONSTRAINT "inventoryLot_held_check" CHECK (("inventory_lot"."held_at" is null) = ("inventory_lot"."held_quantity" is null));