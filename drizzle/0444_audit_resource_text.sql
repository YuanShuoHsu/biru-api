ALTER TABLE "audit_log" ALTER COLUMN "resource" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."audit_resource";