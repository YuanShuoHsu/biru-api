ALTER TABLE "modifier" ADD COLUMN "inventory_level" jsonb;--> statement-breakpoint
ALTER TABLE "modifier" ADD COLUMN "daily_limit" integer;--> statement-breakpoint
ALTER TABLE "modifier" ADD COLUMN "daily_limit_reset_on" date;--> statement-breakpoint
ALTER TABLE "modifier" ADD COLUMN "eligible_quantity" jsonb;--> statement-breakpoint
ALTER TABLE "order" ADD COLUMN "held_modifier_stock" jsonb;