DROP TABLE "waitlist_setting" CASCADE;--> statement-breakpoint
ALTER TABLE "organization" DROP COLUMN "pickup_lead_minutes";--> statement-breakpoint
ALTER TABLE "organization" DROP COLUMN "pickup_max_advance_days";--> statement-breakpoint
ALTER TABLE "organization" DROP COLUMN "pickup_cutoff_minutes";--> statement-breakpoint
DELETE FROM "deleted_record" WHERE "table_name" = 'waitlist_setting';
