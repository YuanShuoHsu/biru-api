CREATE TYPE "public"."reservation_cancel_reason" AS ENUM('customer', 'staff', 'storeClosed');--> statement-breakpoint
CREATE TYPE "public"."reservation_status" AS ENUM('booked', 'seated', 'noShow', 'cancelled');--> statement-breakpoint
ALTER TYPE "public"."audit_resource" ADD VALUE 'reservation';--> statement-breakpoint
CREATE TABLE "dining_table" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"table_number" integer NOT NULL,
	"min_party_size" integer NOT NULL,
	"max_party_size" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "dining_table_number_positive" CHECK ("dining_table"."table_number" >= 1),
	CONSTRAINT "dining_table_party_size_range" CHECK ("dining_table"."min_party_size" between 1 and "dining_table"."max_party_size")
);
--> statement-breakpoint
ALTER TABLE "dining_table" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dining_table_combination" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"table_numbers" integer[] NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "dining_table_combination_size" CHECK (cardinality("dining_table_combination"."table_numbers") >= 2)
);
--> statement-breakpoint
ALTER TABLE "dining_table_combination" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "reservation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"service_date" date NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"party_size" integer NOT NULL,
	"name" text,
	"phone_number" text,
	"note" text,
	"status" "reservation_status" DEFAULT 'booked' NOT NULL,
	"cancel_reason" "reservation_cancel_reason",
	"cancelled_at" timestamp with time zone,
	"kept_at" timestamp with time zone,
	"seated_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"table_in_use_notified_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"idempotency_key" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "reservation_id_status_unique" UNIQUE("id","status"),
	CONSTRAINT "reservation_party_size_positive" CHECK ("reservation"."party_size" > 0),
	CONSTRAINT "reservation_time_range" CHECK ("reservation"."start_at" < "reservation"."end_at"),
	CONSTRAINT "reservation_cancel_reason_required" CHECK (("reservation"."status" = 'cancelled') = ("reservation"."cancel_reason" is not null and "reservation"."cancelled_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "reservation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "reservation_print_job" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"reservation_id" text NOT NULL,
	"status" "print_job_status" DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"sent_at" timestamp,
	"finished_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reservation_print_job" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "reservation_table" (
	"id" text PRIMARY KEY NOT NULL,
	"reservation_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"table_number" integer NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"status" "reservation_status" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reservation_table" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dining_table" ADD CONSTRAINT "dining_table_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dining_table_combination" ADD CONSTRAINT "dining_table_combination_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation" ADD CONSTRAINT "reservation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation" ADD CONSTRAINT "reservation_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation_print_job" ADD CONSTRAINT "reservation_print_job_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation_print_job" ADD CONSTRAINT "reservation_print_job_reservation_id_reservation_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."reservation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation_table" ADD CONSTRAINT "reservation_table_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation_table" ADD CONSTRAINT "reservation_table_reservation_fk" FOREIGN KEY ("reservation_id","status") REFERENCES "public"."reservation"("id","status") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "diningTable_organizationId_tableNumber_idx" ON "dining_table" USING btree ("organization_id","table_number");--> statement-breakpoint
CREATE UNIQUE INDEX "diningTableCombination_organizationId_tableNumbers_idx" ON "dining_table_combination" USING btree ("organization_id","table_numbers");--> statement-breakpoint
CREATE UNIQUE INDEX "reservation_userId_idempotencyKey_unique" ON "reservation" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "reservation_organizationId_serviceDate_idx" ON "reservation" USING btree ("organization_id","service_date");--> statement-breakpoint
CREATE INDEX "reservation_userId_startAt_idx" ON "reservation" USING btree ("user_id","start_at");--> statement-breakpoint
CREATE INDEX "reservation_booked_startAt_idx" ON "reservation" USING btree ("start_at") WHERE "reservation"."status" = 'booked';--> statement-breakpoint
CREATE INDEX "reservation_personal_data_idx" ON "reservation" USING btree (COALESCE("ended_at", "end_at")) WHERE "reservation"."name" IS NOT NULL OR "reservation"."phone_number" IS NOT NULL OR "reservation"."note" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "reservationPrintJob_organizationId_status_idx" ON "reservation_print_job" USING btree ("organization_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "reservationPrintJob_inFlight_idx" ON "reservation_print_job" USING btree ("reservation_id") WHERE "reservation_print_job"."status" in ('queued', 'sent');--> statement-breakpoint
CREATE UNIQUE INDEX "reservationTable_reservationId_tableNumber_idx" ON "reservation_table" USING btree ("reservation_id","table_number");--> statement-breakpoint
ALTER TABLE "reservation_table" ADD CONSTRAINT "reservation_table_no_overlap" EXCLUDE USING gist ("organization_id" WITH =, "table_number" WITH =, tstzrange("start_at", "end_at") WITH &&) WHERE ("status" IN ('booked', 'seated'));--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."dining_table" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."dining_table_combination" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."reservation" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."reservation_table" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "dining_table" ("id", "organization_id", "table_number", "min_party_size", "max_party_size") SELECT gen_random_uuid()::text, "id", generate_series(1, "dine_in_table_count"), 1, 4 FROM "organization" WHERE "dine_in_table_count" > 0;
