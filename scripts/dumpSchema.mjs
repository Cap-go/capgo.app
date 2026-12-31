import { execFile as execFileCb } from 'node:child_process'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import util from 'node:util'
import { LOCAL_DB_HINT, resolveSchemaDbUrl } from './schema-db.mjs'

const execFile = util.promisify(execFileCb)

// backend/schemas/prod.sql, dumped by pg_dump in Docker instead of `supabase db dump`. Production
// runs Postgres 18, and pg_dump refuses servers newer than itself, so the image is pinned to 18.
export const PG_DUMP_IMAGE = 'postgres:18'
export const SCHEMA_FILE = 'backend/schemas/prod.sql'

// The postgres image ships no CA roots, so libpq can't verify a server certificate inside it
// (`root.crt does not exist`; `sslrootcert=system` finds nothing either). The host's Debian/Ubuntu
// bundle (the GitHub runner has one) is mounted read-only and given to libpq as PGSSLROOTCERT.
// A `sslrootcert` in the URL still takes precedence over the environment variable.
export const HOST_CA_BUNDLE = '/etc/ssl/certs/ca-certificates.crt'
export const CONTAINER_CA_BUNDLE = '/etc/ssl/certs/ca-certificates.crt'

/** @returns {string | undefined} */
export function findHostCaBundle() {
  return existsSync(HOST_CA_BUNDLE) ? HOST_CA_BUNDLE : undefined
}

// Same output as `supabase db dump` (Supabase CLI v2.109.1, apps/cli-go/pkg/migration/dump.go
// InternalSchemas and pkg/migration/scripts/dump_schema.sh): the same schemas are excluded and the
// same lines rewritten, so prod.sql keeps its format.
export const EXCLUDED_SCHEMAS = [
  'information_schema',
  'pg_*',
  // Created by the supabase/postgres image
  '_analytics',
  '_realtime',
  '_supavisor',
  'auth',
  'etl',
  'extensions',
  'pgbouncer',
  'realtime',
  'storage',
  'supabase_functions',
  'supabase_migrations',
  // Owned by extensions
  'cron',
  'dbdev',
  'graphql',
  'graphql_public',
  'net',
  'pgmq',
  'pgsodium',
  'pgsodium_masks',
  'pgtle',
  'repack',
  'tiger',
  'tiger_data',
  'timescaledb_*',
  '_timescaledb_*',
  'topology',
  'vault',
].join('|')

// Runs inside the container. The URL (without its password) and the schema list come from the
// environment; the password reaches pg_dump only as PGPASSWORD, so no process argv holds it.
// The final sed drops comments, as `supabase db dump` does.
export const DUMP_SCRIPT = `set -euo pipefail
pg_dump \\
    --dbname "$DUMP_DB_URL" \\
    --schema-only \\
    --quote-all-identifier \\
    --role "postgres" \\
    --exclude-schema "$EXCLUDED_SCHEMAS" \\
| sed -E 's/^\\\\(un)?restrict .*$/-- &/' \\
| sed -E 's/^CREATE SCHEMA "/CREATE SCHEMA IF NOT EXISTS "/' \\
| sed -E 's/^CREATE TABLE "/CREATE TABLE IF NOT EXISTS "/' \\
| sed -E 's/^CREATE SEQUENCE "/CREATE SEQUENCE IF NOT EXISTS "/' \\
| sed -E 's/^CREATE VIEW "/CREATE OR REPLACE VIEW "/' \\
| sed -E 's/^CREATE FUNCTION "/CREATE OR REPLACE FUNCTION "/' \\
| sed -E 's/^CREATE TRIGGER "/CREATE OR REPLACE TRIGGER "/' \\
| sed -E 's/^CREATE PUBLICATION "supabase_realtime/-- &/' \\
| sed -E 's/^CREATE EVENT TRIGGER /-- &/' \\
| sed -E 's/^         WHEN TAG IN /-- &/' \\
| sed -E 's/^   EXECUTE FUNCTION /-- &/' \\
| sed -E 's/^ALTER EVENT TRIGGER /-- &/' \\
| sed -E 's/^ALTER PUBLICATION "supabase_realtime_/-- &/' \\
| sed -E 's/^ALTER FOREIGN DATA WRAPPER (.+) OWNER TO /-- &/' \\
| sed -E 's/^ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin"/-- &/' \\
| sed -E 's/^GRANT ALL ON FOREIGN DATA WRAPPER (.+) TO "postgres" WITH GRANT OPTION/-- &/' \\
| sed -E "s/^GRANT (.+) ON (.+) \\"($EXCLUDED_SCHEMAS)\\"/-- &/" \\
| sed -E "s/^REVOKE (.+) ON (.+) \\"($EXCLUDED_SCHEMAS)\\"/-- &/" \\
| sed -E 's/^(CREATE EXTENSION IF NOT EXISTS "pg_tle").+/\\1;/' \\
| sed -E 's/^(CREATE EXTENSION IF NOT EXISTS "pgsodium").+/\\1;/' \\
| sed -E 's/^(CREATE EXTENSION IF NOT EXISTS "pgmq").+/\\1;/' \\
| sed -E 's/^COMMENT ON EXTENSION (.+)/-- &/' \\
| sed -E 's/^CREATE POLICY "cron_job_/-- &/' \\
| sed -E 's/^ALTER TABLE "cron"/-- &/' \\
| sed -E 's/^SET transaction_timeout = 0;/-- &/' \\
| sed -E '/^--/d'
`

