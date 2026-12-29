ALTER TYPE "public"."audit_resource" ADD VALUE 'announcement';--> statement-breakpoint
CREATE TABLE "announcement" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"team_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"requires_read" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_by_name" text NOT NULL,
	"created_by_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "announcement_period" CHECK ("announcement"."ends_on" IS NULL OR "announcement"."starts_on" <= "announcement"."ends_on"),
	CONSTRAINT "announcement_ends" CHECK ("announcement"."requires_read" OR "announcement"."ends_on" IS NOT NULL),
	CONSTRAINT "announcement_brand_teams" CHECK ("announcement"."organization_id" IS NOT NULL OR cardinality("announcement"."team_ids") = 0)
);
--> statement-breakpoint
ALTER TABLE "announcement" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "handbook_draft" (
	"id" text PRIMARY KEY DEFAULT 'brand' NOT NULL,
	"sections" jsonb NOT NULL,
	"updated_by" text,
	"updated_by_name" text NOT NULL,
	"updated_by_email" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "handbook_draft_single_row" CHECK ("handbook_draft"."id" = 'brand')
);
--> statement-breakpoint
ALTER TABLE "handbook_draft" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "handbook_version" (
	"id" text PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"sections" jsonb NOT NULL,
	"requires_read" boolean NOT NULL,
	"published_by" text,
	"published_by_name" text NOT NULL,
	"published_by_email" text NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "handbook_version" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "handover_note" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"content" text NOT NULL,
	"created_by" text,
	"created_by_name" text NOT NULL,
	"created_by_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_by" text,
	"resolved_by_name" text,
	"resolved_by_email" text,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "handover_note" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "staff_read_receipt" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"user_name" text NOT NULL,
	"user_email" text NOT NULL,
	"announcement_id" text,
	"announcement_version" integer,
	"handbook_version_id" text,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_read_receipt_subject" CHECK (num_nonnulls("staff_read_receipt"."announcement_id", "staff_read_receipt"."handbook_version_id") = 1 AND ("staff_read_receipt"."announcement_id" IS NULL) = ("staff_read_receipt"."announcement_version" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "staff_read_receipt" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "announcement" ADD CONSTRAINT "announcement_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcement" ADD CONSTRAINT "announcement_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handbook_draft" ADD CONSTRAINT "handbook_draft_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handbook_version" ADD CONSTRAINT "handbook_version_published_by_user_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handover_note" ADD CONSTRAINT "handover_note_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handover_note" ADD CONSTRAINT "handover_note_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handover_note" ADD CONSTRAINT "handover_note_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_read_receipt" ADD CONSTRAINT "staff_read_receipt_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_read_receipt" ADD CONSTRAINT "staff_read_receipt_announcement_id_announcement_id_fk" FOREIGN KEY ("announcement_id") REFERENCES "public"."announcement"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_read_receipt" ADD CONSTRAINT "staff_read_receipt_handbook_version_id_handbook_version_id_fk" FOREIGN KEY ("handbook_version_id") REFERENCES "public"."handbook_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "announcement_organization_starts_idx" ON "announcement" USING btree ("organization_id","starts_on");--> statement-breakpoint
CREATE INDEX "announcement_created_by_idx" ON "announcement" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "handbook_draft_updated_by_idx" ON "handbook_draft" USING btree ("updated_by");--> statement-breakpoint
CREATE UNIQUE INDEX "handbook_version_version_uidx" ON "handbook_version" USING btree ("version");--> statement-breakpoint
CREATE INDEX "handbook_version_published_by_idx" ON "handbook_version" USING btree ("published_by");--> statement-breakpoint
CREATE INDEX "handover_note_organization_created_idx" ON "handover_note" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "handover_note_created_by_idx" ON "handover_note" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "handover_note_resolved_by_idx" ON "handover_note" USING btree ("resolved_by");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_read_receipt_announcement_uidx" ON "staff_read_receipt" USING btree ("announcement_id","announcement_version","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_read_receipt_handbook_uidx" ON "staff_read_receipt" USING btree ("handbook_version_id","user_id");--> statement-breakpoint
CREATE INDEX "staff_read_receipt_user_idx" ON "staff_read_receipt" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."announcement" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."handbook_draft" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."handbook_version" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."handover_note" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."staff_read_receipt" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();
