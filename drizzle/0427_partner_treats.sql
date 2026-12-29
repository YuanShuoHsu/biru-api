ALTER TABLE "order_item" ADD COLUMN "treat_discount" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "partner_code" ADD COLUMN "is_treat" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "partner_code" ADD COLUMN "usage_alerted_at" timestamp;