/**
 * @param {string} databaseUrl
 * @param {string} [caBundle] host path of a PEM CA bundle for verifying the server certificate
 * @returns {{ file: string, args: string[], options: import('node:child_process').ExecFileOptions }}
 */
export function getPgDumpCommand(databaseUrl, caBundle) {
  const url = new URL(databaseUrl)
  // libpq takes the password from the userinfo or a `password` query parameter; the last query value
  // wins. The query is handled as raw text: URLSearchParams would read `+` as a space and re-encode
  // the other options.
  const pairs = url.search.slice(1).split('&')
  const isPassword = (/** @type {string} */ pair) => pair.startsWith('password=')
  const queryPassword = pairs.findLast(isPassword)?.slice('password='.length)
  const password = decodeURIComponent(queryPassword ?? url.password)
  url.password = ''
  if (queryPassword !== undefined)
    url.search = pairs.filter(pair => !isPassword(pair)).join('&')
  const caArgs = caBundle
    ? ['-v', `${caBundle}:${CONTAINER_CA_BUNDLE}:ro`, '-e', `PGSSLROOTCERT=${CONTAINER_CA_BUNDLE}`]
    : []
  return {
    file: 'docker',
    args: [
      'run',
      '--rm',
      '--network',
      'host',
      '-e',
      'DUMP_DB_URL',
      '-e',
      'PGPASSWORD',
      '-e',
      `EXCLUDED_SCHEMAS=${EXCLUDED_SCHEMAS}`,
      ...caArgs,
      PG_DUMP_IMAGE,
      'bash',
      '-c',
      DUMP_SCRIPT,
    ],
    options: { env: { ...process.env, DUMP_DB_URL: url.href, PGPASSWORD: password }, maxBuffer: 64 * 1024 * 1024 },
  }
}

/**
 * A concurrent build can be absent from pg_dump until it commits. Keep only
 * the reviewed declaration from main, never replace a live same-name index.
 * @param {string} dump
 * @param {string} tracked
 */
export function keepUploadIndex(dump, tracked) {
  if (dump.includes('"idx_app_versions_unfinished_upload"'))
    return dump

  const declaration = tracked.match(/^CREATE INDEX "idx_app_versions_unfinished_upload" ON "public"\."app_versions" [^;\n]+;$/m)?.[0]
  if (!declaration)
    return dump

  const indexes = dump.match(/^CREATE INDEX "idx_app_versions_[^"\n]+" ON "public"\."app_versions" [^\n]+;$/gm)
  const last = indexes?.findLast(line => line < declaration) ?? indexes?.at(-1)
  if (!last)
    return dump

  console.warn('Upload index absent from dump. Keeping its tracked declaration pending concurrent maintenance.')
  return dump.replace(last, () => `${last}\n\n\n\n${declaration}`)
}

/**
 * @typedef {object} SchemaDumpDependencies
 * @property {string} [trackedSchema]
 * @property {(file: string, args: string[], options?: import('node:child_process').ExecFileOptions) => Promise<{ stdout: string, stderr: string }>} [execute]
 * @property {() => Promise<{ url: string, local: boolean }>} [resolveDatabase]
 * @property {(file: string, contents: string) => Promise<void>} [write]
 * @property {() => string | undefined} [findCaBundle]
 */

/**
 * Writes prod.sql only after pg_dump succeeds, so a failed dump never leaves a truncated file.
 * @param {SchemaDumpDependencies} [dependencies]
 */
export async function dumpSchema(dependencies = {}) {
  const { execute = execFile, resolveDatabase = resolveSchemaDbUrl, write = writeFile, findCaBundle = findHostCaBundle } = dependencies
  const { url, local } = await resolveDatabase()
  const { file, args, options } = getPgDumpCommand(url, findCaBundle())
  const { stdout, stderr } = await execute(file, args, options)
  if (!stdout.trim())
    throw new Error(`pg_dump produced no output${stderr ? `: ${stderr}` : ''}${local ? `\n${LOCAL_DB_HINT}` : ''}`)
  await write(SCHEMA_FILE, dependencies.trackedSchema ? keepUploadIndex(stdout, dependencies.trackedSchema) : stdout)
  if (stderr)
    console.error(stderr)
  console.log(`Schema dumped to ${SCHEMA_FILE} ✅`)
}

if (import.meta.main) {
  const trackedSchema = process.argv.includes('--keep-upload-index')
    ? (await execFile('git', ['show', `HEAD:${SCHEMA_FILE}`], { maxBuffer: 64 * 1024 * 1024 })).stdout
    : undefined
  await dumpSchema({ trackedSchema })
}
