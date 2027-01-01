CREATE TABLE "inventory_submission" (
	"organization_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"idempotency_fingerprint" text NOT NULL,
	"response" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_submission_organization_id_idempotency_key_pk" PRIMARY KEY("organization_id","idempotency_key")
);
--> statement-breakpoint
ALTER TABLE "inventory_submission" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "inventory_submission" ADD CONSTRAINT "inventory_submission_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;