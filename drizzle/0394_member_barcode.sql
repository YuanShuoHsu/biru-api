CREATE TABLE "member_barcode" (
	"user_id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "member_barcode_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "member_barcode" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "member_barcode_redemption" (
	"nonce" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"tablet_device_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "member_barcode_redemption" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tablet_member_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"tablet_device_id" text NOT NULL,
	"user_id" text NOT NULL,
	"cart_hash" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tablet_member_grant" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "member_barcode" ADD CONSTRAINT "member_barcode_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_barcode_redemption" ADD CONSTRAINT "member_barcode_redemption_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_barcode_redemption" ADD CONSTRAINT "member_barcode_redemption_tablet_device_id_tablet_device_id_fk" FOREIGN KEY ("tablet_device_id") REFERENCES "public"."tablet_device"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tablet_member_grant" ADD CONSTRAINT "tablet_member_grant_tablet_device_id_tablet_device_id_fk" FOREIGN KEY ("tablet_device_id") REFERENCES "public"."tablet_device"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tablet_member_grant" ADD CONSTRAINT "tablet_member_grant_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memberBarcodeRedemption_userId_idx" ON "member_barcode_redemption" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "memberBarcodeRedemption_tabletDeviceId_idx" ON "member_barcode_redemption" USING btree ("tablet_device_id");--> statement-breakpoint
CREATE INDEX "memberBarcodeRedemption_createdAt_idx" ON "member_barcode_redemption" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "tabletMemberGrant_tabletDeviceId_idx" ON "tablet_member_grant" USING btree ("tablet_device_id");--> statement-breakpoint
CREATE INDEX "tabletMemberGrant_userId_idx" ON "tablet_member_grant" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."member_barcode_redemption" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
