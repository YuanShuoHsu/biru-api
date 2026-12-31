ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "failed_at" timestamp;--> statement-breakpoint
ALTER TABLE "order" ADD COLUMN "shared_cart_participant_id" text;