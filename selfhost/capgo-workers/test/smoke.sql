-- Data for the capgo-workers smoke test (smoke.sh), on top of supabase/seed.sql: one app in
-- the seed's test org, a bundle stored in S3 by the test, and a public channel serving it.
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO public.apps (app_id, icon_url, owner_org, name, user_id)
VALUES ('com.selfhost.smoke', '', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'Self-host smoke', '6aa76066-55ef-4238-ade6-0b32334a4097');
INSERT INTO public.app_versions (app_id, name, owner_org, r2_path, checksum, storage_provider, user_id)
VALUES ('com.selfhost.smoke', '1.0.1', '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
  'orgs/046a36ac-e03c-4590-9257-bd6c9dba9ee8/apps/com.selfhost.smoke/1.0.1.zip', 'smoke-checksum', 'r2',
  '6aa76066-55ef-4238-ade6-0b32334a4097');
INSERT INTO public.channels (name, app_id, owner_org, created_by, version, public, ios, android)
SELECT 'production', 'com.selfhost.smoke', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', '6aa76066-55ef-4238-ade6-0b32334a4097', id, true, true, true
FROM public.app_versions WHERE app_id = 'com.selfhost.smoke' AND name = '1.0.1';
COMMIT;
