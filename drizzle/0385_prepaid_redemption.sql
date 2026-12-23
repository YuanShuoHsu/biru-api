ALTER TYPE "public"."coupon_issue_trigger" ADD VALUE 'ownCup';--> statement-breakpoint
ALTER TYPE "public"."user_coupon_source" ADD VALUE 'ownCup';--> statement-breakpoint
ALTER TYPE "public"."prepaid_ticket_type" ADD VALUE 'replacement';--> statement-breakpoint
ALTER TABLE "user_coupon" ADD COLUMN "source_prepaid_ticket_id" text;--> statement-breakpoint
ALTER TABLE "order" ADD COLUMN "own_cup_discount" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "order_item" ADD COLUMN "prepaid_unit_price" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD COLUMN "replaces_ticket_id" text;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD COLUMN "redemption_item_id" text;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD COLUMN "own_cup_coupon_quantity" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD COLUMN "redeem_requested_at" timestamp;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD COLUMN "redeemed_at" timestamp;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD COLUMN "reversal_requested_at" timestamp;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD COLUMN "settle_checked_at" timestamp;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD COLUMN "settle_error" text;--> statement-breakpoint
ALTER TABLE "user_coupon" ADD CONSTRAINT "user_coupon_source_prepaid_ticket_id_prepaid_ticket_id_fk" FOREIGN KEY ("source_prepaid_ticket_id") REFERENCES "public"."prepaid_ticket"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD CONSTRAINT "prepaid_ticket_replaces_ticket_id_prepaid_ticket_id_fk" FOREIGN KEY ("replaces_ticket_id") REFERENCES "public"."prepaid_ticket"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD CONSTRAINT "prepaid_ticket_redemption_item_id_order_item_id_fk" FOREIGN KEY ("redemption_item_id") REFERENCES "public"."order_item"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "userCoupon_sourcePrepaidTicketId_idx" ON "user_coupon" USING btree ("source_prepaid_ticket_id") WHERE "user_coupon"."source_prepaid_ticket_id" is not null;--> statement-breakpoint
CREATE INDEX "prepaidTicket_redemptionItemId_idx" ON "prepaid_ticket" USING btree ("redemption_item_id") WHERE "prepaid_ticket"."redemption_item_id" is not null;--> statement-breakpoint
CREATE INDEX "prepaidTicket_unsettled_idx" ON "prepaid_ticket" USING btree ("settle_checked_at") WHERE "prepaid_ticket"."redemption_item_id" is not null and ("prepaid_ticket"."redeemed_at" is null or "prepaid_ticket"."reversal_requested_at" is not null);--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD CONSTRAINT "prepaid_ticket_replaces_ticket_id_unique" UNIQUE("replaces_ticket_id");