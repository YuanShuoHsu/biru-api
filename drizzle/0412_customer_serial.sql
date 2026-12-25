CREATE TABLE "customer_serial" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text,
	"serial" integer NOT NULL,
	"user_id" text,
	"issued_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "customer_serial_serial_positive" CHECK ("customer_serial"."serial" > 0)
);
--> statement-breakpoint
ALTER TABLE "customer_serial" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_serial" ADD CONSTRAINT "customer_serial_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_serial" ADD CONSTRAINT "customer_serial_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customerSerial_organizationId_serial_idx" ON "customer_serial" USING btree (COALESCE("organization_id", ''),"serial");--> statement-breakpoint
CREATE UNIQUE INDEX "customerSerial_userId_organizationId_idx" ON "customer_serial" USING btree ("user_id",COALESCE("organization_id", ''));--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."customer_serial" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "customer_serial" ("id", "organization_id", "serial", "user_id", "issued_at")
WITH "visit" AS (
	SELECT "order"."user_id", "order"."seller_id", COALESCE("order"."payment_date", "order"."order_date") AS "visited_at"
	FROM "order"
	JOIN "user" ON "user"."id" = "order"."user_id"
	WHERE "order"."order_status" = 'OrderDelivered'
		AND "order"."prepaid_plan_id" IS NULL
		AND "order"."staff_employee_id" IS NULL
		AND ("user"."banned" IS NOT TRUE OR "user"."ban_expires" < now() AT TIME ZONE 'UTC')
		AND NOT EXISTS (
			SELECT 1 FROM "refund"
			WHERE "refund"."order_id" = "order"."id" AND "refund"."scope" = 'full' AND "refund"."status" IN ('refunded', 'settling', 'settled')
		)
), "first_visit" AS (
	SELECT NULL::text AS "organization_id", "user_id", min("visited_at") AS "visited_at" FROM "visit" GROUP BY "user_id"
	UNION ALL
	SELECT "seller_id", "user_id", min("visited_at") FROM "visit" GROUP BY "seller_id", "user_id"
)
SELECT gen_random_uuid()::text, "organization_id", row_number() OVER (PARTITION BY "organization_id" ORDER BY "visited_at", "user_id"), "user_id", "visited_at"
FROM "first_visit";--> statement-breakpoint
UPDATE "user" SET "leaderboard_display" = 'anonymous' WHERE "leaderboard_display" <> 'anonymous';