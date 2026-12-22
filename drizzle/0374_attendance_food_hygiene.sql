CREATE TABLE "attendance_health_check" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" text NOT NULL,
	"checked_on" text NOT NULL,
	"voided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_health_check_date" CHECK ("attendance_health_check"."checked_on" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
);
--> statement-breakpoint
ALTER TABLE "attendance_health_check" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_hygiene_training" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" text NOT NULL,
	"trained_on" text NOT NULL,
	"minutes" integer NOT NULL,
	"category" text NOT NULL,
	"course" text NOT NULL,
	"provider" text NOT NULL,
	"voided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_hygiene_training_date" CHECK ("attendance_hygiene_training"."trained_on" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "attendance_hygiene_training_minutes" CHECK ("attendance_hygiene_training"."minutes" > 0 AND "attendance_hygiene_training"."minutes" % 30 = 0),
	CONSTRAINT "attendance_hygiene_training_category" CHECK ("attendance_hygiene_training"."category" IN ('newHire', 'annual'))
);
--> statement-breakpoint
ALTER TABLE "attendance_hygiene_training" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_health_check" ADD CONSTRAINT "attendance_health_check_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_health_check" ADD CONSTRAINT "attendance_health_check_employee_id_attendance_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."attendance_employee"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_hygiene_training" ADD CONSTRAINT "attendance_hygiene_training_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_hygiene_training" ADD CONSTRAINT "attendance_hygiene_training_employee_id_attendance_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."attendance_employee"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_health_check_employee_uidx" ON "attendance_health_check" USING btree ("employee_id","checked_on") WHERE "attendance_health_check"."voided_at" IS NULL;--> statement-breakpoint
CREATE INDEX "attendance_health_check_org_idx" ON "attendance_health_check" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "attendance_hygiene_training_employee_idx" ON "attendance_hygiene_training" USING btree ("employee_id","trained_on");--> statement-breakpoint
CREATE INDEX "attendance_hygiene_training_org_idx" ON "attendance_hygiene_training" USING btree ("organization_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."attendance_health_check" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."attendance_hygiene_training" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
