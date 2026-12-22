CREATE TABLE "order_detail_print_job" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"status" "print_job_status" DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"sent_at" timestamp,
	"finished_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order_detail_print_job" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_detail_print_job" ADD CONSTRAINT "order_detail_print_job_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_detail_print_job" ADD CONSTRAINT "order_detail_print_job_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orderDetailPrintJob_organizationId_status_idx" ON "order_detail_print_job" USING btree ("organization_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "orderDetailPrintJob_inFlight_idx" ON "order_detail_print_job" USING btree ("order_id") WHERE "order_detail_print_job"."status" in ('queued', 'sent');