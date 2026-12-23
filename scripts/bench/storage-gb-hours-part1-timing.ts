/**
 * Tinbase timing for 20261117152120, the storage GB-hours migration applied in prod.
 * Seeds ~1.3% of prod row counts plus minimal live app_versions rows so
 * backfill_missing_storage_lifetimes has representative work. Timing excludes
 * that backfill until app_versions rows are seeded (see seed_app_versions).
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import process from 'node:process'
import { Database, createPgliteEngine } from 'tinbase'

const BENCH_USER = '00000000-0000-4000-8000-000000000002'
const BENCH_ORG = '00000000-0000-4000-8000-000000000001'
const MIGRATION_TS = 20261117152120
const PRE_SQUASH_REF = 'e0df352f946b4339a1e6cf5e574de9fc411f926c^'
const TARGET_MIGRATION_PREFIX = '20261117152120_storage_gb_hours_billing'

const PROD = {
  daily_storage_hourly: 392_876,
  version_meta: 773_642,
} as const

const SCALE = 0.013
const SEED_DSH = Math.max(1, Math.round(PROD.daily_storage_hourly * SCALE))
const SEED_VM = Math.max(1, Math.round(PROD.version_meta * SCALE))
const SEED_LIVE_VERSIONS = Math.min(200, SEED_VM)

interface MigrationFile {
  name: string
  sql: string
}

function loadFromDir(dir: string): MigrationFile[] {
  return readdirSync(dir)
    .filter(entry => entry.endsWith('.sql'))
    .sort()
    .map(entry => ({ name: entry.replace(/\.sql$/, ''), sql: readFileSync(join(dir, entry), 'utf8') }))
}

function loadFromPreSquashRef(): MigrationFile[] {
  try {
    const entries = execFileSync(
      'git',
      ['ls-tree', '--name-only', PRE_SQUASH_REF, 'supabase/migrations/'],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    )
      .split('\n')
      .filter(entry => entry.endsWith('.sql'))
      .sort()
      .filter((entry) => {
        const ts = Number(basename(entry).match(/^(\d+)/)?.[1] ?? 0)
        return ts > 0 && ts <= MIGRATION_TS
      })
    return entries.map(entry => ({
      name: basename(entry).replace(/\.sql$/, ''),
      sql: execFileSync('git', ['show', `${PRE_SQUASH_REF}:${entry}`], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      }),
    }))
  }
  catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(
      `Target migration ${TARGET_MIGRATION_PREFIX} was squashed in e0df352f946b4339a1e6cf5e574de9fc411f926c; `
      + `provide full git history or set MIGRATIONS_DIR to a pre-squash migrations tree. (${detail})`,
    )
  }
}

const migrationsDir = process.env.MIGRATIONS_DIR || join(process.cwd(), 'backend', 'migrations')
let migrations = loadFromDir(migrationsDir)
if (!migrations.some(m => m.name.startsWith(TARGET_MIGRATION_PREFIX)))
  migrations = loadFromPreSquashRef()

const migration = migrations.find(m => m.name.startsWith(TARGET_MIGRATION_PREFIX))
if (!migration)
  throw new Error(`Target migration ${TARGET_MIGRATION_PREFIX} not found in ${migrationsDir} or ${PRE_SQUASH_REF}`)
const prior = migrations.filter((m) => {
  const ts = Number(m.name.match(/^(\d+)/)?.[1] ?? 0)
  return ts > 0 && ts < MIGRATION_TS
})
if (prior.length === 0)
  throw new Error(`No migrations prior to ${MIGRATION_TS} found in ${migrationsDir} or ${PRE_SQUASH_REF}`)

const database = await Database.create(await createPgliteEngine())

try {
  await database.runMigrations(prior)

  await database.query(`
    INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_user_meta_data)
    VALUES (
      '${BENCH_USER}'::uuid,
      'bench-storage-gb-hours@example.com',
      'not-a-real-hash',
      NOW(), NOW(), NOW(),
      '{}'::jsonb
    )
    ON CONFLICT (id) DO NOTHING
  `)

  await database.query(`
    INSERT INTO public.users (id, email)
    VALUES ('${BENCH_USER}'::uuid, 'bench-storage-gb-hours@example.com')
    ON CONFLICT (id) DO NOTHING
  `)

  await database.query(`
    ALTER TABLE public.orgs DISABLE TRIGGER generate_org_user_stripe_info_on_org_create
  `)
  await database.query(`
    INSERT INTO public.orgs (id, created_by, name, management_email, customer_id)
    VALUES (
      '${BENCH_ORG}'::uuid,
      '${BENCH_USER}'::uuid,
      'Bench org',
      'bench-storage-gb-hours@example.com',
      NULL
    )
    ON CONFLICT (id) DO NOTHING
  `)
  await database.query(`
    ALTER TABLE public.orgs ENABLE TRIGGER generate_org_user_stripe_info_on_org_create
  `)

  await database.query(`
    INSERT INTO public.apps (app_id, owner_org, name, icon_url, created_at)
  SELECT
      'com.bench.storage.' || gs::text,
      '${BENCH_ORG}'::uuid,
      'bench',
      'bench.png',
      now()
    FROM generate_series(1, 50) gs
    ON CONFLICT DO NOTHING
  `)

  await database.query(`
    ALTER TABLE public.daily_storage_hourly
    DROP CONSTRAINT IF EXISTS daily_storage_hourly_app_id_fkey
  `)

  await database.query(`
    INSERT INTO public.daily_storage_hourly (app_id, owner_org, date, storage_byte_hours, updated_at)
    SELECT
      'com.bench.dsh.' || gs::text,
      '${BENCH_ORG}'::uuid,
      '2026-01-01'::date + (gs % 28),
      gs::double precision,
      now()
    FROM generate_series(1, ${SEED_DSH}) gs
    ON CONFLICT DO NOTHING
  `)

  await database.query(`
    INSERT INTO public.version_meta (timestamp, app_id, version_id, size)
    SELECT
      '2026-01-01'::timestamp + (gs || ' seconds')::interval,
      'com.bench.vm.' || (gs % 5000)::text,
      gs::bigint,
      1024
    FROM generate_series(1, ${SEED_VM}) gs
    ON CONFLICT DO NOTHING
  `)

  await database.query(`
    INSERT INTO public.app_versions (id, app_id, owner_org, name, deleted, created_at, updated_at)
    SELECT
      9_000_000_000 + gs,
      'com.bench.storage.' || ((gs % 50) + 1)::text,
      '${BENCH_ORG}'::uuid,
      gs::text,
      gs % 5 = 0,
      now(),
      now()
    FROM generate_series(1, ${SEED_LIVE_VERSIONS}) gs
    ON CONFLICT DO NOTHING
  `)

  await database.query(`
    INSERT INTO public.app_versions_meta (id, app_id, owner_org, checksum, size, created_at, updated_at)
    SELECT
      9_000_000_000 + gs,
      'com.bench.storage.' || ((gs % 50) + 1)::text,
      '${BENCH_ORG}'::uuid,
      'bench-checksum-' || gs::text,
      4096,
      now(),
      now()
    FROM generate_series(1, ${SEED_LIVE_VERSIONS}) gs
    WHERE (gs % 5) <> 0
    ON CONFLICT DO NOTHING
  `)

  const t0 = performance.now()
  await database.runMigrations([migration])
  const seconds = (performance.now() - t0) / 1000
  const extrapolatedSeconds = seconds * (PROD.daily_storage_hourly / SEED_DSH)

  console.log(JSON.stringify({
    seed_daily_storage_hourly: SEED_DSH,
    seed_version_meta: SEED_VM,
    seed_app_versions: SEED_LIVE_VERSIONS,
    migration: '20261117152120_storage_gb_hours_billing.sql',
    note: 'Migration as applied in prod (no atomic lock wrapper).',
    seconds_tinbase: Number(seconds.toFixed(2)),
    extrapolated_seconds_at_prod_dsh_rows: Number(extrapolatedSeconds.toFixed(0)),
    prod_row_estimates: PROD,
  }))
}
finally {
  await database.close()
}