CREATE TABLE "equipment_maintenance_task_menu_item" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"menu_item_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "equipment_maintenance_task" ALTER COLUMN "interval_days" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "equipment_maintenance_task" ADD COLUMN "interval_servings" integer;--> statement-breakpoint
ALTER TABLE "equipment_maintenance_task_menu_item" ADD CONSTRAINT "equipment_maintenance_task_menu_item_task_id_equipment_maintenance_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."equipment_maintenance_task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_maintenance_task_menu_item" ADD CONSTRAINT "equipment_maintenance_task_menu_item_menu_item_id_menu_item_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "equipmentMaintenanceTaskMenuItem_taskId_menuItemId_uidx" ON "equipment_maintenance_task_menu_item" USING btree ("task_id","menu_item_id");--> statement-breakpoint
CREATE INDEX "equipmentMaintenanceTaskMenuItem_menuItemId_idx" ON "equipment_maintenance_task_menu_item" USING btree ("menu_item_id");--> statement-breakpoint
ALTER TABLE "equipment_maintenance_task" ADD CONSTRAINT "equipment_maintenance_task_interval_required" CHECK ("equipment_maintenance_task"."interval_days" is not null or "equipment_maintenance_task"."interval_servings" is not null);--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."equipment_maintenance_task_menu_item" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();