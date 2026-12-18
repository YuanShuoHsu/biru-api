ALTER TABLE "order" ADD COLUMN "unattended_notified_at" timestamp;--> statement-breakpoint
ALTER TABLE "printer" ADD COLUMN "offline_notified_at" timestamp;--> statement-breakpoint
CREATE INDEX "order_unattended_paymentDate_idx" ON "order" USING btree ("payment_date") WHERE "order"."order_status" = 'OrderProcessing' and "order"."unattended_notified_at" is null;