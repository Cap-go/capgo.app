import type { createPgliteEngine, MigrationFile } from 'tinbase'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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

type PgliteDbEngine = Awaited<ReturnType<typeof createPgliteEngine>>

// Earliest historical migration cutoff exercised by migration regression tests.
// Caching a base snapshot just before it lets full-schema and historical-cutoff
// tests all start from the same ~250-migration snapshot instead of replaying
// every migration from scratch in each test file.
const SHARED_BASE_CUTOFF = '20261130151526'
const SNAPSHOT_DIR = join(process.env.CAPGO_PGLITE_CACHE_DIR || join(tmpdir(), 'capgo-pglite-snapshots'))
const PGLITE_EXTENSIONS = { uuid_ossp, pgcrypto, citext, pg_trgm, ltree, hstore, fuzzystrmatch }
const LOCK_WAIT_MS = 180_000
const STALE_LOCK_MS = 60_000

const require = createRequire(import.meta.url)

function readInstalledPackageVersion(pkgName: string): string {
  let dir = dirname(require.resolve(pkgName))
  while (true) {
    const candidate = join(dir, 'package.json')
    if (existsSync(candidate)) {
      const pkg = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: string, version?: string }
      if (pkg.name === pkgName && pkg.version)
        return pkg.version
    }
    const parent = dirname(dir)
    if (parent === dir)
      throw new Error(`Unable to locate installed package.json for ${pkgName}`)
    dir = parent
  }
}

const SNAPSHOT_ENGINE_SIGNATURE = `pglite-snapshot-v2|tinbase@${readInstalledPackageVersion('tinbase')}|pglite@${readInstalledPackageVersion('@electric-sql/pglite')}\n`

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
  hash.update(SNAPSHOT_ENGINE_SIGNATURE)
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

