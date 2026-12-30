CREATE TYPE "public"."payment_terms" AS ENUM('onDelivery', 'netDays', 'monthEnd');--> statement-breakpoint
CREATE TYPE "public"."supplier_payment_method" AS ENUM('bankTransfer', 'cash', 'check', 'creditCard', 'other');--> statement-breakpoint
ALTER TYPE "public"."audit_resource" ADD VALUE 'supplierBill';--> statement-breakpoint
CREATE TABLE "supplier_bill" (
	"id" text PRIMARY KEY NOT NULL,
	"created_by" text,
	"due_notified_at" timestamp,
	"due_on" date NOT NULL,
	"filing_period" text,
	"input_tax_deductible" boolean DEFAULT false NOT NULL,
	"invoice_date" date,
	"invoice_number" text,
	"note" text,
	"organization_id" text NOT NULL,
	"overdue_notified_at" timestamp,
	"paid_on" date,
	"payment_method" "supplier_payment_method",
	"supplier_id" text NOT NULL,
	"tax_amount" numeric(10, 2) NOT NULL,
	"total_amount" numeric(10, 2) NOT NULL,
	"untaxed_amount" numeric(10, 2) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "supplierBill_amount_check" CHECK ("supplier_bill"."untaxed_amount" >= 0 and "supplier_bill"."tax_amount" >= 0 and "supplier_bill"."total_amount" > 0 and "supplier_bill"."total_amount" = "supplier_bill"."untaxed_amount" + "supplier_bill"."tax_amount"),
	CONSTRAINT "supplierBill_invoice_check" CHECK (num_nulls("supplier_bill"."invoice_number", "supplier_bill"."invoice_date", "supplier_bill"."filing_period") in (0, 3) and ("supplier_bill"."invoice_number" is not null or not "supplier_bill"."input_tax_deductible")),
	CONSTRAINT "supplierBill_payment_check" CHECK (("supplier_bill"."paid_on" is null) = ("supplier_bill"."payment_method" is null))
);
--> statement-breakpoint
ALTER TABLE "supplier_bill" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "inventory_receipt" ADD COLUMN "supplier_bill_id" text;--> statement-breakpoint
ALTER TABLE "supplier" ADD COLUMN "payment_term_days" integer;--> statement-breakpoint
ALTER TABLE "supplier" ADD COLUMN "payment_terms" "payment_terms";--> statement-breakpoint
ALTER TABLE "supplier" ADD COLUMN "tax_id" text;--> statement-breakpoint
ALTER TABLE "supplier_bill" ADD CONSTRAINT "supplier_bill_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill" ADD CONSTRAINT "supplier_bill_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill" ADD CONSTRAINT "supplier_bill_supplier_id_supplier_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."supplier"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplierBill_createdBy_idx" ON "supplier_bill" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "supplierBill_organizationId_filingPeriod_idx" ON "supplier_bill" USING btree ("organization_id","filing_period");--> statement-breakpoint
CREATE INDEX "supplierBill_supplierId_idx" ON "supplier_bill" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "supplierBill_unpaid_dueOn_idx" ON "supplier_bill" USING btree ("due_on") WHERE "paid_on" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "supplierBill_supplier_invoiceNumber_year_uidx" ON "supplier_bill" USING btree ("organization_id","supplier_id","invoice_number",(extract(year from "invoice_date")));--> statement-breakpoint
ALTER TABLE "inventory_receipt" ADD CONSTRAINT "inventory_receipt_supplier_bill_id_supplier_bill_id_fk" FOREIGN KEY ("supplier_bill_id") REFERENCES "public"."supplier_bill"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inventoryReceipt_supplierBillId_idx" ON "inventory_receipt" USING btree ("supplier_bill_id");--> statement-breakpoint
ALTER TABLE "supplier" ADD CONSTRAINT "supplier_paymentTermDays_check" CHECK ("supplier"."payment_term_days" >= 0 and ("supplier"."payment_terms" is null or "supplier"."payment_terms" = 'onDelivery' or "supplier"."payment_term_days" is not null));--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."supplier_bill" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
