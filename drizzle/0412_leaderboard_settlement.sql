CREATE TYPE "public"."leaderboard_board" AS ENUM('spending', 'visits');--> statement-breakpoint
CREATE TABLE "leaderboard_settlement" (
	"id" text PRIMARY KEY NOT NULL,
	"board" "leaderboard_board" NOT NULL,
	"organization_id" text,
	"period" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "leaderboard_settlement_period_month" CHECK ("leaderboard_settlement"."period" ~ '^\d{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
ALTER TABLE "leaderboard_settlement" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leaderboard_snapshot" (
	"id" text PRIMARY KEY NOT NULL,
	"rank" integer NOT NULL,
	"settlement_id" text NOT NULL,
	"user_id" text,
	"value" numeric(12, 2) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "leaderboard_snapshot" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "leaderboard_settlement" ADD CONSTRAINT "leaderboard_settlement_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaderboard_snapshot" ADD CONSTRAINT "leaderboard_snapshot_settlement_id_leaderboard_settlement_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."leaderboard_settlement"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaderboard_snapshot" ADD CONSTRAINT "leaderboard_snapshot_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "leaderboardSettlement_period_board_organizationId_idx" ON "leaderboard_settlement" USING btree ("period","board",COALESCE("organization_id", ''));--> statement-breakpoint
CREATE UNIQUE INDEX "leaderboardSnapshot_settlementId_userId_idx" ON "leaderboard_snapshot" USING btree ("settlement_id","user_id");--> statement-breakpoint
CREATE INDEX "leaderboardSnapshot_userId_idx" ON "leaderboard_snapshot" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."leaderboard_settlement" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."leaderboard_snapshot" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
