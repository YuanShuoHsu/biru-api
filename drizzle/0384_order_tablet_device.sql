ALTER TABLE "order" ADD COLUMN "tablet_device_id" text;--> statement-breakpoint
ALTER TABLE "order" ADD CONSTRAINT "order_tablet_device_id_tablet_device_id_fk" FOREIGN KEY ("tablet_device_id") REFERENCES "public"."tablet_device"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_tabletDeviceId_idx" ON "order" USING btree ("tablet_device_id");