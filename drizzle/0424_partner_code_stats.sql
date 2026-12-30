CREATE TABLE "partner_code_click" (
	"coupon_id" text NOT NULL,
	"date" date NOT NULL,
	"clicks" integer NOT NULL,
	CONSTRAINT "partner_code_click_coupon_id_date_pk" PRIMARY KEY("coupon_id","date")
);
--> statement-breakpoint
ALTER TABLE "partner_code_click" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "partner_code_refusal" (
	"coupon_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "partner_code_refusal_coupon_id_user_id_pk" PRIMARY KEY("coupon_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "partner_code_refusal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "partner_code_click" ADD CONSTRAINT "partner_code_click_coupon_id_partner_code_coupon_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."partner_code"("coupon_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_code_refusal" ADD CONSTRAINT "partner_code_refusal_coupon_id_partner_code_coupon_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."partner_code"("coupon_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_code_refusal" ADD CONSTRAINT "partner_code_refusal_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "partnerCodeRefusal_userId_idx" ON "partner_code_refusal" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."partner_code_click" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."partner_code_refusal" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
