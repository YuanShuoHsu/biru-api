CREATE TABLE "organization_invoice_setting" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"tax_id" text,
	"tax_suspended_from" date,
	"tax_resumed_on" date,
	"tax_deregistered_on" date,
	"invoice_merchant_id" text,
	"encrypted_hash_key" text,
	"encrypted_hash_iv" text,
	"invoice_credentials_updated_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "organization_invoice_setting_tax_id_format" CHECK ("organization_invoice_setting"."tax_id" ~ '^[0-9]{8}$'),
	CONSTRAINT "organization_invoice_setting_merchant_complete" CHECK (("organization_invoice_setting"."invoice_merchant_id" is null) = ("organization_invoice_setting"."encrypted_hash_key" is null) and ("organization_invoice_setting"."invoice_merchant_id" is null) = ("organization_invoice_setting"."encrypted_hash_iv" is null) and ("organization_invoice_setting"."invoice_merchant_id" is null) = ("organization_invoice_setting"."invoice_credentials_updated_at" is null))
);
--> statement-breakpoint
CREATE TABLE "organization_payment_merchant" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"payment_merchant_id" text NOT NULL,
	"encrypted_hash_key" text NOT NULL,
	"encrypted_hash_iv" text NOT NULL,
	"payment_credentials_updated_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organization_invoice_setting" ADD CONSTRAINT "organization_invoice_setting_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_payment_merchant" ADD CONSTRAINT "organization_payment_merchant_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."organization_invoice_setting" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."organization_payment_merchant" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();