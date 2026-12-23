ALTER TABLE "prepaid_purchase" ADD COLUMN "refund_id" text;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD COLUMN "refund_id" text;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD COLUMN "refund_requested_at" timestamp;--> statement-breakpoint
ALTER TABLE "prepaid_purchase" ADD CONSTRAINT "prepaid_purchase_refund_id_refund_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refund"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD CONSTRAINT "prepaid_ticket_refund_id_refund_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refund"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prepaidTicket_refundId_idx" ON "prepaid_ticket" USING btree ("refund_id") WHERE "prepaid_ticket"."refund_id" is not null;