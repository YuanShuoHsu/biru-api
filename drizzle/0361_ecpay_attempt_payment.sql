CREATE TYPE "public"."ecpay_attempt_refund_reason" AS ENUM('duplicate', 'cancelled', 'amountMismatch');--> statement-breakpoint
CREATE TYPE "public"."ecpay_attempt_refund_status" AS ENUM('pending', 'refunded', 'failed', 'manual');--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "trade_no" text;--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "authorization_no" text;--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "paid_amount" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "paid_at" timestamp;--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "refund_status" "ecpay_attempt_refund_status";--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "refund_reason" "ecpay_attempt_refund_reason";--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "refund_error" text;--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "refunded_at" timestamp;