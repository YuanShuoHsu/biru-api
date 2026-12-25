CREATE TABLE "new_customer_identity" (
	"identity_hash" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "new_customer_identity" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "new_customer_identity" ADD CONSTRAINT "new_customer_identity_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "newCustomerIdentity_createdAt_idx" ON "new_customer_identity" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "newCustomerIdentity_userId_idx" ON "new_customer_identity" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."new_customer_identity" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();