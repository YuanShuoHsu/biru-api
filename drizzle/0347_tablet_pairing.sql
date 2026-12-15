CREATE TYPE "public"."tablet_purpose" AS ENUM('order', 'waitlist');--> statement-breakpoint
ALTER TYPE "public"."audit_resource" ADD VALUE 'tablet';--> statement-breakpoint
CREATE TABLE "tablet_device" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"purpose" "tablet_purpose" NOT NULL,
	"name" text NOT NULL,
	"credential_hash" text,
	"last_seen_at" timestamp,
	"revoked_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tablet_pairing" (
	"id" text PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"poll_secret_hash" text NOT NULL,
	"tablet_device_id" text,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tablet_device" ADD CONSTRAINT "tablet_device_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tablet_device" ADD CONSTRAINT "tablet_device_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tablet_pairing" ADD CONSTRAINT "tablet_pairing_tablet_device_id_tablet_device_id_fk" FOREIGN KEY ("tablet_device_id") REFERENCES "public"."tablet_device"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tabletDevice_credentialHash_idx" ON "tablet_device" USING btree ("credential_hash");--> statement-breakpoint
CREATE INDEX "tabletDevice_organizationId_idx" ON "tablet_device" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "tabletDevice_createdBy_idx" ON "tablet_device" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "tabletPairing_codeHash_idx" ON "tablet_pairing" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "tabletPairing_tabletDeviceId_idx" ON "tablet_pairing" USING btree ("tablet_device_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."tablet_device" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();