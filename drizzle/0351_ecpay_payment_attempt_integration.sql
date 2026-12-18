CREATE TYPE "public"."ecpay_integration" AS ENUM('aio', 'embedded');--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "integration" "ecpay_integration" DEFAULT 'aio' NOT NULL;--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ALTER COLUMN "integration" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "payment_requested_at" timestamp;
