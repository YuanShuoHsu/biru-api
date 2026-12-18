ALTER TABLE "coupon" ADD COLUMN "max_discounted_quantity" integer;--> statement-breakpoint
ALTER TABLE "coupon" ADD COLUMN "required_menu_section_ids" text[];--> statement-breakpoint
ALTER TABLE "user_coupon" ADD COLUMN "expires_at" timestamp;