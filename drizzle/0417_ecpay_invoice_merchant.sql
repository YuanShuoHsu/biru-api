CREATE TABLE "ecpay_invoice_merchant" (
	"merchant_id" text PRIMARY KEY NOT NULL,
	"encrypted_hash_key" text NOT NULL,
	"encrypted_hash_iv" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ecpay_invoice_merchant" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."ecpay_invoice_merchant" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "ecpay_invoice_merchant" ("merchant_id", "encrypted_hash_key", "encrypted_hash_iv")
SELECT DISTINCT ON ("invoice_merchant_id") "invoice_merchant_id", "encrypted_hash_key", "encrypted_hash_iv"
FROM "organization_invoice_setting"
WHERE "invoice_merchant_id" IS NOT NULL
ORDER BY "invoice_merchant_id", "invoice_credentials_updated_at" DESC;
--> statement-breakpoint
ALTER TABLE "organization_invoice_setting" DROP CONSTRAINT "organization_invoice_setting_merchant_complete";--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "merchant_id" text;--> statement-breakpoint
ALTER TABLE "organization_invoice_setting" ADD CONSTRAINT "organization_invoice_setting_invoice_merchant_id_ecpay_invoice_merchant_merchant_id_fk" FOREIGN KEY ("invoice_merchant_id") REFERENCES "public"."ecpay_invoice_merchant"("merchant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_merchant_id_ecpay_invoice_merchant_merchant_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."ecpay_invoice_merchant"("merchant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invoice_setting" DROP COLUMN "encrypted_hash_key";--> statement-breakpoint
ALTER TABLE "organization_invoice_setting" DROP COLUMN "encrypted_hash_iv";--> statement-breakpoint
ALTER TABLE "organization_invoice_setting" ADD CONSTRAINT "organization_invoice_setting_merchant_complete" CHECK (("organization_invoice_setting"."invoice_merchant_id" is null) = ("organization_invoice_setting"."invoice_credentials_updated_at" is null));