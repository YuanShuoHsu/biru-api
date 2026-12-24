CREATE TYPE "public"."qr_card" AS ENUM('dineIn', 'counter', 'driveThru', 'waitlist');--> statement-breakpoint
CREATE TABLE "qr_card_print_job" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"card" "qr_card" NOT NULL,
	"table_number" integer,
	"lang" "languages" NOT NULL,
	"status" "print_job_status" DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"sent_at" timestamp,
	"finished_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "qrCardPrintJob_tableNumber_check" CHECK (("qr_card_print_job"."card" = 'dineIn') = ("qr_card_print_job"."table_number" is not null))
);
--> statement-breakpoint
ALTER TABLE "qr_card_print_job" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "qr_card_print_job" ADD CONSTRAINT "qr_card_print_job_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "qrCardPrintJob_organizationId_status_idx" ON "qr_card_print_job" USING btree ("organization_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "qrCardPrintJob_inFlight_table_idx" ON "qr_card_print_job" USING btree ("organization_id","lang","table_number") WHERE "qr_card_print_job"."card" = 'dineIn' and "qr_card_print_job"."status" in ('queued', 'sent');--> statement-breakpoint
CREATE UNIQUE INDEX "qrCardPrintJob_inFlight_card_idx" ON "qr_card_print_job" USING btree ("organization_id","lang","card") WHERE "qr_card_print_job"."card" <> 'dineIn' and "qr_card_print_job"."status" in ('queued', 'sent');