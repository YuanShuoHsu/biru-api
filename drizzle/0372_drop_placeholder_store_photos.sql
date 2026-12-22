-- 0242 寫入的示意照片是 svg，搬不進圖片儲存空間；記進 deleted_record 會讓搬移腳本再擋 30 天，還原也只會寫回同一張 svg
SELECT set_config('app.skip_deleted_record', 'on', true);--> statement-breakpoint
DELETE FROM "store_photo" WHERE starts_with("image", 'data:image/svg+xml;base64,') AND "alt" ->> 'zh-TW' LIKE '%（示意圖）';--> statement-breakpoint
SELECT set_config('app.skip_deleted_record', 'off', true);--> statement-breakpoint
-- 沒有啟用 cron 的環境不會清除逾期的刪除留存，其中的 data URL 圖片同樣會擋住搬移腳本
DELETE FROM "deleted_record" WHERE "deleted_at" < (now() AT TIME ZONE 'UTC') - interval '30 days';
