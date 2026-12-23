ALTER TABLE "checklist_run" ALTER COLUMN "started_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "checklist_run" ADD COLUMN "reminded_at" timestamp with time zone;