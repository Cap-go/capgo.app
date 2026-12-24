INSERT INTO public.daily_version ("app_id", "date", "version_name", "get", "fail", "install", "uninstall")
SELECT r."app_id", r."date", r."version_name", r."get", r."fail", r."install", r."uninstall"
FROM pg_catalog.jsonb_to_recordset(:rows::jsonb) AS r("app_id" varchar, "date" date, "version_name" varchar, "get" bigint, "fail" bigint, "install" bigint, "uninstall" bigint)
ON CONFLICT ("app_id", "date", "version_name") DO UPDATE SET
  "get" = EXCLUDED."get",
  "fail" = EXCLUDED."fail",
  "install" = EXCLUDED."install",
  "uninstall" = EXCLUDED."uninstall"
