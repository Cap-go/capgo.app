import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { getSupabaseWorktreeConfig } from './supabase-worktree-config'

/**
 * Local Postgres without the Supabase stack: the database only.
 *
 *   bun run db:up         start this worktree's Postgres container
 *   bun run db:up -- --auth  also start our GoTrue and its /auth/v1 gateway (before db:provision)
 *   bun run db:provision  bootstrap, apply pending migrations, seed a fresh database
 *   bun run db:test       run the pgTAP tests in backend/tests
 *   bun run db:url        print the connection URL
 *   bun run db:env        print the test/Worker environment (scripts/local-stack-env.ts)
 *   bun run db:with-env -- <command...>  run a command with that environment
 *   bun run db:down       stop the containers and delete their data
 *
 * No Supabase CLI: psql runs inside the container.
 */

// Not used by backend/config.toml. Worktree offsets are multiples of 10, so it never
// lands on another worktree's Supabase ports either.
const BASE_PORT = 54328
// The /auth/v1 gateway: the next port (54329 is the Supabase pooler's default, disabled in config.toml).
const AUTH_PORT_OFFSET = 1
const SUPABASE_DB_BASE_PORT = 54322
const MIGRATION_FILE = /^(\d+)_(\w+)\.sql$/
const SEED_PATH = 'backend/seed.sql'
const APPLYING = 'Applying'

export interface LocalDbConfig {
  repoRoot: string
  project: string
  port: number
  authPort: number
}

export interface MigrationFile {
  file: string
  version: string
  name: string
}

export function getLocalDbConfig(cwd: string = process.cwd()): LocalDbConfig {
  const cfg = getSupabaseWorktreeConfig(cwd)
  const offset = cfg.ports.db - SUPABASE_DB_BASE_PORT
  const port = BASE_PORT + offset
  return { repoRoot: cfg.repoRoot, project: `capgo-db-${cfg.worktreeHash}`, port, authPort: port + AUTH_PORT_OFFSET }
}

export function localDbUrl(cfg: LocalDbConfig): string {
  return `postgresql://postgres:postgres@127.0.0.1:${cfg.port}/postgres`
}

/** Migration files in apply order. Names are validated because they are written into SQL. */
export function parseMigrationFiles(fileNames: readonly string[]): MigrationFile[] {
  return fileNames
    .filter(file => file.endsWith('.sql'))
    .map((file) => {
      const match = MIGRATION_FILE.exec(file)
      if (!match)
        throw new Error(`Unexpected migration file name: ${file} (expected <timestamp>_<name>.sql)`)
      return { file, version: match[1], name: match[2] }
    })
    .sort((a, b) => a.version.localeCompare(b.version))
}

export function pendingMigrations(all: readonly MigrationFile[], applied: ReadonlySet<string>): MigrationFile[] {
  return all.filter(migration => !applied.has(migration.version))
}

/**
 * A database migrated before the squash into `*_baseline.sql` still records the old versions,
 * so the baseline looks pending and would run on top of the schema it already has. When the
 * database has the last squashed migration (named in the baseline's header), swap those rows
 * for the baseline: history only, like scripts/repair-prod-migration-squash.sh on prod.
 * Returns the SQL to run, or null when there is nothing to do. Throws when the database
 * stopped before the squash point: the missing migrations no longer exist.
 */
export function squashHistorySql(all: readonly MigrationFile[], applied: ReadonlySet<string>, baselineSql: (file: string) => string): string | null {
  const baseline = all.find(migration => migration.name.endsWith('baseline'))
  const local = new Set(all.map(migration => migration.version))
  const stale = [...applied].filter(version => !local.has(version))
  if (!baseline || applied.has(baseline.version) || stale.length === 0)
    return null
  if (stale.some(version => !/^\d+$/.test(version)))
    throw new Error(`Unexpected version in supabase_migrations.schema_migrations: ${stale.join(', ')}`)
  const through = /every migration up to (\d{14})/.exec(baselineSql(baseline.file))?.[1]
  if (!through || !applied.has(through))
    throw new Error(`This database has migrations from before ${baseline.file} but not ${through ?? 'the last one it squashes'}. Apply the last release before the squash first, or start from a fresh database (bun run db:down && bun run db:up).`)
  return [
    'BEGIN;',
    `INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('${baseline.version}', '${baseline.name}');`,
    `DELETE FROM supabase_migrations.schema_migrations WHERE version IN (${stale.map(version => `'${version}'`).join(', ')});`,
    'COMMIT;',
    '',
  ].join('\n')
}

