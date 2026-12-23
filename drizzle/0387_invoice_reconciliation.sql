CREATE TABLE "invoice_reconciliation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"period" text NOT NULL,
	"checked_through" date NOT NULL,
	"checked_at" timestamp NOT NULL,
	"biru_count" integer NOT NULL,
	"biru_amount" integer NOT NULL,
	"ecpay_count" integer NOT NULL,
	"ecpay_amount" integer NOT NULL,
	"differences" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invoice_reconciliation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invoice_reconciliation" ADD CONSTRAINT "invoice_reconciliation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_reconciliation_organization_period_uidx" ON "invoice_reconciliation" USING btree ("organization_id","period");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."invoice_reconciliation" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
