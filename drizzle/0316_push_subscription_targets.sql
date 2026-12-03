CREATE TABLE "push_subscription_target" (
	"id" text PRIMARY KEY NOT NULL,
	"subscription_id" text NOT NULL,
	"order_id" text,
	"waitlist_ticket_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_subscription_target_one_target" CHECK (num_nonnulls("push_subscription_target"."order_id", "push_subscription_target"."waitlist_ticket_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "push_subscription" DROP CONSTRAINT "push_subscription_order_id_order_id_fk";
--> statement-breakpoint
ALTER TABLE "push_subscription" DROP CONSTRAINT "push_subscription_waitlist_ticket_id_waitlist_ticket_id_fk";
--> statement-breakpoint
DROP INDEX "push_subscription_orderId_idx";--> statement-breakpoint
DROP INDEX "push_subscription_waitlistTicketId_idx";--> statement-breakpoint
ALTER TABLE "push_subscription_target" ADD CONSTRAINT "push_subscription_target_subscription_id_push_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."push_subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscription_target" ADD CONSTRAINT "push_subscription_target_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscription_target" ADD CONSTRAINT "push_subscription_target_waitlist_ticket_id_waitlist_ticket_id_fk" FOREIGN KEY ("waitlist_ticket_id") REFERENCES "public"."waitlist_ticket"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscription_target_subscription_order_unique" ON "push_subscription_target" USING btree ("subscription_id","order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscription_target_subscription_waitlist_ticket_unique" ON "push_subscription_target" USING btree ("subscription_id","waitlist_ticket_id");--> statement-breakpoint
CREATE INDEX "push_subscription_target_orderId_idx" ON "push_subscription_target" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "push_subscription_target_waitlistTicketId_idx" ON "push_subscription_target" USING btree ("waitlist_ticket_id");--> statement-breakpoint
INSERT INTO "push_subscription_target" ("id", "subscription_id", "order_id", "waitlist_ticket_id", "created_at")
SELECT gen_random_uuid()::text, "id", "order_id", NULL, "updated_at" FROM "push_subscription" WHERE "order_id" IS NOT NULL
UNION ALL
SELECT gen_random_uuid()::text, "id", NULL, "waitlist_ticket_id", "updated_at" FROM "push_subscription" WHERE "waitlist_ticket_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "push_subscription" DROP COLUMN "order_id";--> statement-breakpoint
ALTER TABLE "push_subscription" DROP COLUMN "waitlist_ticket_id";