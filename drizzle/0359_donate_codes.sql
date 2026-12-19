CREATE TABLE "donate_code" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"short_name" text
);
--> statement-breakpoint
ALTER TABLE "donate_code" ENABLE ROW LEVEL SECURITY;