export interface MigrationToApply extends MigrationFile {
  sql: string
}

/**
 * One psql script for all pending migrations, so they share a single `docker compose exec`.
 * Each migration commits together with its history row; the echo names the file if it fails.
 * DISCARD ALL gives the next migration a clean session (some migrations `SET statement_timeout`).
 */
export function migrationsScript(migrations: readonly MigrationToApply[]): string {
  return migrations.map(migration => [
    `\\echo '${APPLYING} ${migration.file}'`,
    'BEGIN;',
    migration.sql,
    ';',
    `INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('${migration.version}', '${migration.name}');`,
    'COMMIT;',
    'DISCARD ALL;',
    '',
  ].join('\n')).join('\n')
}

/** The seed followed by its history row. seed.sql is not re-runnable, so it runs once per database. */
export function seedWithHistory(sql: string): string {
  const hash = createHash('sha256').update(sql).digest('hex')
  return `${sql}\n;\nINSERT INTO supabase_migrations.seed_files (path, hash) VALUES ('${SEED_PATH}', '${hash}');\n`
}

// Same tables the Supabase CLI keeps, so its tooling reads this history too. Prints one
// `migration:<version>` line per applied migration and `seed:<path>` per applied seed.
export const HISTORY_SQL = `
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text NOT NULL PRIMARY KEY);
ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS statements text[];
ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS name text;
CREATE TABLE IF NOT EXISTS supabase_migrations.seed_files (path text NOT NULL PRIMARY KEY, hash text NOT NULL);
SELECT 'migration:' || version FROM supabase_migrations.schema_migrations
UNION ALL
SELECT 'seed:' || path FROM supabase_migrations.seed_files;
`

export interface TapSummary {
  ok: number
  notOk: number
  planned: number | null
  failure: string | null
}

/**
 * Judges one pgTAP file from its psql output, the way pg_prove (`supabase test db`) does:
 * any `not ok`, a missing or unmet plan, or a SQL error (psql exits non-zero under
 * ON_ERROR_STOP) fails the file.
 */
export function summarizeTap(output: string, exitCode: number): TapSummary {
  const lines = output.split('\n').map(line => line.trim())
  const ok = lines.filter(line => /^ok \d+/.test(line)).length
  const notOk = lines.filter(line => /^not ok \d+/.test(line)).length
  const plan = lines.map(line => /^1\.\.(\d+)$/.exec(line)).find(match => match !== null)
  const planned = plan ? Number(plan[1]) : null
  let failure: string | null = null
  if (exitCode !== 0)
    failure = `psql exited with ${exitCode} (SQL error)`
  else if (notOk > 0)
    failure = `${notOk} not ok`
  else if (planned === null)
    failure = 'no plan'
  else if (planned !== ok + notOk)
    failure = `planned ${planned}, ran ${ok + notOk}`
  return { ok, notOk, planned, failure }
}

export interface History {
  applied: Set<string>
  seeded: boolean
}

export function parseHistory(output: string): History {
  const lines = output.split('\n').map(line => line.trim())
  return {
    applied: new Set(lines.filter(line => line.startsWith('migration:')).map(line => line.slice('migration:'.length))),
    seeded: lines.includes(`seed:${SEED_PATH}`) || lines.includes('seed:supabase/seed.sql'),
  }
}

export type DbUser = 'postgres' | 'supabase_admin'

/** Runs a psql script as `user` and returns stdout. Throws (see psqlFailure) if psql fails. */
export type PsqlRunner = (user: DbUser, sql: string, label: string, psqlArgs: string[]) => string

