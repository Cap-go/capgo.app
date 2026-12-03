import type { DbUser, PsqlRunner } from './local-db'
import { spawnSync } from 'node:child_process'
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { bootstrapAndMigrate, psqlFailure } from './local-db'

/**
 * Entrypoint of the capgo-setup image (selfhost/capgo-setup/Dockerfile), the one-shot job of
 * the self-host stack. Same steps as `bun run db:provision`, without the seed, against URLs
 * instead of a local container: supabase/bootstrap.sql as supabase_admin, then pending
 * migrations as postgres, recorded in supabase_migrations.schema_migrations.
 *
 * It runs twice around GoTrue, which creates its own tables in between:
 *
 *   selfhost-setup.ts setup-db   bootstrap and the migrations up to the one that creates the
 *                                role gotrue_cf and the schema auth_cf, then sets that role's
 *                                password from GOTRUE_DB_PASSWORD (on every run: changing the
 *                                variable rotates the password)
 *   (GoTrue starts as gotrue_cf with DB_NAMESPACE=auth_cf and creates its tables)
 *   selfhost-setup.ts            every other migration, including the auth_cf cutover, which
 *                                then finds GoTrue's tables
 *
 * Both are safe to run again: a later run applies only migrations added since.
 *
 *   DATABASE_URL        postgresql://postgres:<password>@<host>:5432/postgres
 *   SUPABASE_ADMIN_URL  postgresql://supabase_admin:<password>@<host>:5432/postgres
 *   GOTRUE_DB_PASSWORD  password GoTrue connects with as gotrue_cf (setup-db only)
 *
 * Two URLs, not one URL plus SET ROLE: migrationsScript runs DISCARD ALL between migrations,
 * which would reset the role.
 */

export type SetupUrls = Record<DbUser, string>
export type SetupPhase = 'setup-db' | 'migrate'

/** Creates the role gotrue_cf and the schema auth_cf: the last migration GoTrue needs to start. */
export const GOTRUE_ROLE_MIGRATION = '20261110143436'

const URL_HINT = 'postgresql://<user>:<password>@<host>:<port>/<database>'
const SCRAM_ITERATIONS = 4096
const USAGE = 'Usage: selfhost-setup.ts [setup-db]'

function requireUrl(env: Readonly<Record<string, string | undefined>>, name: string): string {
  const value = env[name]?.trim()
  if (!value)
    throw new Error(`${name} is not set (${URL_HINT})`)
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    // Never echo the value: it holds the password.
    throw new Error(`${name} is not a valid URL (${URL_HINT})`)
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:')
    throw new Error(`${name} must start with postgresql:// (${URL_HINT})`)
  return value
}

export function readSetupUrls(env: Readonly<Record<string, string | undefined>>): SetupUrls {
  return {
    postgres: requireUrl(env, 'DATABASE_URL'),
    supabase_admin: requireUrl(env, 'SUPABASE_ADMIN_URL'),
  }
}

export function readPhase(args: readonly string[]): SetupPhase {
  if (args.length === 0)
    return 'migrate'
  if (args.length === 1 && args[0] === 'setup-db')
    return 'setup-db'
  throw new Error(USAGE)
}

/**
 * The SCRAM-SHA-256 verifier Postgres stores for `password` (RFC 5803, what psql's \password
 * sends): the server gets this, never the password itself.
 */
export function scramSha256Verifier(password: string, salt: Uint8Array = randomBytes(16)): string {
  // No SASLprep here: goTruePasswordSql only accepts printable ASCII, which SASLprep leaves as is.
  const salted = pbkdf2Sync(password, salt, SCRAM_ITERATIONS, 32, 'sha256')
  const clientKey = createHmac('sha256', salted).update('Client Key').digest()
  const storedKey = createHash('sha256').update(clientKey).digest('base64')
  const serverKey = createHmac('sha256', salted).update('Server Key').digest('base64')
  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${Buffer.from(salt).toString('base64')}$${storedKey}:${serverKey}`
}

/** The statement that gives gotrue_cf its password. The verifier is base64, `$` and `:` only. */
export function goTruePasswordSql(env: Readonly<Record<string, string | undefined>>): string {
  const password = env.GOTRUE_DB_PASSWORD
  if (!password)
    throw new Error('GOTRUE_DB_PASSWORD is not set (the password GoTrue connects with as gotrue_cf)')
  // Clients prepare other characters (SASLprep) before they log in; this job does not.
  if (!/^[\x20-\x7E]+$/.test(password))
    throw new Error('GOTRUE_DB_PASSWORD must use printable ASCII characters only')
  return `ALTER ROLE gotrue_cf WITH LOGIN PASSWORD '${scramSha256Verifier(password)}';\n`
}

function urlRunner(urls: SetupUrls): PsqlRunner {
  return (user, sql, label, psqlArgs) => {
    const res = spawnSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', urls[user], ...psqlArgs, '-f', '-'], {
      input: sql,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    })
    if (res.error)
      throw new Error(`${label}: could not run psql: ${res.error.message}`)
    if (res.status !== 0)
      throw new Error(psqlFailure(label, res.stdout || '', res.stderr || ''))
    return res.stdout || ''
  }
}

function main(): number {
  try {
    const phase = readPhase(process.argv.slice(2))
    const urls = readSetupUrls(process.env)
    // Read before touching the database: a missing password must not leave phase 1 half done.
    const passwordSql = phase === 'setup-db' ? goTruePasswordSql(process.env) : null
    const run = urlRunner(urls)
    const supabaseDir = fileURLToPath(new URL('../supabase', import.meta.url))
    const { applied, total } = bootstrapAndMigrate(run, supabaseDir, phase === 'setup-db' ? GOTRUE_ROLE_MIGRATION : undefined)
    console.log(`Migrations: ${applied} applied, ${total - applied} already there.`)
    if (passwordSql !== null) {
      try {
        run('postgres', passwordSql, 'gotrue_cf password', [])
      }
      catch {
        // psql's error quotes the statement: keep the verifier out of the logs too.
        throw new Error('Could not set the password of the role gotrue_cf (ALTER ROLE failed as postgres).')
      }
      console.log('Role gotrue_cf: password set.')
    }
    return 0
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (import.meta.main)
  process.exit(main())
