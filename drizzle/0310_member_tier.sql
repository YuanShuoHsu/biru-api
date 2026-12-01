ALTER TYPE "public"."audit_resource" ADD VALUE 'memberTier';--> statement-breakpoint
CREATE TABLE "member_tier" (
	"id" text PRIMARY KEY NOT NULL,
	"name" jsonb NOT NULL,
	"threshold" numeric(10, 2) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "member_tier_threshold_positive" CHECK ("member_tier"."threshold" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "memberTier_threshold_uidx" ON "member_tier" USING btree ("threshold");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."member_tier" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "member_tier" ("id", "name", "threshold") VALUES
	(gen_random_uuid()::text, '{"en":"Bronze","ja":"ブロンズ","ko":"브론즈","zh-CN":"铜级","zh-TW":"銅級"}'::jsonb, 1000),
	(gen_random_uuid()::text, '{"en":"Silver","ja":"シルバー","ko":"실버","zh-CN":"银级","zh-TW":"銀級"}'::jsonb, 3000),
	(gen_random_uuid()::text, '{"en":"Gold","ja":"ゴールド","ko":"골드","zh-CN":"金级","zh-TW":"金級"}'::jsonb, 10000);
