-- Extensions required by a pg_dump schema clone (pg_cron stays on the primary postgres DB only).
-- The local database is plain Postgres 18 (supabase/local-db): only the extensions the
-- migrations create there, plus plpgsql_check for `db:lint`.

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS moddatetime WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS plpgsql_check WITH SCHEMA extensions;

-- pgmq is plain SQL since 20261126151718_pgmq_plain_sql: the dump carries its
-- types, functions and tables, so only the schema is created here.
CREATE SCHEMA IF NOT EXISTS pgmq;
