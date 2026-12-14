import type { PluginStateRegionDoc, PluginStateRegionPutDoc, PluginStateRegionPutResult } from '../../supabase/functions/_backend/plugin_runtime/utils/pluginStateRegionDo.ts'
import { DurableObject } from 'cloudflare:workers'
import {
  isRevisionAtLeast,
  PLUGIN_STATE_REGION_DO_LRU_MAX_BYTES,
  PLUGIN_STATE_REGION_DO_LRU_MAX_ENTRIES,
  PLUGIN_STATE_REGION_DO_MAX_ENTRY_BYTES,
  PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS,
  PLUGIN_STATE_REGION_DO_PRUNE_BATCH,
  PLUGIN_STATE_REGION_DO_TTL_MS,
  utf8ByteLength,
} from '../../supabase/functions/_backend/plugin_runtime/utils/pluginStateRegionDo.ts'

// WARNING: runaway billing. Read docs/durable-objects.md before changing this file.
// Pure synchronous SQLite + bounded in-memory LRU ONLY: ZERO timers, setTimeout,
// AbortSignal.timeout, alarms, sockets, waitUntil, or Hyperdrive clients so every
// shard hibernates immediately after returning (~1-2 ms).

interface SqlCursorLike<T> {
  toArray: () => T[]
}

interface SqlLike {
  exec: <T extends Record<string, unknown>>(query: string, ...bindings: unknown[]) => SqlCursorLike<T>
}

interface RegionDoState {
  storage: {
    sql: SqlLike
  }
}

interface LruEntry {
  appId: string
  revision: string | null
  body: string
  updatedAt: number
  bytes: number
}

interface SqlDocRow extends Record<string, unknown> {
  cache_key: string
  app_id?: string
  revision: string | null
  body: string
  updated_at: number
}

interface SqlExistingRow extends Record<string, unknown> {
  revision: string | null
  updated_at?: number
}

interface SqlKeyRow extends Record<string, unknown> {
  cache_key: string
}

interface SqlCountRow extends Record<string, unknown> {
  count: number
}

function isExpiredTimestamp(updatedAt: unknown, now: number): boolean {
  return typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt <= 0 || now - updatedAt >= PLUGIN_STATE_REGION_DO_TTL_MS
}

/**
 * Sharded regional plugin-state Durable Object (`ps-region:<regionCode>:<0..15>`).
 * Stores cached plugin state envelopes in SQLite with a bounded LRU cache so
 * regional `caches.default` misses avoid cross-region R2/KV tail latency.
 */
export class PluginStateRegion extends DurableObject<unknown> {
  private readonly state: RegionDoState
  private readonly lru = new Map<string, LruEntry>()
  private lruBytes = 0
  private schemaReady = false
  private rowCount: number | null = null

  constructor(ctx: ConstructorParameters<typeof DurableObject>[0], env: unknown) {
    super(ctx, env)
    this.state = ctx as unknown as RegionDoState
    this.ensureSchema()
  }

