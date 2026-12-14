import type { createPgliteEngine, MigrationFile } from 'tinbase'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { PGlite } from '@electric-sql/pglite'
import { citext } from '@electric-sql/pglite/contrib/citext'
import { fuzzystrmatch } from '@electric-sql/pglite/contrib/fuzzystrmatch'
import { hstore } from '@electric-sql/pglite/contrib/hstore'
import { ltree } from '@electric-sql/pglite/contrib/ltree'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'
import { Database } from 'tinbase'
import { loadSupabaseProject } from 'tinbase/node'

type PgliteDbEngine = Awaited<ReturnType<typeof createPgliteEngine>>

// Earliest historical migration cutoff exercised by migration regression tests.
// Caching a base snapshot just before it lets full-schema and historical-cutoff
// tests all start from the same ~250-migration snapshot instead of replaying
// every migration from scratch in each test file.
const SHARED_BASE_CUTOFF = '20261130151526'
const SNAPSHOT_DIR = join(process.env.CAPGO_PGLITE_CACHE_DIR || join(tmpdir(), 'capgo-pglite-snapshots'))
const PGLITE_EXTENSIONS = { uuid_ossp, pgcrypto, citext, pg_trgm, ltree, hstore, fuzzystrmatch }

function wrapPglite(pg: PGlite): PgliteDbEngine {
  return {
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
      const res = await pg.query<T>(sql, params)
      return { rows: res.rows, affectedRows: res.affectedRows ?? 0 }
    },
    async exec(sql: string) {
      await pg.exec(sql)
    },
    transaction(fn) {
      return pg.transaction(async tx => fn({
        async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
          const res = await tx.query<T>(sql, params)
          return { rows: res.rows, affectedRows: res.affectedRows ?? 0 }
        },
        async exec(sql: string) {
          await tx.exec(sql)
        },
      }))
    },
    async listen(channel, cb) {
      return pg.listen(channel, cb)
    },
    close: () => pg.close(),
  }
}

function attachRestoredDatabase(pg: PGlite): Database {
  // Database.create() re-runs tinbase's BOOTSTRAP_SQL (re-granting public table privileges);
  // restored snapshots already contain bootstrap + migrations, so construct directly.
  return Reflect.construct(Database, [wrapPglite(pg)]) as Database
}

function hashMigrations(migrations: readonly MigrationFile[]): string {
  const hash = createHash('sha256')
  hash.update('pglite-snapshot-v1\n')
  for (const migration of migrations) {
    hash.update(migration.name)
    hash.update('\0')
    hash.update(migration.sql)
    hash.update('\0')
  }
  return hash.digest('hex').slice(0, 24)
}

async function openPgliteFromTar(tarPath: string): Promise<PGlite> {
  const bytes = readFileSync(tarPath)
  const pg = new PGlite({
    loadDataDir: new Blob([bytes]),
    extensions: PGLITE_EXTENSIONS,
  })
  await pg.waitReady
  return pg
}

async function ensureSnapshot(migrations: readonly MigrationFile[], baseSnapshotPath?: string, baseMigrationsCount = 0): Promise<string> {
  mkdirSync(SNAPSHOT_DIR, { recursive: true })
  const key = hashMigrations(migrations)
  const snapshotPath = join(SNAPSHOT_DIR, `migrations-${key}.tar`)
  if (existsSync(snapshotPath))
    return snapshotPath

  const lockPath = `${snapshotPath}.lock`
  const deadline = Date.now() + 180_000
  let ownsLock = false

  while (!existsSync(snapshotPath) && Date.now() < deadline) {
    try {
      writeFileSync(lockPath, `${process.pid}\n`, { flag: 'wx' })
      ownsLock = true
      break
    }
    catch {
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 180_000)
          unlinkSync(lockPath)
      }
      catch {
        // Lock was released concurrently.
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }

  if (existsSync(snapshotPath)) {
    if (ownsLock)
      rmSync(lockPath, { force: true })
    return snapshotPath
  }

  if (!ownsLock)
    throw new Error(`Timed out waiting for PGlite migration snapshot ${snapshotPath}`)

  const tmpPath = `${snapshotPath}.${process.pid}.${Date.now()}.tmp`
  try {
    const pg = baseSnapshotPath
      ? await openPgliteFromTar(baseSnapshotPath)
      : new PGlite({ extensions: PGLITE_EXTENSIONS })
    await pg.waitReady
    try {
      const database = baseSnapshotPath
        ? attachRestoredDatabase(pg)
        : await Database.create(wrapPglite(pg))
      const delta = migrations.slice(baseMigrationsCount)
      if (delta.length > 0)
        await database.runMigrations([...delta])
      const tar = await pg.dumpDataDir('none')
      writeFileSync(tmpPath, Buffer.from(await tar.arrayBuffer()))
      renameSync(tmpPath, snapshotPath)
    }
    finally {
      await pg.close()
    }
    return snapshotPath
  }
  finally {
    rmSync(tmpPath, { force: true })
    rmSync(lockPath, { force: true })
  }
}

interface MigratedPgliteOptions {
  /** Stop before the migration whose name starts with this version prefix. */
  beforeVersion?: string
}

/**
 * Returns an isolated PGlite `Database` with Supabase migrations already applied,
 * restored from a content-addressed on-disk tar snapshot (~70ms vs ~8-10s).
 */
export async function createMigratedPgliteDatabase(options: MigratedPgliteOptions = {}): Promise<{
  database: Database
  migrations: MigrationFile[]
  targetMigration?: MigrationFile
}> {
  const project = await loadSupabaseProject(process.cwd())
  let targetMigration: MigrationFile | undefined
  let selected = project.migrations

  if (options.beforeVersion) {
    targetMigration = project.migrations.find(migration => migration.name.startsWith(options.beforeVersion!))
    if (!targetMigration)
      throw new Error(`migration ${options.beforeVersion} not found`)
    selected = project.migrations.filter(migration => migration.name < targetMigration!.name)
  }

  const baseIdx = project.migrations.findIndex(migration => migration.name.startsWith(SHARED_BASE_CUTOFF))
  let snapshotPath: string
  if (baseIdx > 0 && selected.length >= baseIdx && selected[baseIdx - 1]?.name === project.migrations[baseIdx - 1]?.name) {
    const baseMigrations = project.migrations.slice(0, baseIdx)
    const basePath = await ensureSnapshot(baseMigrations)
    snapshotPath = selected.length === baseIdx
      ? basePath
      : await ensureSnapshot(selected, basePath, baseIdx)
  }
  else {
    snapshotPath = await ensureSnapshot(selected)
  }

  const pg = await openPgliteFromTar(snapshotPath)
  await pg.exec('set search_path to "$user", public, extensions')
  const database = attachRestoredDatabase(pg)
  return { database, migrations: project.migrations, targetMigration }
}
