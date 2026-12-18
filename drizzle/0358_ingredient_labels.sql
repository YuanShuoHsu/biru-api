CREATE TYPE "public"."allergen" AS ENUM('Crustacean', 'Mango', 'Peanut', 'Milk', 'Egg', 'TreeNut', 'Sesame', 'Gluten', 'Soybean', 'Fish', 'Sulfite');--> statement-breakpoint
ALTER TABLE "ingredient" ADD COLUMN "allergens" "allergen"[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "ingredient" ADD COLUMN "animal_origins" jsonb;--> statement-breakpoint
ALTER TABLE "ingredient" ADD COLUMN "contains_egg" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ingredient" ADD COLUMN "contains_five_pungent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ingredient" ADD COLUMN "contains_meat" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ingredient" ADD COLUMN "contains_milk" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ingredient" ADD COLUMN "genetically_modified" boolean DEFAULT false NOT NULL;