ALTER TABLE "order" ADD COLUMN "unattended_notified_at" timestamp;--> statement-breakpoint
ALTER TABLE "printer" ADD COLUMN "offline_notified_at" timestamp;