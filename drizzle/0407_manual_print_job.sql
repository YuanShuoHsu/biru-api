CREATE TABLE "manual_print_job" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"text" text NOT NULL,
	"copies" integer NOT NULL,
	"created_by" text,
	"status" "print_job_status" DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"sent_at" timestamp,
	"finished_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "manual_print_job" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "manual_print_job" ADD CONSTRAINT "manual_print_job_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_print_job" ADD CONSTRAINT "manual_print_job_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "manualPrintJob_organizationId_status_idx" ON "manual_print_job" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "manualPrintJob_createdBy_idx" ON "manual_print_job" USING btree ("created_by");