CREATE TABLE "staff_meal_signature" (
	"order_id" text PRIMARY KEY NOT NULL,
	"employee_id" text NOT NULL,
	"ip_address" text,
	"content_hash" text NOT NULL,
	"signed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "staff_meal_signature" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP INDEX "invoice_activeOrderId_idx";--> statement-breakpoint
ALTER TABLE "attendance_employee" ADD COLUMN "meal_signature_agreed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "deemed_sale_amount" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "order_item" ADD COLUMN "staff_benefit" "staff_benefit";--> statement-breakpoint
ALTER TABLE "order_item" ADD COLUMN "staff_benefit_unit_price" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "staff_meal_signature" ADD CONSTRAINT "staff_meal_signature_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_meal_signature" ADD CONSTRAINT "staff_meal_signature_employee_id_attendance_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."attendance_employee"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "staffMealSignature_employeeId_signedAt_idx" ON "staff_meal_signature" USING btree ("employee_id","signed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_activeDeemedSaleOrderId_idx" ON "invoice" USING btree ("order_id") WHERE "invoice"."status" <> 'voided' and "invoice"."deemed_sale_amount" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_activeOrderId_idx" ON "invoice" USING btree ("order_id") WHERE "invoice"."status" <> 'voided' and "invoice"."deemed_sale_amount" is null;--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_staff_benefit_complete" CHECK (("order_item"."staff_benefit" is null) = ("order_item"."staff_benefit_unit_price" is null));--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."staff_meal_signature" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();