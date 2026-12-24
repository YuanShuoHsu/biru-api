-- 既有的紀錄分不出是不是用 Email 驗證碼通過的，一律重新驗證
DELETE FROM "verification" WHERE starts_with("identifier", 'trust-device-');--> statement-breakpoint
UPDATE "session" SET "login_method" = NULL WHERE "login_method" IN ('twoFactor', 'trustedDevice');
