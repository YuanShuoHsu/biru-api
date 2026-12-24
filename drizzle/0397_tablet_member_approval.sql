CREATE TABLE "tablet_member_approval" (
	"id" text PRIMARY KEY NOT NULL,
	"tablet_device_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"cart" jsonb NOT NULL,
	"coupon_code" text,
	"member_grant_id" text,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tablet_member_approval" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tablet_member_approval" ADD CONSTRAINT "tablet_member_approval_tablet_device_id_tablet_device_id_fk" FOREIGN KEY ("tablet_device_id") REFERENCES "public"."tablet_device"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tablet_member_approval" ADD CONSTRAINT "tablet_member_approval_member_grant_id_tablet_member_grant_id_fk" FOREIGN KEY ("member_grant_id") REFERENCES "public"."tablet_member_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tabletMemberApproval_tokenHash_idx" ON "tablet_member_approval" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "tabletMemberApproval_tabletDeviceId_idx" ON "tablet_member_approval" USING btree ("tablet_device_id");--> statement-breakpoint
CREATE INDEX "tabletMemberApproval_memberGrantId_idx" ON "tablet_member_approval" USING btree ("member_grant_id");