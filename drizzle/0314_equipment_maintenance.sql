ALTER TYPE "public"."audit_resource" ADD VALUE 'equipment';--> statement-breakpoint
ALTER TYPE "public"."audit_resource" ADD VALUE 'equipmentMaintenanceTask';--> statement-breakpoint
ALTER TYPE "public"."audit_resource" ADD VALUE 'equipmentMaintenanceLog';--> statement-breakpoint
CREATE TABLE "equipment" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"brand" text,
	"model" text,
	"purchased_on" date,
	"note" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "equipment_maintenance_log" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"performed_at" timestamp NOT NULL,
	"performed_by" text,
	"note" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "equipment_maintenance_task" (
	"id" text PRIMARY KEY NOT NULL,
	"equipment_id" text NOT NULL,
	"name" text NOT NULL,
	"interval_days" integer NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_maintenance_log" ADD CONSTRAINT "equipment_maintenance_log_task_id_equipment_maintenance_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."equipment_maintenance_task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_maintenance_log" ADD CONSTRAINT "equipment_maintenance_log_performed_by_user_id_fk" FOREIGN KEY ("performed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_maintenance_task" ADD CONSTRAINT "equipment_maintenance_task_equipment_id_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."equipment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "equipment_organizationId_idx" ON "equipment" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "equipmentMaintenanceLog_taskId_performedAt_idx" ON "equipment_maintenance_log" USING btree ("task_id","performed_at");--> statement-breakpoint
CREATE INDEX "equipmentMaintenanceLog_performedBy_idx" ON "equipment_maintenance_log" USING btree ("performed_by");--> statement-breakpoint
CREATE INDEX "equipmentMaintenanceTask_equipmentId_idx" ON "equipment_maintenance_task" USING btree ("equipment_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."equipment" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."equipment_maintenance_task" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."equipment_maintenance_log" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
