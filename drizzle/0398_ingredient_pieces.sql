ALTER TABLE "ingredient" ADD COLUMN "piece_unit_text" jsonb;--> statement-breakpoint
ALTER TABLE "ingredient" ADD COLUMN "piece_weight" numeric(12, 3);--> statement-breakpoint
ALTER TABLE "ingredient" ADD CONSTRAINT "ingredient_piece_check" CHECK (("ingredient"."piece_weight" is null) = ("ingredient"."piece_unit_text" is null));--> statement-breakpoint
ALTER TABLE "ingredient" ADD CONSTRAINT "ingredient_pieceWeight_check" CHECK ("ingredient"."piece_weight" > 0);