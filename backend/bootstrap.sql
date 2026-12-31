-- Bootstrap for `bun run db:provision` and the self-host capgo-setup image
-- (scripts/selfhost-setup.ts). NOT a migration, but it ships to self-hosters:
-- keep every statement idempotent and compatible with GoTrue's own schema.
--
-- The supabase/postgres image (self-host) already ships the roles (anon, authenticated,
-- service_role, ...), every extension the migrations create, and a minimal
-- `auth` schema. The plain Postgres 18 image of `bun run db:up` gets the same
-- from backend/local-db/initdb/00-platform.sql. Under `supabase start`, the GoTrue and storage-api containers
-- then run their own migrations and add the rest of `auth` and `storage`.
-- `db:provision` runs Postgres alone, so this file adds the part of that
-- contract that Capgo's migrations, seed and pgTAP tests use. Nothing more:
-- no GoTrue, no storage service.
--
-- Runs as supabase_admin before the migrations. Idempotent: safe to run twice.

-- auth: enums and functions GoTrue creates ------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'factor_type' AND typnamespace = 'auth'::regnamespace) THEN
    CREATE TYPE auth.factor_type AS ENUM ('totp', 'webauthn', 'phone');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'factor_status' AND typnamespace = 'auth'::regnamespace) THEN
    CREATE TYPE auth.factor_status AS ENUM ('unverified', 'verified');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'aal_level' AND typnamespace = 'auth'::regnamespace) THEN
    CREATE TYPE auth.aal_level AS ENUM ('aal1', 'aal2', 'aal3');
  END IF;
END
$$;

-- Same definitions as GoTrue: the single-claim setting first, then the claims JSON.
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

CREATE OR REPLACE FUNCTION auth.role() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

CREATE OR REPLACE FUNCTION auth.email() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.email', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email')
  )::text
$$;

CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;

-- auth.users: the columns GoTrue adds to the image's original table -----------

ALTER TABLE auth.users
  ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_change_token_new varchar(255),
  ADD COLUMN IF NOT EXISTS email_change_token_current varchar(255) DEFAULT '',
  ADD COLUMN IF NOT EXISTS email_change_confirm_status smallint DEFAULT 0,
  ADD COLUMN IF NOT EXISTS phone text DEFAULT NULL UNIQUE,
  ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS phone_change text DEFAULT '',
  ADD COLUMN IF NOT EXISTS phone_change_token varchar(255) DEFAULT '',
  ADD COLUMN IF NOT EXISTS phone_change_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS banned_until timestamptz,
  ADD COLUMN IF NOT EXISTS reauthentication_token varchar(255) DEFAULT '',
  ADD COLUMN IF NOT EXISTS reauthentication_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS is_sso_user boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS is_anonymous boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS auth.mfa_factors (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  friendly_name text,
  factor_type auth.factor_type NOT NULL,
  status auth.factor_status NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  secret text,
  phone text,
  last_challenged_at timestamptz UNIQUE,
  web_authn_credential jsonb,
  web_authn_aaguid uuid
);

-- Stand-ins for the hosted Auth tables. Where GoTrue has not created auth_cf.users
-- (db:provision), the baseline migration makes each auth_cf table a view of the
-- auth table, as the auth_cf cutover (20261202125118, now in the baseline) did.
-- They stay empty: only `id` is needed, with the same type as GoTrue's table.
-- If a GoTrue runs on `auth` instead, it must have created its tables before this
-- file runs (then these are no-ops): its migrations would not accept the stand-ins.
CREATE TABLE IF NOT EXISTS auth.sso_providers (id uuid);
CREATE TABLE IF NOT EXISTS auth.sso_domains (id uuid);
CREATE TABLE IF NOT EXISTS auth.saml_providers (id uuid);
CREATE TABLE IF NOT EXISTS auth.identities (id uuid);
ALTER TABLE auth.identities
  ADD COLUMN IF NOT EXISTS user_id uuid,
  ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS created_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;
CREATE TABLE IF NOT EXISTS auth.one_time_tokens (id uuid);
ALTER TABLE auth.one_time_tokens
  ADD COLUMN IF NOT EXISTS user_id uuid,
  ADD COLUMN IF NOT EXISTS token_type text,
  ADD COLUMN IF NOT EXISTS token_hash text;
