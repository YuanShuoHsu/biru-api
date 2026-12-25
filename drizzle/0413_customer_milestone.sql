CREATE TABLE "customer_milestone" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text,
	"serial" integer NOT NULL,
	"user_id" text,
	"order_id" text NOT NULL,
	"reached_at" timestamp NOT NULL,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "customer_milestone_serial_power_of_ten" CHECK ("customer_milestone"."serial"::text ~ '^10*$')
);
--> statement-breakpoint
ALTER TABLE "customer_milestone" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_milestone" ADD CONSTRAINT "customer_milestone_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_milestone" ADD CONSTRAINT "customer_milestone_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_milestone" ADD CONSTRAINT "customer_milestone_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customerMilestone_organizationId_serial_idx" ON "customer_milestone" USING btree (COALESCE("organization_id", ''),"serial") WHERE "customer_milestone"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "customerMilestone_orderId_idx" ON "customer_milestone" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "customerMilestone_userId_idx" ON "customer_milestone" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."customer_milestone" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "customer_milestone" ("id", "organization_id", "serial", "user_id", "order_id", "reached_at")
SELECT gen_random_uuid()::text, "customer_serial"."organization_id", "customer_serial"."serial", "customer_serial"."user_id", "first_order"."id", "customer_serial"."issued_at"
FROM "customer_serial"
JOIN LATERAL (
	SELECT "order"."id"
	FROM "order"
	WHERE "order"."user_id" = "customer_serial"."user_id"
		AND ("customer_serial"."organization_id" IS NULL OR "order"."seller_id" = "customer_serial"."organization_id")
		AND "order"."order_status" = 'OrderDelivered'
		AND "order"."prepaid_plan_id" IS NULL
		AND "order"."staff_employee_id" IS NULL
		AND NOT EXISTS (
			SELECT 1 FROM "refund"
			WHERE "refund"."order_id" = "order"."id" AND "refund"."scope" = 'full' AND "refund"."status" IN ('refunded', 'settling', 'settled')
		)
	ORDER BY COALESCE("order"."payment_date", "order"."order_date"), "order"."id"
	LIMIT 1
) AS "first_order" ON true
WHERE "customer_serial"."serial"::text ~ '^10*$';