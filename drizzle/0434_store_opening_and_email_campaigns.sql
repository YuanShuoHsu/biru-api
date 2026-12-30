CREATE TYPE "public"."email_campaign_delivery_status" AS ENUM('pending', 'sending', 'sent', 'skipped', 'failed');--> statement-breakpoint
CREATE TYPE "public"."email_campaign_status" AS ENUM('draft', 'scheduled', 'sending', 'completed', 'cancelled');--> statement-breakpoint
ALTER TYPE "public"."audit_resource" ADD VALUE 'emailCampaign';--> statement-breakpoint
CREATE TABLE "email_campaign" (
	"id" text PRIMARY KEY NOT NULL,
	"subject" jsonb NOT NULL,
	"body" jsonb NOT NULL,
	"action_label" jsonb,
	"action_path" text,
	"status" "email_campaign_status" DEFAULT 'draft' NOT NULL,
	"scheduled_at" timestamp,
	"ended_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "email_campaign_action" CHECK (("email_campaign"."action_label" is null) = ("email_campaign"."action_path" is null)),
	CONSTRAINT "email_campaign_scheduled_at" CHECK (("email_campaign"."status" = 'draft') = ("email_campaign"."scheduled_at" is null))
);
--> statement-breakpoint
ALTER TABLE "email_campaign" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "email_campaign_delivery" (
	"id" text PRIMARY KEY NOT NULL,
	"email_campaign_id" text NOT NULL,
	"user_id" text,
	"status" "email_campaign_delivery_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claimed_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "email_campaign_delivery" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "coming_soon" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "opening_date" date;--> statement-breakpoint
ALTER TABLE "email_campaign" ADD CONSTRAINT "email_campaign_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_campaign_delivery" ADD CONSTRAINT "email_campaign_delivery_email_campaign_id_email_campaign_id_fk" FOREIGN KEY ("email_campaign_id") REFERENCES "public"."email_campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_campaign_delivery" ADD CONSTRAINT "email_campaign_delivery_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "emailCampaign_status_scheduledAt_idx" ON "email_campaign" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE UNIQUE INDEX "emailCampaignDelivery_emailCampaignId_userId_unique" ON "email_campaign_delivery" USING btree ("email_campaign_id","user_id");--> statement-breakpoint
CREATE INDEX "emailCampaignDelivery_userId_idx" ON "email_campaign_delivery" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "emailCampaignDelivery_claimedAt_idx" ON "email_campaign_delivery" USING btree ("claimed_at");--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_opening_date_coming_soon" CHECK ("organization"."opening_date" is null or "organization"."coming_soon");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."email_campaign" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."email_campaign_delivery" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
