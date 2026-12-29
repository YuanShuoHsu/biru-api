ALTER TYPE "public"."printer_purpose" ADD VALUE 'label';--> statement-breakpoint
CREATE TABLE "order_label_job" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"order_id" text NOT NULL,
	"order_item_id" text NOT NULL,
	"part" integer NOT NULL,
	"unit" integer NOT NULL,
	"copy" "print_copy" NOT NULL,
	"status" "print_job_status" DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"sent_at" timestamp,
	"finished_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order_label_job" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_label_setting" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"auto_print" boolean NOT NULL,
	"width_mm" integer NOT NULL,
	"height_mm" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order_label_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_label_job" ADD CONSTRAINT "order_label_job_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_label_job" ADD CONSTRAINT "order_label_job_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_label_job" ADD CONSTRAINT "order_label_job_order_item_id_order_item_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_label_setting" ADD CONSTRAINT "order_label_setting_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orderLabelJob_organizationId_status_idx" ON "order_label_job" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "orderLabelJob_orderId_idx" ON "order_label_job" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orderLabelJob_original_idx" ON "order_label_job" USING btree ("order_item_id","part","unit") WHERE "order_label_job"."copy" = 'original';--> statement-breakpoint
CREATE UNIQUE INDEX "orderLabelJob_reprint_inFlight_idx" ON "order_label_job" USING btree ("order_item_id","part","unit") WHERE "order_label_job"."copy" = 'reprint' and "order_label_job"."status" in ('queued', 'sent');--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."order_label_setting" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
