CREATE TABLE "invoice_filing_reminder" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"period" text NOT NULL,
	"sent_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invoice_filing_reminder" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invoice_filing_reminder" ADD CONSTRAINT "invoice_filing_reminder_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_filing_reminder" ADD CONSTRAINT "invoice_filing_reminder_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_filing_reminder_recipient_uidx" ON "invoice_filing_reminder" USING btree ("organization_id","period","user_id");--> statement-breakpoint
CREATE INDEX "invoice_filing_reminder_userId_idx" ON "invoice_filing_reminder" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."invoice_filing_reminder" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
