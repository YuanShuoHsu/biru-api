CREATE TABLE "attendance_store_travel" (
	"organization_id" text NOT NULL,
	"other_organization_id" text NOT NULL,
	"minutes" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_store_travel_pk" PRIMARY KEY("organization_id","other_organization_id"),
	CONSTRAINT "attendance_store_travel_order" CHECK ("attendance_store_travel"."organization_id" COLLATE "C" < "attendance_store_travel"."other_organization_id" COLLATE "C"),
	CONSTRAINT "attendance_store_travel_minutes" CHECK ("attendance_store_travel"."minutes" BETWEEN 0 AND 240)
);
--> statement-breakpoint
ALTER TABLE "attendance_store_travel" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_store_travel" ADD CONSTRAINT "attendance_store_travel_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_store_travel" ADD CONSTRAINT "attendance_store_travel_other_organization_id_organization_id_fk" FOREIGN KEY ("other_organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_store_travel_other_idx" ON "attendance_store_travel" USING btree ("other_organization_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."attendance_store_travel" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
