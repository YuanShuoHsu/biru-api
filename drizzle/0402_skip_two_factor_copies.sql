-- https://www.postgresql.org/docs/16/plpgsql-trigger.html
-- 帳號還在時刪掉 two_factor（停用或重設兩步驟驗證），不留驗證器金鑰與備用碼；隨帳號一起刪除時要留，30 天內還原帳號才能繼續用
CREATE OR REPLACE FUNCTION "public"."record_deleted_row"() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  data jsonb := to_jsonb(OLD);
BEGIN
  IF current_setting('app.skip_deleted_record', true) = 'on' THEN
    RETURN OLD;
  END IF;

  IF TG_TABLE_NAME = 'two_factor'
    AND EXISTS (SELECT 1 FROM "public"."user" WHERE "id" = data ->> 'user_id') THEN
    RETURN OLD;
  END IF;

  IF TG_TABLE_NAME = 'account' THEN
    data := data - 'access_token' - 'refresh_token' - 'id_token';
  END IF;

  INSERT INTO "public"."deleted_record" ("batch_id", "table_name", "record_id", "data")
  VALUES (
    COALESCE(NULLIF(current_setting('app.deleted_record_batch', true), '')::bigint, txid_current()),
    TG_TABLE_NAME,
    data ->> 'id',
    data
  );
  RETURN OLD;
END;
$$;--> statement-breakpoint
DELETE FROM "public"."deleted_record" AS "copy"
WHERE "copy"."table_name" = 'two_factor'
  AND NOT EXISTS (
    SELECT 1
    FROM "public"."deleted_record" AS "owner"
    WHERE "owner"."batch_id" = "copy"."batch_id"
      AND "owner"."table_name" = 'user'
      AND "owner"."record_id" = "copy"."data" ->> 'user_id'
  );
