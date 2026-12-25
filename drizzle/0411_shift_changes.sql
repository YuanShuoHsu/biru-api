ALTER TYPE "public"."attendance_request_kind" ADD VALUE 'swap';--> statement-breakpoint
ALTER TYPE "public"."attendance_request_kind" ADD VALUE 'release';--> statement-breakpoint
ALTER TYPE "public"."attendance_request_kind" ADD VALUE 'claim';--> statement-breakpoint
ALTER TYPE "public"."attendance_request_status" ADD VALUE 'counterpartPending';--> statement-breakpoint
CREATE TABLE "attendance_open_shift" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"shift_id" text,
	"team_id" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"day_kind" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_open_shift_interval" CHECK ("attendance_open_shift"."ends_at" > "attendance_open_shift"."starts_at"),
	CONSTRAINT "attendance_open_shift_status" CHECK ("attendance_open_shift"."status" IN ('open', 'filled', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "attendance_open_shift" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_request" ADD COLUMN "counterpart_employee_id" text;--> statement-breakpoint
ALTER TABLE "attendance_request" ADD COLUMN "counterpart_shift_id" text;--> statement-breakpoint
ALTER TABLE "attendance_request" ADD COLUMN "counterpart_starts_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "attendance_request" ADD COLUMN "counterpart_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "attendance_request" ADD COLUMN "counterpart_agreed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "attendance_request" ADD COLUMN "open_shift_id" text;--> statement-breakpoint
ALTER TABLE "attendance_open_shift" ADD CONSTRAINT "attendance_open_shift_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_open_shift" ADD CONSTRAINT "attendance_open_shift_shift_id_attendance_shift_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."attendance_shift"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_open_shift" ADD CONSTRAINT "attendance_open_shift_team_id_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."team"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_open_shift_org_start_idx" ON "attendance_open_shift" USING btree ("organization_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_open_shift_shift_uidx" ON "attendance_open_shift" USING btree ("shift_id") WHERE "attendance_open_shift"."status" = 'open';--> statement-breakpoint
ALTER TABLE "attendance_request" ADD CONSTRAINT "attendance_request_counterpart_employee_id_attendance_employee_id_fk" FOREIGN KEY ("counterpart_employee_id") REFERENCES "public"."attendance_employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_request" ADD CONSTRAINT "attendance_request_counterpart_shift_id_attendance_shift_id_fk" FOREIGN KEY ("counterpart_shift_id") REFERENCES "public"."attendance_shift"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_request" ADD CONSTRAINT "attendance_request_open_shift_id_attendance_open_shift_id_fk" FOREIGN KEY ("open_shift_id") REFERENCES "public"."attendance_open_shift"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_request_counterpart_idx" ON "attendance_request" USING btree ("counterpart_employee_id");--> statement-breakpoint
CREATE INDEX "attendance_request_counterpart_shift_idx" ON "attendance_request" USING btree ("counterpart_shift_id");--> statement-breakpoint
CREATE INDEX "attendance_request_open_shift_idx" ON "attendance_request" USING btree ("open_shift_id");--> statement-breakpoint
ALTER TABLE "attendance_request" ADD CONSTRAINT "attendance_request_counterpart" CHECK (num_nonnulls("attendance_request"."counterpart_employee_id", "attendance_request"."counterpart_shift_id", "attendance_request"."counterpart_starts_at", "attendance_request"."counterpart_ends_at") IN (0, 4));--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."attendance_open_shift" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
