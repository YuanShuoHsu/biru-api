-- https://supabase.com/docs/guides/database/database-linter?lint=0011_function_search_path_mutable
-- 函式內的資料表都已寫成 "public"."…"，內建函式與運算子在 pg_catalog，空的 search_path 仍找得到
ALTER FUNCTION "public"."record_deleted_row"() SET search_path = '';
