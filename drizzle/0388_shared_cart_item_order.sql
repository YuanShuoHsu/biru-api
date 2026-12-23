ALTER TABLE "shared_cart_item" ADD COLUMN "order_id" text;--> statement-breakpoint
ALTER TABLE "shared_cart_item" ADD CONSTRAINT "shared_cart_item_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shared_cart_item_orderId_idx" ON "shared_cart_item" USING btree ("order_id");