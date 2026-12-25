ALTER TYPE "public"."leaderboard_board" ADD VALUE 'game';--> statement-breakpoint
CREATE TABLE "game_run" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"started_at" timestamp NOT NULL,
	"submitted_at" timestamp,
	"score" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "game_run_score_submitted" CHECK (("game_run"."score" IS NULL) = ("game_run"."submitted_at" IS NULL)),
	CONSTRAINT "game_run_score_positive" CHECK ("game_run"."score" > 0)
);
--> statement-breakpoint
ALTER TABLE "game_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "game_run" ADD CONSTRAINT "game_run_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gameRun_submittedAt_idx" ON "game_run" USING btree ("submitted_at");--> statement-breakpoint
CREATE INDEX "gameRun_userId_idx" ON "game_run" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."game_run" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
UPDATE "user" SET "leaderboard_display" = 'anonymous' WHERE "leaderboard_display" <> 'anonymous';