async function acquireLock(lockPath: string, stopWhen?: () => boolean): Promise<boolean> {
  const deadline = Date.now() + LOCK_WAIT_MS
  while (Date.now() < deadline) {
    if (stopWhen?.())
      return false
    try {
      writeFileSync(lockPath, `${process.pid}\n`, { flag: 'wx' })
      return true
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST')
        throw error
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS)
          unlinkSync(lockPath)
      }
      catch {
        // Lock was released concurrently.
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  if (stopWhen?.())
    return false
  throw new Error(`Timed out waiting for PGlite migration snapshot lock ${lockPath}`)
}

async function buildAndPublishSnapshot(
  snapshotPath: string,
  migrations: readonly MigrationFile[],
  baseSnapshotPath?: string,
  baseMigrationsCount = 0,
): Promise<void> {
  const tmpPath = `${snapshotPath}.${process.pid}.${Date.now()}.tmp`
  try {
    let pg: PGlite
    let restoredFromBase = false
    if (baseSnapshotPath) {
      try {
        pg = await openPgliteFromTar(baseSnapshotPath)
        restoredFromBase = true
      }
      catch {
        // Do not unlink baseSnapshotPath without holding its own lock; rebuild from scratch instead.
        pg = new PGlite({ extensions: PGLITE_EXTENSIONS })
        await pg.waitReady
      }
    }
    else {
      pg = new PGlite({ extensions: PGLITE_EXTENSIONS })
      await pg.waitReady
    }
    try {
      const database = restoredFromBase
        ? attachRestoredDatabase(pg)
        : await Database.create(wrapPglite(pg))
      const delta = restoredFromBase ? migrations.slice(baseMigrationsCount) : migrations
      if (delta.length > 0)
        await database.runMigrations([...delta])
      const tar = await pg.dumpDataDir('none')
      writeFileSync(tmpPath, Buffer.from(await tar.arrayBuffer()))
      renameSync(tmpPath, snapshotPath)
    }
    finally {
      await pg.close()
    }
  }
  finally {
    rmSync(tmpPath, { force: true })
  }
}

async function ensureSnapshot(
  migrations: readonly MigrationFile[],
  baseSnapshotPath?: string,
  baseMigrationsCount = 0,
): Promise<string> {
  mkdirSync(SNAPSHOT_DIR, { recursive: true })
  const key = hashMigrations(migrations)
  const snapshotPath = join(SNAPSHOT_DIR, `migrations-${key}.tar`)
  if (existsSync(snapshotPath))
    return snapshotPath

  const lockPath = `${snapshotPath}.lock`
  const ownsLock = await acquireLock(lockPath, () => existsSync(snapshotPath))
  if (!ownsLock)
    return snapshotPath

  try {
    if (!existsSync(snapshotPath))
      await buildAndPublishSnapshot(snapshotPath, migrations, baseSnapshotPath, baseMigrationsCount)
    return snapshotPath
  }
  finally {
    rmSync(lockPath, { force: true })
  }
}

async function resolveSnapshotPlan(
  allMigrations: readonly MigrationFile[],
  selected: readonly MigrationFile[],
): Promise<{ snapshotPath: string, baseSnapshotPath?: string, baseMigrationsCount: number }> {
  const baseIdx = allMigrations.findIndex(migration => migration.name.startsWith(SHARED_BASE_CUTOFF))
  if (baseIdx > 0 && selected.length >= baseIdx && selected[baseIdx - 1]?.name === allMigrations[baseIdx - 1]?.name) {
    const baseMigrations = allMigrations.slice(0, baseIdx)
    const basePath = await ensureSnapshot(baseMigrations)
    if (selected.length === baseIdx)
      return { snapshotPath: basePath, baseMigrationsCount: 0 }
    const snapshotPath = await ensureSnapshot(selected, basePath, baseIdx)
    return { snapshotPath, baseSnapshotPath: basePath, baseMigrationsCount: baseIdx }
  }
  const snapshotPath = await ensureSnapshot(selected)
  return { snapshotPath, baseMigrationsCount: 0 }
}

async function openOrRecoverSnapshot(
  snapshotPath: string,
  migrations: readonly MigrationFile[],
  baseSnapshotPath?: string,
  baseMigrationsCount = 0,
): Promise<PGlite> {
  try {
    return await openPgliteFromTar(snapshotPath)
  }
  catch {
    // Under the snapshot lock, recheck the current on-disk tar before replacing it so
    // two concurrent workers cannot overwrite or delete a healthy replacement.
    const lockPath = `${snapshotPath}.lock`
    await acquireLock(lockPath)
    try {
      if (existsSync(snapshotPath)) {
        try {
          return await openPgliteFromTar(snapshotPath)
        }
        catch {
          // Still corrupt on disk; atomically replace in place via renameSync.
        }
      }
      await buildAndPublishSnapshot(snapshotPath, migrations, baseSnapshotPath, baseMigrationsCount)
      return await openPgliteFromTar(snapshotPath)
    }
    finally {
      rmSync(lockPath, { force: true })
    }
  }
}

interface MigratedPgliteOptions {
  /** Stop before the migration whose name starts with this version prefix. */
  beforeVersion?: string
}

function loadBackendMigrations(projectDir: string): MigrationFile[] {
  const migrationsDir = join(projectDir, 'backend', 'migrations')
  const entries = readdirSync(migrationsDir).filter(entry => entry.endsWith('.sql')).sort()
  if (entries.length === 0)
    throw new Error(`No SQL migrations found in ${migrationsDir}`)
  return entries.map(entry => ({
    name: entry.replace(/\.sql$/, ''),
    sql: readFileSync(join(migrationsDir, entry), 'utf8'),
  }))
}

/**
 * Returns an isolated PGlite `Database` with backend migrations already applied,
 * restored from a content-addressed on-disk tar snapshot (~70ms vs ~8-10s).
 */
export async function createMigratedPgliteDatabase(options: MigratedPgliteOptions = {}): Promise<{
  database: Database
  migrations: MigrationFile[]
  targetMigration?: MigrationFile
}> {
  const migrations = loadBackendMigrations(process.cwd())
  let targetMigration: MigrationFile | undefined
  let selected = migrations

  if (options.beforeVersion) {
    targetMigration = migrations.find(migration => migration.name.startsWith(options.beforeVersion!))
    if (!targetMigration)
      throw new Error(`migration ${options.beforeVersion} not found`)
    selected = migrations.filter(migration => migration.name < targetMigration!.name)
  }

  const { snapshotPath, baseSnapshotPath, baseMigrationsCount } = await resolveSnapshotPlan(migrations, selected)
  const pg = await openOrRecoverSnapshot(snapshotPath, selected, baseSnapshotPath, baseMigrationsCount)
  await pg.exec('set search_path to "$user", public, extensions')
  const database = attachRestoredDatabase(pg)
  return { database, migrations, targetMigration }
}
