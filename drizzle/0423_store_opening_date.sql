ALTER TABLE "organization" ADD COLUMN "coming_soon" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "opening_date" date;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_opening_date_coming_soon" CHECK ("organization"."opening_date" is null or "organization"."coming_soon");