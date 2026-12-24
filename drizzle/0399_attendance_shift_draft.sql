CREATE TABLE "attendance_shift_draft" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" text,
	"team_id" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"day_kind" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_shift_draft_interval" CHECK ("attendance_shift_draft"."ends_at" > "attendance_shift_draft"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "attendance_shift_draft" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_shift_draft" ADD CONSTRAINT "attendance_shift_draft_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_shift_draft" ADD CONSTRAINT "attendance_shift_draft_employee_id_attendance_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."attendance_employee"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_shift_draft" ADD CONSTRAINT "attendance_shift_draft_team_id_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."team"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_shift_draft_org_start_idx" ON "attendance_shift_draft" USING btree ("organization_id","starts_at");--> statement-breakpoint
CREATE INDEX "attendance_shift_draft_employee_idx" ON "attendance_shift_draft" USING btree ("employee_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."attendance_shift_draft" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
