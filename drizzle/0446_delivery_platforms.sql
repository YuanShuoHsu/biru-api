CREATE TYPE "public"."delivery_platform" AS ENUM('UberEats', 'Foodpanda');--> statement-breakpoint
ALTER TYPE "public"."order_payment_method" ADD VALUE 'UberEats';--> statement-breakpoint
ALTER TYPE "public"."order_payment_method" ADD VALUE 'Foodpanda';--> statement-breakpoint
CREATE TABLE "delivery_order" (
	"order_id" text PRIMARY KEY NOT NULL,
	"platform" "delivery_platform" NOT NULL,
	"external_order_id" text NOT NULL,
	"accepted_at" timestamp,
	"ready_sent_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_order_externalOrderId_unique" UNIQUE("platform","external_order_id")
);
--> statement-breakpoint
ALTER TABLE "delivery_order" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "delivery_platform_store" (
	"organization_id" text NOT NULL,
	"platform" "delivery_platform" NOT NULL,
	"external_store_id" text NOT NULL,
	"is_enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_platform_store_organization_id_platform_pk" PRIMARY KEY("organization_id","platform"),
	CONSTRAINT "delivery_platform_store_externalStoreId_unique" UNIQUE("platform","external_store_id")
);
--> statement-breakpoint
ALTER TABLE "delivery_platform_store" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "delivery_order" ADD CONSTRAINT "delivery_order_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_platform_store" ADD CONSTRAINT "delivery_platform_store_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_order_unsent_createdAt_idx" ON "delivery_order" USING btree ("created_at") WHERE "delivery_order"."ready_sent_at" is null;--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."delivery_order" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."delivery_platform_store" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
