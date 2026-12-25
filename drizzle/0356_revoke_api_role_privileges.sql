-- https://supabase.com/docs/guides/api/securing-your-api
-- 只有 Supabase 有這三個角色，本機與 CI 的 Postgres 沒有，所以先查 pg_roles
DO $$
DECLARE
	api_role text;
	owner_role text;
BEGIN
	FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
		CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role);

		EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', api_role);
		EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', api_role);
		EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', api_role);

		-- 預設權限只對 FOR ROLE 建立的物件生效：之後的 migration 由目前的角色建表，Supabase SQL Editor 由 postgres 建表
		FOR owner_role IN
			SELECT rolname FROM pg_roles
			WHERE rolname = current_user
				OR (rolname = 'postgres' AND pg_has_role(current_user, oid, 'MEMBER'))
		LOOP
			EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM %I', owner_role, api_role);
			EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', owner_role, api_role);
			EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', owner_role, api_role);
		END LOOP;
	END LOOP;
END $$;