/** Error message for a failed psql run: the migration being applied (or `label`) and the SQL errors. */
export function psqlFailure(label: string, stdout: string, stderr: string): string {
  const failing = stdout.split('\n').filter(line => line.startsWith(`${APPLYING} `)).pop()
  const errors = stderr.split('\n').filter(line => /ERROR|FATAL|DETAIL|HINT|CONTEXT|LINE \d/.test(line))
  return `${failing ?? label} failed:\n${(errors.length ? errors : [stderr]).slice(0, 15).join('\n')}`
}

export interface MigrateResult {
  history: History
  applied: number
  total: number
}

/**
 * bootstrap.sql as supabase_admin, then every pending migration as postgres.
 * Shared by `db:provision` and the self-host setup image (scripts/selfhost-setup.ts).
 * `migrate: false` stops after bootstrap.sql: the self-host setup applies the migrations once
 * GoTrue has created its tables.
 */
export function bootstrapAndMigrate(run: PsqlRunner, supabaseDir: string, migrate = true): MigrateResult {
  run('supabase_admin', readFileSync(resolve(supabaseDir, 'bootstrap.sql'), 'utf8'), 'bootstrap.sql', ['--single-transaction'])
  const history = parseHistory(run('postgres', HISTORY_SQL, 'migration history', ['--single-transaction', '-A', '-t']))

  const migrations = parseMigrationFiles(readdirSync(resolve(supabaseDir, 'migrations')))
  const squashSql = squashHistorySql(migrations, history.applied, file => readFileSync(resolve(supabaseDir, 'migrations', file), 'utf8'))
  if (squashSql !== null) {
    run('postgres', squashSql, 'migration history after the squash', [])
    const baseline = migrations.find(migration => migration.name.endsWith('baseline'))!
    history.applied = new Set([...history.applied].filter(version => migrations.some(migration => migration.version === version)).concat(baseline.version))
  }
  const pending = pendingMigrations(migrations, history.applied).map(migration => ({
    ...migration,
    sql: readFileSync(resolve(supabaseDir, 'migrations', migration.file), 'utf8'),
  }))
  if (migrate && pending.length > 0)
    run('postgres', migrationsScript(pending), 'migrations', [])
  return { history, applied: migrate ? pending.length : 0, total: migrations.length }
}

function composeEnv(cfg: LocalDbConfig, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, CAPGO_LOCAL_DB_PORT: String(cfg.port), CAPGO_LOCAL_AUTH_PORT: String(cfg.authPort), ...extra }
}

/** GOTRUE_JWT_KEYS for local GoTrue: a fresh ES256 signing key, like production's (never committed). */
export function localSigningKeys(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return JSON.stringify([{ ...privateKey.export({ format: 'jwk' }), kid: randomUUID(), use: 'sig', key_ops: ['sign', 'verify'], alg: 'ES256' }])
}

