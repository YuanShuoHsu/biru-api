CREATE TABLE "kitchen_station" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_expediter" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "menu_item" ADD COLUMN "kitchen_station_id" text;--> statement-breakpoint
ALTER TABLE "menu_section" ADD COLUMN "kitchen_station_id" text;--> statement-breakpoint
ALTER TABLE "printer" ADD COLUMN "kitchen_station_id" text;--> statement-breakpoint
ALTER TABLE "kitchen_station" ADD CONSTRAINT "kitchen_station_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kitchenStation_organizationId_idx" ON "kitchen_station" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kitchenStation_organizationId_name_idx" ON "kitchen_station" USING btree ("organization_id","name");--> statement-breakpoint
ALTER TABLE "menu_item" ADD CONSTRAINT "menu_item_kitchen_station_id_kitchen_station_id_fk" FOREIGN KEY ("kitchen_station_id") REFERENCES "public"."kitchen_station"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_section" ADD CONSTRAINT "menu_section_kitchen_station_id_kitchen_station_id_fk" FOREIGN KEY ("kitchen_station_id") REFERENCES "public"."kitchen_station"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "printer" ADD CONSTRAINT "printer_kitchen_station_id_kitchen_station_id_fk" FOREIGN KEY ("kitchen_station_id") REFERENCES "public"."kitchen_station"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "menuItem_kitchenStationId_idx" ON "menu_item" USING btree ("kitchen_station_id");--> statement-breakpoint
CREATE INDEX "menuSection_kitchenStationId_idx" ON "menu_section" USING btree ("kitchen_station_id");--> statement-breakpoint
CREATE INDEX "printer_kitchenStationId_idx" ON "printer" USING btree ("kitchen_station_id");--> statement-breakpoint
ALTER TABLE "printer" ADD CONSTRAINT "printer_kitchenStationId_check" CHECK ("printer"."kitchen_station_id" is null or "printer"."purpose" = 'orderTicket');--> statement-breakpoint
INSERT INTO "kitchen_station" ("id", "organization_id", "name", "sort_order") SELECT p."id", p."organization_id", COALESCE(p."name", n."candidate"), (row_number() OVER (PARTITION BY p."organization_id" ORDER BY p."is_default" DESC, p."created_at", p."id") - 1)::integer FROM "printer" p LEFT JOIN LATERAL (SELECT c."candidate" FROM generate_series(1, 1 + (SELECT count(*) FROM "printer" o WHERE o."organization_id" = p."organization_id")) g CROSS JOIN LATERAL (SELECT CASE WHEN g = 1 THEN p."username" ELSE p."username" || ' (' || g || ')' END AS "candidate") c WHERE p."name" IS NULL AND NOT EXISTS (SELECT 1 FROM "printer" o WHERE o."organization_id" = p."organization_id" AND o."purpose" = 'orderTicket' AND o."id" <> p."id" AND COALESCE(o."name", o."username") = c."candidate") ORDER BY g LIMIT 1) n ON true WHERE p."purpose" = 'orderTicket';--> statement-breakpoint
UPDATE "printer" SET "kitchen_station_id" = "id" WHERE "purpose" = 'orderTicket';--> statement-breakpoint
UPDATE "menu_section" SET "kitchen_station_id" = "printer"."kitchen_station_id" FROM "menu", "printer" WHERE "menu"."id" = "menu_section"."menu_id" AND "printer"."id" = "menu_section"."order_ticket_printer_id" AND "printer"."organization_id" = "menu"."organization_id";--> statement-breakpoint
UPDATE "menu_item" SET "kitchen_station_id" = "printer"."kitchen_station_id" FROM "menu", "printer" WHERE "menu"."id" = "menu_item"."menu_id" AND "printer"."id" = "menu_item"."order_ticket_printer_id" AND "printer"."organization_id" = "menu"."organization_id";--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."kitchen_station" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