CREATE TABLE IF NOT EXISTS auth.sessions (id uuid);
ALTER TABLE auth.sessions ADD COLUMN IF NOT EXISTS user_id uuid;
CREATE TABLE IF NOT EXISTS auth.mfa_amr_claims (id uuid);

GRANT USAGE ON SCHEMA auth TO postgres, anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA auth TO postgres, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO postgres, anon, authenticated, service_role;

-- storage: the tables and path helpers storage-api creates ---------------------

CREATE SCHEMA IF NOT EXISTS storage;

CREATE TABLE IF NOT EXISTS storage.buckets (
  id text PRIMARY KEY,
  name text NOT NULL,
  owner uuid,
  owner_id text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  public boolean DEFAULT false,
  avif_autodetection boolean DEFAULT false,
  file_size_limit bigint,
  allowed_mime_types text []
);

CREATE TABLE IF NOT EXISTS storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text REFERENCES storage.buckets (id),
  name text,
  owner uuid,
  owner_id text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  last_accessed_at timestamptz DEFAULT now(),
  metadata jsonb,
  user_metadata jsonb,
  version text,
  path_tokens text [] GENERATED ALWAYS AS (string_to_array(name, '/')) STORED
);

ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;

-- The migrations (as postgres) create policies on these tables. The Supabase image allows
-- that through supautils; plain Postgres (backend/local-db) has no supautils, so the
-- stand-ins created above by supabase_admin go to postgres there.
DO $$
BEGIN
  IF current_setting('supautils.privileged_role', true) IS NULL THEN
    IF (SELECT relowner::regrole::text FROM pg_catalog.pg_class WHERE oid = 'storage.buckets'::regclass) = 'supabase_admin' THEN
      ALTER TABLE storage.buckets OWNER TO postgres;
    END IF;
    IF (SELECT relowner::regrole::text FROM pg_catalog.pg_class WHERE oid = 'storage.objects'::regclass) = 'supabase_admin' THEN
      ALTER TABLE storage.objects OWNER TO postgres;
    END IF;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text []
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  _parts text[];
BEGIN
  SELECT string_to_array(name, '/') INTO _parts;
  RETURN _parts[1:array_length(_parts, 1) - 1];
END
$$;

CREATE OR REPLACE FUNCTION storage.filename(name text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  _parts text[];
BEGIN
  SELECT string_to_array(name, '/') INTO _parts;
  RETURN _parts[array_length(_parts, 1)];
END
$$;

CREATE OR REPLACE FUNCTION storage.extension(name text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  _parts text[];
  _filename text;
BEGIN
  SELECT string_to_array(name, '/') INTO _parts;
  SELECT _parts[array_length(_parts, 1)] INTO _filename;
  RETURN reverse(split_part(reverse(_filename), '.', 1));
END
$$;

GRANT USAGE ON SCHEMA storage TO postgres, anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA storage TO postgres, anon, authenticated, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA storage TO postgres, anon, authenticated, service_role;

-- auth_cf: the role and the empty schema our GoTrue starts on --------------------
-- The self-host setup runs only this file before GoTrue starts (selfhost-setup.ts
-- setup-db); GoTrue then creates its tables in auth_cf, and the baseline migration
-- finds them. Created as postgres, as the migration that used to do this was:
-- postgres keeps ADMIN on the role, so it can set its password. The baseline
-- creates them too where this file does not run (`supabase start`).
-- Pre-hashed SCRAM-SHA-256 verifier; the plaintext password is not in the
-- repository (self-host replaces it from GOTRUE_DB_PASSWORD).
SET ROLE postgres;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'gotrue_cf') THEN
    CREATE ROLE gotrue_cf WITH LOGIN PASSWORD 'SCRAM-SHA-256$4096:R2M0YsXSa6hTg9xt7j+VDg==$hyN0E9w1eqVdueBTHDwKrbI+3blOyko8NKA+b6mgJ7A=:WpfCXMAEVzzrbzgihLYh/tzb3PzkHAxG1P3WY6Jka9M=';
    GRANT gotrue_cf TO postgres;
    -- GoTrue queries its tables unqualified, like supabase_auth_admin with auth.
    ALTER ROLE gotrue_cf SET search_path = auth_cf;
  END IF;
  IF to_regnamespace('auth_cf') IS NULL THEN
    CREATE SCHEMA auth_cf AUTHORIZATION gotrue_cf;
  END IF;
END
$$;
RESET ROLE;
