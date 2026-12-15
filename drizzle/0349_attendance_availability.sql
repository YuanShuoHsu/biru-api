CREATE TABLE "attendance_availability" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" text NOT NULL,
	"weekday" integer NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_availability_slot" CHECK ("attendance_availability"."weekday" BETWEEN 0 AND 6 AND "attendance_availability"."start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "attendance_availability"."end_time" ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' AND "attendance_availability"."end_time" > "attendance_availability"."start_time")
);
--> statement-breakpoint
CREATE TABLE "attendance_availability_exception" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" text NOT NULL,
	"date" text NOT NULL,
	"start_time" text,
	"end_time" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_availability_exception_slot" CHECK ("attendance_availability_exception"."date" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND ("attendance_availability_exception"."start_time" IS NULL AND "attendance_availability_exception"."end_time" IS NULL OR "attendance_availability_exception"."start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "attendance_availability_exception"."end_time" ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' AND "attendance_availability_exception"."end_time" > "attendance_availability_exception"."start_time"))
);
--> statement-breakpoint
ALTER TABLE "attendance_availability" ADD CONSTRAINT "attendance_availability_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_availability" ADD CONSTRAINT "attendance_availability_employee_id_attendance_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."attendance_employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_availability_exception" ADD CONSTRAINT "attendance_availability_exception_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_availability_exception" ADD CONSTRAINT "attendance_availability_exception_employee_id_attendance_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."attendance_employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_availability_employee_idx" ON "attendance_availability" USING btree ("employee_id","weekday");--> statement-breakpoint
CREATE INDEX "attendance_availability_org_idx" ON "attendance_availability" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "attendance_availability_exception_employee_idx" ON "attendance_availability_exception" USING btree ("employee_id","date");--> statement-breakpoint
CREATE INDEX "attendance_availability_exception_org_idx" ON "attendance_availability_exception" USING btree ("organization_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."attendance_availability" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."attendance_availability_exception" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();