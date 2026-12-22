ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "refund_notified_at" timestamp;--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "refund_completed_notified_at" timestamp;