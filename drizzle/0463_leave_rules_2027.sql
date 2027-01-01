INSERT INTO "attendance_leave_type" ("id", "organization_id", "statutory_kind", "name", "paid_percent", "requires_balance", "enabled")
SELECT gen_random_uuid(), "organization"."id", 'childcare', '育兒假', NULL, NULL, true
FROM "organization"
WHERE NOT EXISTS (
  SELECT 1 FROM "attendance_leave_type"
  WHERE "attendance_leave_type"."organization_id" = "organization"."id"
    AND "attendance_leave_type"."statutory_kind" = 'childcare'
);--> statement-breakpoint
UPDATE "attendance_leave_type" SET "name" = '育兒留職停薪' WHERE "statutory_kind" = 'parental';--> statement-breakpoint
UPDATE "attendance_leave_type" SET "paid_percent" = NULL WHERE "statutory_kind" IN ('miscarriage7', 'miscarriage5');
