ALTER TABLE "catalog_item" ADD COLUMN "drink_facts" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_item" ADD COLUMN "ingredient_origins" jsonb;