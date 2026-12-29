CREATE TYPE "public"."partner_payee_type" AS ENUM('company', 'nonResidentIndividual', 'residentIndividual');--> statement-breakpoint
CREATE TABLE "partner_settlement" (
	"id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"month" text NOT NULL,
	"commission" integer NOT NULL,
	"clawback" integer NOT NULL,
	"carried_over" integer NOT NULL,
	"paid_on" date,
	"payee_type" "partner_payee_type",
	"withholding_tax" integer,
	"health_supplement" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "partner_settlement_signs" CHECK ("partner_settlement"."commission" >= 0 AND "partner_settlement"."clawback" <= 0 AND "partner_settlement"."carried_over" <= 0),
	CONSTRAINT "partner_settlement_payment" CHECK (num_nulls("partner_settlement"."paid_on", "partner_settlement"."payee_type", "partner_settlement"."withholding_tax", "partner_settlement"."health_supplement") IN (0, 4))
);
--> statement-breakpoint
ALTER TABLE "partner_settlement" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "partner_settlement_item" (
	"settlement_id" text NOT NULL,
	"order_id" text NOT NULL,
	"amount" integer NOT NULL,
	CONSTRAINT "partner_settlement_item_settlement_id_order_id_pk" PRIMARY KEY("settlement_id","order_id")
);
--> statement-breakpoint
ALTER TABLE "partner_settlement_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "partner" ADD COLUMN "payee_type" "partner_payee_type" DEFAULT 'residentIndividual' NOT NULL;--> statement-breakpoint
ALTER TABLE "partner" ADD COLUMN "is_health_supplement_exempt" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "partner_settlement" ADD CONSTRAINT "partner_settlement_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_settlement_item" ADD CONSTRAINT "partner_settlement_item_settlement_id_partner_settlement_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."partner_settlement"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_settlement_item" ADD CONSTRAINT "partner_settlement_item_order_id_partner_order_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."partner_order"("order_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "partner_settlement_partner_month_uidx" ON "partner_settlement" USING btree ("partner_id","month");--> statement-breakpoint
CREATE INDEX "partnerSettlementItem_orderId_idx" ON "partner_settlement_item" USING btree ("order_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."partner_settlement" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."partner_settlement_item" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
