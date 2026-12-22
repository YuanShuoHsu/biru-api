UPDATE "organization_qr_secret"
SET "secret" = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
WHERE "secret" IS NULL;--> statement-breakpoint
ALTER TABLE "organization_qr_secret" ALTER COLUMN "rotated_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "organization_qr_secret" ALTER COLUMN "rotated_at" DROP NOT NULL;--> statement-breakpoint
INSERT INTO "organization_qr_secret" ("organization_id", "secret")
SELECT "id", replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
FROM "organization"
ON CONFLICT ("organization_id") DO NOTHING;--> statement-breakpoint
ALTER TABLE "organization_qr_secret" ALTER COLUMN "secret" SET NOT NULL;
