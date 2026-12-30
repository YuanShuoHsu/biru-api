ALTER TABLE "delivery_platform_store" ADD COLUMN "menu_hash" text;--> statement-breakpoint
ALTER TABLE "delivery_platform_store" ADD COLUMN "menu_synced_at" timestamp;--> statement-breakpoint
ALTER TABLE "delivery_platform_store" ADD COLUMN "menu_sync_error" text;--> statement-breakpoint
ALTER TABLE "delivery_platform_store" ADD COLUMN "sold_out_codes" text[] DEFAULT '{}'::text[] NOT NULL;