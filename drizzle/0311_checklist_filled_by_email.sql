ALTER TABLE "checklist_run_item" ADD COLUMN "filled_by_email" text;--> statement-breakpoint
UPDATE "checklist_run_item" ri SET filled_by_email = u.email FROM "user" u WHERE u.id = ri.filled_by;