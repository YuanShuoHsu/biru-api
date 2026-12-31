ALTER TABLE "prepaid_purchase" ADD COLUMN "set_quantity" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "prepaid_ticket" ADD COLUMN "set_number" integer DEFAULT 1 NOT NULL;