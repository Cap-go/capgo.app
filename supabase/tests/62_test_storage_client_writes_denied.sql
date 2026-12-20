-- Supabase Storage is closed to clients: no policy on storage.objects, so a
-- user JWT or an API key (old CLIs < 8.90.1 uploading icons) cannot write to
-- the legacy `apps` or `images` buckets.
BEGIN;

SELECT plan(5);

SELECT
    is(
        (
            SELECT count(*)
            FROM pg_policies
            WHERE schemaname = 'storage' AND tablename = 'objects'
        ),
        0::bigint,
        'storage.objects has no client policies'
    );

-- test@capgo.app owns com.demo.app in org 046a36ac-e03c-4590-9257-bd6c9dba9ee8.
DO $$
BEGIN
  SET LOCAL role TO authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub": "6aa76066-55ef-4238-ade6-0b32334a4097", "aal": "aal1"}', true);

  BEGIN
    INSERT INTO storage.objects (bucket_id, name, owner)
    VALUES ('images', 'org/046a36ac-e03c-4590-9257-bd6c9dba9ee8/com.demo.app/icon', '6aa76066-55ef-4238-ade6-0b32334a4097');
    PERFORM set_config('tests.storage_jwt_images', 'success', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('tests.storage_jwt_images', SQLSTATE, true);
  END;

  BEGIN
    INSERT INTO storage.objects (bucket_id, name, owner)
    VALUES ('apps', '6aa76066-55ef-4238-ade6-0b32334a4097/com.demo.app/versions/1.0.0.zip', '6aa76066-55ef-4238-ade6-0b32334a4097');
    PERFORM set_config('tests.storage_jwt_apps', 'success', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('tests.storage_jwt_apps', SQLSTATE, true);
  END;
END $$;

RESET role;

DO $$
BEGIN
  SET LOCAL role TO anon;
  PERFORM set_config('request.jwt.claims', NULL, true);
  PERFORM set_config('request.headers', '{"capgkey": "ae6e7458-c46d-4c00-aa3b-153b0b8520ea"}', true);

  BEGIN
    INSERT INTO storage.objects (bucket_id, name)
    VALUES ('images', 'org/046a36ac-e03c-4590-9257-bd6c9dba9ee8/com.demo.app/icon');
    PERFORM set_config('tests.storage_apikey_images', 'success', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('tests.storage_apikey_images', SQLSTATE, true);
  END;

  BEGIN
    INSERT INTO storage.objects (bucket_id, name)
    VALUES ('apps', '6aa76066-55ef-4238-ade6-0b32334a4097/com.demo.app/versions/1.0.0.zip');
    PERFORM set_config('tests.storage_apikey_apps', 'success', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('tests.storage_apikey_apps', SQLSTATE, true);
  END;
END $$;

RESET role;

SELECT
    is(
        current_setting('tests.storage_jwt_images', true),
        '42501',
        'a user JWT cannot upload an app icon to the images bucket'
    );

SELECT
    is(
        current_setting('tests.storage_jwt_apps', true),
        '42501',
        'a user JWT cannot upload to the legacy apps bucket'
    );

SELECT
    is(
        current_setting('tests.storage_apikey_images', true),
        '42501',
        'an API key cannot upload an app icon to the images bucket'
    );

SELECT
    is(
        current_setting('tests.storage_apikey_apps', true),
        '42501',
        'an API key cannot upload to the legacy apps bucket'
    );

SELECT * FROM finish(); -- noqa: AM04

ROLLBACK;
