CREATE TYPE "public"."service_call_status" AS ENUM('pending', 'accepted', 'completed', 'expired');--> statement-breakpoint
CREATE TYPE "public"."service_call_type" AS ENUM('assistance', 'cleaning');--> statement-breakpoint
CREATE TABLE "service_call" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"dining_table_id" text NOT NULL,
	"type" "service_call_type" NOT NULL,
	"status" "service_call_status" DEFAULT 'pending' NOT NULL,
	"reminded_at" timestamp,
	"accepted_at" timestamp,
	"accepted_by" text,
	"ended_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "service_call" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "service_call" ADD CONSTRAINT "service_call_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_call" ADD CONSTRAINT "service_call_dining_table_id_dining_table_id_fk" FOREIGN KEY ("dining_table_id") REFERENCES "public"."dining_table"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_call" ADD CONSTRAINT "service_call_accepted_by_user_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "serviceCall_diningTableId_type_active_uidx" ON "service_call" USING btree ("dining_table_id","type") WHERE "service_call"."status" in ('pending', 'accepted');--> statement-breakpoint
CREATE INDEX "serviceCall_diningTableId_endedAt_idx" ON "service_call" USING btree ("dining_table_id","ended_at");--> statement-breakpoint
CREATE INDEX "serviceCall_organizationId_status_idx" ON "service_call" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "serviceCall_acceptedBy_idx" ON "service_call" USING btree ("accepted_by");