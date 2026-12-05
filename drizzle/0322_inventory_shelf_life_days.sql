ALTER TABLE "ingredient" ADD COLUMN "shelf_life_days" integer;--> statement-breakpoint
ALTER TABLE "recipe" ADD COLUMN "shelf_life_days" integer;--> statement-breakpoint
ALTER TABLE "ingredient" ADD CONSTRAINT "ingredient_shelfLifeDays_check" CHECK ("ingredient"."shelf_life_days" > 0);--> statement-breakpoint
ALTER TABLE "recipe" ADD CONSTRAINT "recipe_shelfLifeDays_check" CHECK ("recipe"."shelf_life_days" > 0);