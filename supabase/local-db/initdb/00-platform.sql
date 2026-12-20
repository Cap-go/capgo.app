-- Runs once, when the container creates its data directory, as the container superuser
-- (POSTGRES_USER=supabase_admin in supabase/local-db.compose.yml).
--
-- It stands in for what the database platform provides before Capgo connects, so that
-- supabase/bootstrap.sql, the migrations and the seed run here unchanged:
--
-- 1. PlanetScale: the role Capgo connects as, `postgres`, is NOT a superuser
--    (planetscale.com/docs/postgres/connecting/roles). pgextwlist (see the Dockerfile)
--    lets it create the extensions the migrations need.
-- 2. The part of the supabase/postgres image's init scripts that Capgo still relies on:
--    the API roles, the `extensions` schema and a minimal `auth` schema
--    (00000000000000-initial-schema.sql and 00000000000001-auth-schema.sql in that image).
--    bootstrap.sql then adds the rest, as it does on the Supabase image.

-- 1. Platform role ---------------------------------------------------------------

CREATE ROLE postgres NOSUPERUSER CREATEDB CREATEROLE INHERIT LOGIN REPLICATION BYPASSRLS PASSWORD 'postgres';
GRANT pg_read_all_data, pg_write_all_data, pg_read_all_settings, pg_read_all_stats, pg_stat_scan_tables,
  pg_monitor, pg_signal_backend, pg_checkpoint, pg_maintain, pg_create_subscription TO postgres;
ALTER DATABASE postgres OWNER TO postgres;
-- Tests and fixtures load rows with triggers off (supabase/tests/94_*, tests/rbac-permissions,
-- tests/delta-storage-v2). The Supabase image allowed it through supautils.
GRANT SET ON PARAMETER session_replication_role TO postgres;
GRANT ALL ON SCHEMA public TO postgres;
ALTER SCHEMA public OWNER TO postgres;

-- 2. Supabase roles and schemas ------------------------------------------------------

CREATE ROLE anon NOLOGIN NOINHERIT;
CREATE ROLE authenticated NOLOGIN NOINHERIT;
CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;
-- GoTrue (`bun run db:up -- --auth`) connects as supabase_auth_admin and keeps its tables in `auth`.
CREATE ROLE supabase_auth_admin LOGIN NOINHERIT CREATEROLE PASSWORD 'postgres';
CREATE ROLE supabase_read_only_user LOGIN BYPASSRLS;
ALTER ROLE supabase_read_only_user SET default_transaction_read_only = on;
GRANT pg_read_all_data TO supabase_read_only_user;
CREATE ROLE supabase_etl_admin LOGIN REPLICATION BYPASSRLS;
GRANT pg_read_all_data TO supabase_etl_admin;

-- Since Postgres 16, CREATEROLE alone gives no SET or INHERIT on other roles: migrations
-- and tests switch to these roles (SET ROLE, set_config('role', ...)) and own objects as them.
GRANT anon, authenticated, service_role, authenticator, supabase_auth_admin TO postgres WITH ADMIN TRUE, INHERIT TRUE, SET TRUE;

ALTER ROLE anon SET statement_timeout = '3s';
ALTER ROLE authenticated SET statement_timeout = '8s';
ALTER ROLE postgres SET search_path = "$user", public, extensions;
ALTER ROLE supabase_admin SET search_path = public, extensions;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO postgres, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres, anon, authenticated, service_role;

CREATE SCHEMA extensions AUTHORIZATION postgres;
GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
CREATE EXTENSION "uuid-ossp" WITH SCHEMA extensions;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;

-- Minimal auth schema, as the Supabase image creates it (GoTrue's first migrations).
CREATE SCHEMA auth AUTHORIZATION supabase_admin;
CREATE TABLE auth.users (
  instance_id uuid NULL,
  id uuid NOT NULL UNIQUE,
  aud varchar(255) NULL,
  "role" varchar(255) NULL,
  email varchar(255) NULL UNIQUE,
  encrypted_password varchar(255) NULL,
  confirmed_at timestamptz NULL,
  invited_at timestamptz NULL,
  confirmation_token varchar(255) NULL,
  confirmation_sent_at timestamptz NULL,
  recovery_token varchar(255) NULL,
  recovery_sent_at timestamptz NULL,
  email_change_token varchar(255) NULL,
  email_change varchar(255) NULL,
  email_change_sent_at timestamptz NULL,
  last_sign_in_at timestamptz NULL,
  raw_app_meta_data jsonb NULL,
  raw_user_meta_data jsonb NULL,
  is_super_admin bool NULL,
  created_at timestamptz NULL,
  updated_at timestamptz NULL,
  CONSTRAINT users_pkey PRIMARY KEY (id)
);
CREATE INDEX users_instance_id_email_idx ON auth.users USING btree (instance_id, email);
CREATE INDEX users_instance_id_idx ON auth.users USING btree (instance_id);
CREATE TABLE auth.refresh_tokens (
  instance_id uuid NULL,
  id bigserial NOT NULL,
  "token" varchar(255) NULL,
  user_id varchar(255) NULL,
  revoked bool NULL,
  created_at timestamptz NULL,
  updated_at timestamptz NULL,
  CONSTRAINT refresh_tokens_pkey PRIMARY KEY (id)
);
CREATE TABLE auth.instances (
  id uuid NOT NULL,
  uuid uuid NULL,
  raw_base_config text NULL,
  created_at timestamptz NULL,
  updated_at timestamptz NULL,
  CONSTRAINT instances_pkey PRIMARY KEY (id)
);
CREATE TABLE auth.audit_log_entries (
  instance_id uuid NULL,
  id uuid NOT NULL,
  payload json NULL,
  created_at timestamptz NULL,
  CONSTRAINT audit_log_entries_pkey PRIMARY KEY (id)
);
CREATE TABLE auth.schema_migrations (
  "version" varchar(255) NOT NULL,
  CONSTRAINT schema_migrations_pkey PRIMARY KEY ("version")
);
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT ALL ON SCHEMA auth TO supabase_auth_admin;
GRANT ALL ON ALL TABLES IN SCHEMA auth TO supabase_auth_admin;
GRANT ALL ON ALL SEQUENCES IN SCHEMA auth TO supabase_auth_admin;
ALTER ROLE supabase_auth_admin SET search_path = auth;
ALTER TABLE auth.users OWNER TO supabase_auth_admin;
ALTER TABLE auth.refresh_tokens OWNER TO supabase_auth_admin;
ALTER TABLE auth.audit_log_entries OWNER TO supabase_auth_admin;
ALTER TABLE auth.instances OWNER TO supabase_auth_admin;
ALTER TABLE auth.schema_migrations OWNER TO supabase_auth_admin;
-- The Supabase image grants postgres the auth tables too (migration
-- 20211115181400_update-auth-permissions.sql).
GRANT ALL ON SCHEMA auth TO postgres;
GRANT ALL ON ALL TABLES IN SCHEMA auth TO postgres;
GRANT ALL ON ALL SEQUENCES IN SCHEMA auth TO postgres;
