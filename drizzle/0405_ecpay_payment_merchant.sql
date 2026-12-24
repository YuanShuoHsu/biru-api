CREATE TABLE "ecpay_payment_merchant" (
	"merchant_id" text PRIMARY KEY NOT NULL,
	"encrypted_hash_key" text NOT NULL,
	"encrypted_hash_iv" text NOT NULL,
	"encrypted_credit_check_code" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ecpay_payment_merchant" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."ecpay_payment_merchant" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "ecpay_payment_merchant" ("merchant_id", "encrypted_hash_key", "encrypted_hash_iv")
SELECT DISTINCT ON ("payment_merchant_id") "payment_merchant_id", "encrypted_hash_key", "encrypted_hash_iv"
FROM "organization_payment_merchant"
ORDER BY "payment_merchant_id", "payment_credentials_updated_at" DESC;
--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD COLUMN "merchant_id" text;--> statement-breakpoint
ALTER TABLE "organization_payment_merchant" ADD CONSTRAINT "organization_payment_merchant_payment_merchant_id_ecpay_payment_merchant_merchant_id_fk" FOREIGN KEY ("payment_merchant_id") REFERENCES "public"."ecpay_payment_merchant"("merchant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecpay_payment_attempt" ADD CONSTRAINT "ecpay_payment_attempt_merchant_id_ecpay_payment_merchant_merchant_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."ecpay_payment_merchant"("merchant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_payment_merchant" DROP COLUMN "encrypted_hash_key";--> statement-breakpoint
ALTER TABLE "organization_payment_merchant" DROP COLUMN "encrypted_hash_iv";