CREATE TABLE "prepaid_setting" (
	"id" text PRIMARY KEY DEFAULT 'brand' NOT NULL,
	"invoice_organization_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "prepaid_setting_single_row" CHECK ("prepaid_setting"."id" = 'brand')
);
--> statement-breakpoint
ALTER TABLE "prepaid_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "prepaid_setting" ADD CONSTRAINT "prepaid_setting_invoice_organization_id_organization_id_fk" FOREIGN KEY ("invoice_organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prepaidSetting_invoiceOrganizationId_idx" ON "prepaid_setting" USING btree ("invoice_organization_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."prepaid_setting" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "prepaid_setting" ("invoice_organization_id")
SELECT (
	SELECT "seller_id" FROM "order"
	WHERE "prepaid_plan_id" IS NOT NULL
	ORDER BY "created_at" DESC
	LIMIT 1
);
