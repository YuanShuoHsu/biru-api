ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "refund_operator_id" text;--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "refund_alerted_at" timestamp;