  private ensureSchema(): void {
    if (this.schemaReady)
      return
    this.state.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS plugin_state_docs (cache_key TEXT PRIMARY KEY, app_id TEXT NOT NULL DEFAULT '', revision TEXT, body TEXT NOT NULL, updated_at INTEGER NOT NULL)",
    )
    const columns = this.state.storage.sql
      .exec<{ name?: unknown }>('PRAGMA table_info(plugin_state_docs)')
      .toArray()
    if (!columns.some(col => col.name === 'app_id'))
      this.state.storage.sql.exec("ALTER TABLE plugin_state_docs ADD COLUMN app_id TEXT NOT NULL DEFAULT ''")
    this.state.storage.sql.exec(
      'CREATE INDEX IF NOT EXISTS idx_plugin_state_docs_app_id ON plugin_state_docs (app_id)',
    )
    this.state.storage.sql.exec(
      'CREATE INDEX IF NOT EXISTS idx_plugin_state_docs_updated_at ON plugin_state_docs (updated_at)',
    )
    this.schemaReady = true
  }

  private ensureRowCount(): number {
    if (this.rowCount === null) {
      const countRows = this.state.storage.sql
        .exec<SqlCountRow>('SELECT COUNT(*) AS count FROM plugin_state_docs')
        .toArray()
      this.rowCount = typeof countRows[0]?.count === 'number' ? countRows[0].count : 0
    }
    return this.rowCount
  }

  private pruneExpiredAndExcess(now: number): void {
    const cutoff = now - PLUGIN_STATE_REGION_DO_TTL_MS
    const expiredRows = this.state.storage.sql
      .exec<SqlKeyRow>('SELECT cache_key FROM plugin_state_docs WHERE updated_at <= ? ORDER BY updated_at ASC LIMIT ?', cutoff, PLUGIN_STATE_REGION_DO_PRUNE_BATCH)
      .toArray()
    for (const row of expiredRows) {
      if (typeof row.cache_key !== 'string')
        continue
      this.state.storage.sql.exec('DELETE FROM plugin_state_docs WHERE cache_key = ?', row.cache_key)
      this.deleteLru(row.cache_key)
      if (this.rowCount !== null)
        this.rowCount = Math.max(0, this.rowCount - 1)
    }
    const total = this.ensureRowCount()
    const excess = total - PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS
    if (excess <= 0)
      return
    const trimLimit = Math.min(excess, PLUGIN_STATE_REGION_DO_PRUNE_BATCH)
    const oldestRows = this.state.storage.sql
      .exec<SqlKeyRow>('SELECT cache_key FROM plugin_state_docs ORDER BY updated_at ASC LIMIT ?', trimLimit)
      .toArray()
    for (const row of oldestRows) {
      if (typeof row.cache_key !== 'string')
        continue
      this.state.storage.sql.exec('DELETE FROM plugin_state_docs WHERE cache_key = ?', row.cache_key)
      this.deleteLru(row.cache_key)
      if (this.rowCount !== null)
        this.rowCount = Math.max(0, this.rowCount - 1)
    }
  }

  private touchLru(cacheKey: string, entry: LruEntry): void {
    this.lru.delete(cacheKey)
    this.lru.set(cacheKey, entry)
  }

  private setLru(cacheKey: string, appId: string, revision: string | null, body: string, updatedAt: number): void {
    const existing = this.lru.get(cacheKey)
    if (existing) {
      this.lruBytes -= existing.bytes
      this.lru.delete(cacheKey)
    }
    const bytes = utf8ByteLength(body)
    if (bytes > PLUGIN_STATE_REGION_DO_LRU_MAX_BYTES)
      return
    const entry: LruEntry = { appId, revision, body, updatedAt, bytes }
    this.lru.set(cacheKey, entry)
    this.lruBytes += bytes
    while (this.lru.size > PLUGIN_STATE_REGION_DO_LRU_MAX_ENTRIES || this.lruBytes > PLUGIN_STATE_REGION_DO_LRU_MAX_BYTES) {
      const oldestKey = this.lru.keys().next().value
      if (oldestKey === undefined)
        break
      const oldest = this.lru.get(oldestKey)
      if (oldest)
        this.lruBytes -= oldest.bytes
      this.lru.delete(oldestKey)
    }
  }

  private deleteLru(cacheKey: string): void {
    const existing = this.lru.get(cacheKey)
    if (!existing)
      return
    this.lruBytes -= existing.bytes
    this.lru.delete(cacheKey)
  }

  getDoc(cacheKey: string, now = Date.now()): PluginStateRegionDoc | null {
    if (!cacheKey)
      return null
    const cached = this.lru.get(cacheKey)
    if (cached) {
      if (isExpiredTimestamp(cached.updatedAt, now)) {
        this.deleteDocs([cacheKey])
        return null
      }
      this.touchLru(cacheKey, cached)
      return {
        cacheKey,
        revision: cached.revision,
        body: cached.body,
        updatedAt: cached.updatedAt,
      }
    }
    this.ensureSchema()
    const rows = this.state.storage.sql
      .exec<SqlDocRow>('SELECT cache_key, app_id, revision, body, updated_at FROM plugin_state_docs WHERE cache_key = ?', cacheKey)
      .toArray()
    const row = rows[0]
    if (!row || typeof row.body !== 'string')
      return null
    const updatedAt = typeof row.updated_at === 'number' ? row.updated_at : 0
    if (isExpiredTimestamp(updatedAt, now)) {
      this.state.storage.sql.exec('DELETE FROM plugin_state_docs WHERE cache_key = ?', cacheKey)
      if (this.rowCount !== null)
        this.rowCount = Math.max(0, this.rowCount - 1)
      return null
    }
    const appId = typeof row.app_id === 'string' ? row.app_id : ''
    const revision = typeof row.revision === 'string' && row.revision.length > 0 ? row.revision : null
    this.setLru(cacheKey, appId, revision, row.body, updatedAt)
    return {
      cacheKey: row.cache_key,
      revision,
      body: row.body,
      updatedAt,
    }
  }

  putDocs(docs: readonly PluginStateRegionPutDoc[], now = Date.now()): PluginStateRegionPutResult {
    this.ensureSchema()
    let stored = 0
    let skippedStale = 0
    let skippedOversize = 0
    for (const doc of docs) {
      if (!doc || typeof doc.cacheKey !== 'string' || !doc.cacheKey || typeof doc.body !== 'string')
        continue
      if (utf8ByteLength(doc.body) > PLUGIN_STATE_REGION_DO_MAX_ENTRY_BYTES) {
        skippedOversize++
        continue
      }
      const appId = typeof doc.appId === 'string' ? doc.appId : ''
      const incomingRevision = typeof doc.revision === 'string' && doc.revision.length > 0 ? doc.revision : null
      const cached = this.lru.get(doc.cacheKey)
      let hasExisting = false
      let existedInDb = false
      let existingRevision: string | null = null
      if (cached) {
        existedInDb = true
        if (isExpiredTimestamp(cached.updatedAt, now)) {
          this.deleteLru(doc.cacheKey)
        }
        else {
          hasExisting = true
          existingRevision = cached.revision
        }
      }
      else {
        const existingRows = this.state.storage.sql
          .exec<SqlExistingRow>('SELECT revision, updated_at FROM plugin_state_docs WHERE cache_key = ?', doc.cacheKey)
          .toArray()
        existedInDb = existingRows.length > 0
        if (existedInDb && !isExpiredTimestamp(existingRows[0]?.updated_at, now)) {
          hasExisting = true
          const raw = existingRows[0]?.revision
          existingRevision = typeof raw === 'string' && raw.length > 0 ? raw : null
        }
      }
      if (hasExisting && !isRevisionAtLeast(incomingRevision, existingRevision)) {
        skippedStale++
        continue
      }
      this.ensureRowCount()
      this.state.storage.sql.exec(
        'INSERT OR REPLACE INTO plugin_state_docs (cache_key, app_id, revision, body, updated_at) VALUES (?, ?, ?, ?, ?)',
        doc.cacheKey,
        appId,
        incomingRevision,
        doc.body,
        now,
      )
      if (!existedInDb && this.rowCount !== null)
        this.rowCount++
      this.setLru(doc.cacheKey, appId, incomingRevision, doc.body, now)
      stored++
    }
    if (stored > 0)
      this.pruneExpiredAndExcess(now)
    return { stored, skippedStale, skippedOversize }
  }

  deleteDocs(cacheKeys: readonly string[]): { deleted: number } {
    this.ensureSchema()
    let deleted = 0
    for (const cacheKey of cacheKeys) {
      if (typeof cacheKey !== 'string' || !cacheKey)
        continue
      const existingRows = this.state.storage.sql
        .exec<SqlExistingRow>('SELECT revision FROM plugin_state_docs WHERE cache_key = ?', cacheKey)
        .toArray()
      if (existingRows.length > 0) {
        this.state.storage.sql.exec('DELETE FROM plugin_state_docs WHERE cache_key = ?', cacheKey)
        deleted++
      }
      this.deleteLru(cacheKey)
    }
    if (deleted > 0 && this.rowCount !== null)
      this.rowCount = Math.max(0, this.rowCount - deleted)
    return { deleted }
  }

  deleteApp(appId: string): { deleted: number } {
    if (!appId)
      return { deleted: 0 }
    this.ensureSchema()
    const rows = this.state.storage.sql
      .exec<SqlKeyRow>('SELECT cache_key FROM plugin_state_docs WHERE app_id = ?', appId)
      .toArray()
    this.state.storage.sql.exec('DELETE FROM plugin_state_docs WHERE app_id = ?', appId)
    for (const row of rows) {
      if (typeof row.cache_key === 'string')
        this.deleteLru(row.cache_key)
    }
    if (rows.length > 0 && this.rowCount !== null)
      this.rowCount = Math.max(0, this.rowCount - rows.length)
    for (const [key, entry] of [...this.lru.entries()]) {
      if (entry.appId === appId)
        this.deleteLru(key)
    }
    return { deleted: rows.length }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST')
      return Response.json({ error: 'method_not_allowed' }, { status: 405 })
    const url = new URL(request.url)
    const body: unknown = await request.json().catch(() => null)
    if (!body || typeof body !== 'object')
      return Response.json({ error: 'invalid_body' }, { status: 400 })

    if (url.pathname === '/get') {
      const cacheKey = (body as { cacheKey?: unknown }).cacheKey
      if (typeof cacheKey !== 'string' || !cacheKey)
        return Response.json({ error: 'invalid_cache_key' }, { status: 400 })
      const doc = this.getDoc(cacheKey)
      return Response.json(doc ? { hit: true, doc } : { hit: false, doc: null })
    }

    if (url.pathname === '/put') {
      const docs = (body as { docs?: unknown }).docs
      if (!Array.isArray(docs))
        return Response.json({ error: 'invalid_docs' }, { status: 400 })
      return Response.json(this.putDocs(docs as PluginStateRegionPutDoc[]))
    }

    if (url.pathname === '/delete') {
      const cacheKeys = (body as { cacheKeys?: unknown }).cacheKeys
      if (!Array.isArray(cacheKeys))
        return Response.json({ error: 'invalid_cache_keys' }, { status: 400 })
      return Response.json(this.deleteDocs(cacheKeys as string[]))
    }

    if (url.pathname === '/delete_app') {
      const appId = (body as { appId?: unknown }).appId
      if (typeof appId !== 'string' || !appId)
        return Response.json({ error: 'invalid_app_id' }, { status: 400 })
      return Response.json(this.deleteApp(appId))
    }

    return Response.json({ error: 'not_found' }, { status: 404 })
  }
}