/** `docker compose` for this worktree's project. `inherit` streams output to the terminal. */
function compose(cfg: LocalDbConfig, args: string[], options: { input?: string, inherit?: boolean, env?: Record<string, string> } = {}) {
  return spawnSync('docker', ['compose', '-p', cfg.project, '-f', resolve(cfg.repoRoot, 'backend/local-db.compose.yml'), ...args], {
    cwd: cfg.repoRoot,
    env: composeEnv(cfg, options.env),
    input: options.input,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: options.inherit ? 'inherit' : [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  })
}

/**
 * Run SQL from stdin inside the container (no host psql, no TLS) and return stdout.
 * `psqlArgs` adds flags such as `--single-transaction` or `-A -t`.
 */
function runPsql(cfg: LocalDbConfig, user: DbUser, sql: string, label: string, psqlArgs: string[]) {
  const res = compose(cfg, ['exec', '-T', 'db', 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-U', user, '-d', 'postgres', ...psqlArgs, '-f', '-'], { input: sql })
  if (res.error)
    throw new Error(`${label}: could not run docker compose: ${res.error.message}`)
  return res
}

function psql(cfg: LocalDbConfig, user: DbUser, sql: string, label: string, psqlArgs: string[]): string {
  const res = runPsql(cfg, user, sql, label, psqlArgs)
  if (res.status !== 0)
    throw new Error(psqlFailure(label, res.stdout || '', res.stderr || ''))
  return res.stdout || ''
}

function isRunning(cfg: LocalDbConfig): boolean {
  const res = compose(cfg, ['ps', '--status', 'running', '-q', 'db'])
  return res.status === 0 && (res.stdout || '').trim().length > 0
}

// GoTrue runs its own migrations on `auth` when it starts, so it has to start before
// db:provision: bootstrap.sql then finds GoTrue's tables instead of creating stand-ins.
function up(cfg: LocalDbConfig, withAuth: boolean): number {
  const res = withAuth
    ? compose(cfg, ['--profile', 'auth', 'up', '-d', '--wait'], { inherit: true, env: { CAPGO_LOCAL_GOTRUE_JWT_KEYS: localSigningKeys() } })
    : compose(cfg, ['up', '-d', '--wait'], { inherit: true })
  if (res.status !== 0)
    return res.status ?? 1
  console.log(`Local Postgres is up: ${localDbUrl(cfg)}`)
  if (withAuth)
    console.log(`GoTrue is up: http://127.0.0.1:${cfg.authPort}/auth/v1`)
  console.log('Next: bun run db:provision')
  return 0
}

function down(cfg: LocalDbConfig): number {
  return compose(cfg, ['--profile', 'auth', 'down', '-v', '--remove-orphans'], { inherit: true }).status ?? 1
}

function provision(cfg: LocalDbConfig): number {
  if (!isRunning(cfg)) {
    console.error('Local Postgres is not running. Start it with `bun run db:up`.')
    return 1
  }
  const run: PsqlRunner = (user, sql, label, psqlArgs) => psql(cfg, user, sql, label, psqlArgs)
  const { history, applied, total } = bootstrapAndMigrate(run, resolve(cfg.repoRoot, 'backend'))
  console.log(`Migrations: ${applied} applied, ${total - applied} already there.`)

  // SELECT * views retain the column list from their creation. Refresh only
  // the local auth stubs after upgrading a previously provisioned database.
  run('postgres', `
    DO $upgrade$
    DECLARE stub text;
    BEGIN
      FOREACH stub IN ARRAY ARRAY['identities', 'sessions', 'one_time_tokens'] LOOP
        IF EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('auth_cf.' || stub) AND relkind = 'v') THEN
          EXECUTE format('CREATE OR REPLACE VIEW auth_cf.%I AS SELECT * FROM auth.%I', stub, stub);
        END IF;
      END LOOP;
    END $upgrade$;
  `, 'refresh local auth views', ['--single-transaction'])

  if (history.seeded) {
    console.log('Seed: already applied (`bun run db:down && bun run db:up` for a fresh database).')
  }
  else {
    psql(cfg, 'postgres', seedWithHistory(readFileSync(resolve(cfg.repoRoot, SEED_PATH), 'utf8')), 'seed.sql', ['--single-transaction'])
    console.log('Seed: applied.')
  }
  console.log(`Ready: ${localDbUrl(cfg)}`)
  return 0
}

// Lines worth showing for a failed file: failed tests, pgTAP diagnostics and SQL errors.
const FAILURE_DETAIL = /^(not ok|#)|ERROR|DETAIL|HINT|CONTEXT|LINE \d/

/**
 * Runs every backend/tests/*.sql file, in name order, inside ONE container
 * shell invocation so we avoid spawning 129 separate `docker compose exec`
 * processes (~22s of pure Docker CLI overhead). Each file still runs in its
 * own `psql` session with identical `summarizeTap` validation.
 */
function test(cfg: LocalDbConfig): number {
  if (!isRunning(cfg)) {
    console.error('Local Postgres is not running. Start it with `bun run db:up && bun run db:provision`.')
    return 1
  }
  psql(cfg, 'postgres', 'CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;', 'pgtap install', [])

  const backendDir = resolve(cfg.repoRoot, 'backend')
  const testsDir = resolve(backendDir, 'tests')
  const migrationsDir = resolve(backendDir, 'migrations')
  const files = readdirSync(testsDir).filter(file => file.endsWith('.sql')).sort()
  const migrationFiles = readdirSync(migrationsDir).filter(file => file.endsWith('.sql')).sort()

  const tar = spawnSync(
    'tar',
    [
      '-cf',
      '-',
      '-C',
      backendDir,
      ...files.map(file => `tests/${file}`),
      ...migrationFiles.map(file => `migrations/${file}`),
    ],
    {
      maxBuffer: 64 * 1024 * 1024,
    },
  )
  if (tar.status !== 0) {
    const stderrText = typeof tar.stderr === 'string' ? tar.stderr : new TextDecoder().decode(tar.stderr ?? new Uint8Array())
    console.error(`Failed to archive backend/tests and backend/migrations: ${stderrText}`)
    return 1
  }

  const markerPrefix = '__CAPGO_PGTAP_FILE__'
  const exitPrefix = '__CAPGO_PGTAP_EXIT__'
  const runnerScript = [
    'set -u',
    'dir=$(mktemp -d)',
    'trap "rm -rf \\"$dir\\"" EXIT',
    'tar -xf - -C "$dir"',
    'for f in $(LC_ALL=C ls "$dir"/tests/*.sql | sort); do',
    '  base=$(basename "$f")',
    `  printf '${markerPrefix}%s\\n' "$base"`,
    '  psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d postgres -A -t -f "$f" 2>&1',
    '  code=$?',
    `  printf '\\n${exitPrefix}%s\\n' "$code"`,
    'done',
  ].join('\n')

  const execRes = spawnSync(
    'docker',
    ['compose', '-p', cfg.project, '-f', resolve(cfg.repoRoot, 'backend/local-db.compose.yml'), 'exec', '-T', 'db', 'sh', '-c', runnerScript],
    {
      cwd: cfg.repoRoot,
      env: composeEnv(cfg),
      input: tar.stdout,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    },
  )
  const combined = `${execRes.stdout ?? ''}\n${execRes.stderr ?? ''}`
  const sections = combined.split(markerPrefix).slice(1)
  if (sections.length !== files.length) {
    console.error(`pgTAP batch runner returned ${sections.length} results for ${files.length} files:\n${combined.slice(-2000)}`)
    return 1
  }

  const failed: string[] = []
  let assertions = 0
  for (const section of sections) {
    const firstNewline = section.indexOf('\n')
    const file = firstNewline >= 0 ? section.slice(0, firstNewline).trim() : section.trim()
    const body = firstNewline >= 0 ? section.slice(firstNewline + 1) : ''
    const exitIdx = body.lastIndexOf(exitPrefix)
    const output = exitIdx >= 0 ? body.slice(0, exitIdx) : body
    // Only the marker's own line: stderr (such as GNU tar warning about macOS tar headers)
    // is appended after the last file's marker.
    const exitCode = exitIdx >= 0 ? Number(body.slice(exitIdx + exitPrefix.length).split('\n')[0].trim()) : 1
    const summary = summarizeTap(output, Number.isFinite(exitCode) ? exitCode : 1)
    assertions += summary.ok
    if (summary.failure === null) {
      console.log(`ok   ${file} (${summary.ok})`)
      continue
    }
    failed.push(file)
    console.log(`FAIL ${file}: ${summary.failure}`)
    const detail = output.split('\n').filter(line => FAILURE_DETAIL.test(line))
    console.log(detail.slice(0, 30).map(line => `     ${line}`).join('\n'))
  }
  console.log(`pgTAP: ${files.length - failed.length}/${files.length} files passed, ${assertions} ok.`)
  if (failed.length > 0)
    console.error(`Failed: ${failed.join(', ')}`)
  return failed.length > 0 ? 1 : 0
}

// Matches the noisy Postgres 17 / plpgsql_check volatility warning class that
// `supabase db lint` (the Supabase stack) previously bypassed by rewriting `--fail-on warning`
// to `--fail-on error` (intentional STABLE/IMMUTABLE helpers calling auth.uid() or
// request-header / text helpers). Keep failing on errors and all other warnings.
const NON_BLOCKING_VOLATILITY_WARNINGS = new Set([
  'routine is marked as STABLE, but expression is VOLATILE',
  'routine is marked as IMMUTABLE, but expression is STABLE',
])

export interface PlpgsqlLintSummary {
  failing: string[]
  nonBlockingWarnings: number
  otherDiagnostics: number
}

export function classifyPlpgsqlCheckDiagnostics(output: string): PlpgsqlLintSummary {
  const rows = output.trim() ? output.trim().split('\n').filter(Boolean) : []
  const failing: string[] = []
  let nonBlockingWarnings = 0
  let otherDiagnostics = 0
  for (const row of rows) {
    const [fn, level, lineno, ...rest] = row.split('\t')
    const message = rest.join('\t').trim()
    if (level === 'error') {
      failing.push(`${fn}:${lineno || '?'} [${level}] ${message}`)
    }
    else if (level === 'warning') {
      if (NON_BLOCKING_VOLATILITY_WARNINGS.has(message))
        nonBlockingWarnings++
      else
        failing.push(`${fn}:${lineno || '?'} [${level}] ${message}`)
    }
    else {
      otherDiagnostics++
    }
  }
  return { failing, nonBlockingWarnings, otherDiagnostics }
}

/**
 * Runs plpgsql_check across every PL/pgSQL function in `public`, matching
 * `supabase db lint -s public` without booting the Supabase stack. Fails on
 * every `error` and every `warning` except the known non-blocking volatility
 * warnings that `supabase db lint` runs previously exempted.
 */
function lint(cfg: LocalDbConfig): number {
  if (!isRunning(cfg)) {
    console.error('Local Postgres is not running. Start it with `bun run db:up && bun run db:provision`.')
    return 1
  }
  const sql = `
    CREATE EXTENSION IF NOT EXISTS plpgsql_check WITH SCHEMA extensions;
    SELECT
      p.oid::regprocedure::text AS fn,
      chk.level AS level,
      COALESCE(chk.lineno::text, '') AS lineno,
      chk.message AS message
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_catalog.pg_language l ON l.oid = p.prolang
    CROSS JOIN LATERAL extensions.plpgsql_check_function_tb(p.oid) AS chk
    WHERE n.nspname = 'public'
      AND l.lanname = 'plpgsql'
      AND p.prokind = 'f'
      AND p.prorettype <> 'pg_catalog.trigger'::regtype
      AND p.prorettype <> 'pg_catalog.event_trigger'::regtype
    ORDER BY fn, lineno;
  `
  const out = psql(cfg, 'postgres', sql, 'db lint', ['-A', '-t', '-F', '\t'])
  const { failing, nonBlockingWarnings, otherDiagnostics } = classifyPlpgsqlCheckDiagnostics(out)
  if (failing.length > 0) {
    console.error(`SQL lint found ${failing.length} error/warning diagnostic(s):`)
    for (const item of failing)
      console.error(`  ${item}`)
    return 1
  }
  console.log(
    `SQL lint passed (0 errors/blocking warnings, ${nonBlockingWarnings} volatility warnings, ${otherDiagnostics} extra diagnostics).`,
  )
  return 0
}

const USAGE = 'Usage: bun scripts/local-db.ts <up [--auth]|provision|test|lint|url|down>'

function main(): number {
  try {
    const cfg = getLocalDbConfig()
    switch (process.argv[2]) {
      case 'up':
        return up(cfg, process.argv.slice(3).includes('--auth'))
      case 'provision':
        return provision(cfg)
      case 'test':
        return test(cfg)
      case 'lint':
        return lint(cfg)
      case 'url':
        console.log(localDbUrl(cfg))
        return 0
      case 'down':
        return down(cfg)
      default:
        console.error(USAGE)
        return 2
    }
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (import.meta.main)
  process.exit(main())
