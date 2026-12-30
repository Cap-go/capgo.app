import { Hono } from 'hono/tiny'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

/**
 * Regression for build_credentials_not_found right after `build credentials push`
 * (app.capgo.browser, 2026-12-05): Hyperdrive caches every SELECT by (query text, params)
 * for about 60s. The push read "no row yet" with the same query the build request uses,
 * so a build started within the next minute got that cached miss while the status route
 * (other params) already reported the credentials as configured.
 *
 * The fake client below caches SELECT queries the same way (never inside a transaction, never
 * data-modifying statements) over an in-memory app_build_credentials table.
 */
interface Row {
  id: string
  app_id: string
  owner_org: string
  platform: string
  ciphertext: string
  key_version: string
  summary: unknown
  created_by: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
}

const db = vi.hoisted(() => ({
  rows: [] as Row[],
  audit: [] as Array<{ operation: string }>,
  queries: [] as string[],
  cache: new Map<string, unknown>(),
  failNextSummary: false,
  seq: 0,
}))

function inner(sql: string) {
  const match = /^WITH q AS \(([\s\S]*)\) SELECT pg_catalog\.to_json\(q\.\*\) AS row FROM q$/.exec(sql)
  return match ? { text: match[1]!, wrapped: true } : { text: sql, wrapped: false }
}

function execute(sql: string, params: readonly unknown[] = []): Record<string, unknown>[] {
  const { text } = inner(sql)
  if (text.includes('FROM public.apps'))
    return [{ owner_org: '00000000-0000-4000-8000-000000000099' }]
  if (text.includes('INSERT INTO public.audit_logs')) {
    db.audit.push({ operation: params[2] as string })
    return []
  }
  if (text.includes('FROM public.app_build_credentials') && !text.startsWith('UPDATE') && !text.startsWith('INSERT')) {
    const isList = text.includes('target_platform')
    const isSummary = !text.includes('ciphertext')
    if (isSummary && db.failNextSummary) {
      db.failNextSummary = false
      throw new Error('simulated summary db error')
    }
    const appId = isList ? params[1] : params[0]
    const platform = isList ? params[0] : (params.length > 1 ? params[1] : null)
    return db.rows
      .filter(r => r.app_id === appId && (platform === null || platform === undefined || r.platform === platform))
      .map(r => isSummary
        ? { platform: r.platform, summary: r.summary, created_at: r.created_at, updated_at: r.updated_at }
        : { ...r })
  }
  if (text.startsWith('UPDATE public.app_build_credentials')) {
    // Compare-and-swap on the stored ciphertext (WHERE app_id = $8 AND platform = $9 AND ciphertext = $10).
    const [ownerOrg, ciphertext, keyVersion, summary, createdBy, updatedBy, updatedAt, appId, platform, expectedCiphertext] = params as string[]
    const existing = db.rows.find(r => r.app_id === appId && r.platform === platform && r.ciphertext === expectedCiphertext)
    if (!existing)
      return []
    Object.assign(existing, { owner_org: ownerOrg, ciphertext, key_version: keyVersion, summary: JSON.parse(summary!), updated_by: updatedBy, updated_at: updatedAt })
    if (!text.includes('COALESCE(created_by'))
      existing.created_by = createdBy ?? null
    // Postgres leaves xmax = 0 on the new version of a plain UPDATE: only an explicit flag is right.
    return [{ id: existing.id, updated_at: existing.updated_at, inserted: text.includes('(xmax = 0) AS inserted') }]
  }
  if (text.startsWith('INSERT INTO public.app_build_credentials')) {
    const [appId, ownerOrg, platform, ciphertext, keyVersion, summary, createdBy, updatedBy, updatedAt] = params as string[]
    const existing = db.rows.find(r => r.app_id === appId && r.platform === platform)
    if (existing) {
      if (!text.includes('ON CONFLICT'))
        throw Object.assign(new Error('duplicate key'), { code: '23505' })
      Object.assign(existing, { owner_org: ownerOrg, ciphertext, key_version: keyVersion, summary: JSON.parse(summary!), updated_by: updatedBy, updated_at: updatedAt })
      // Applies the conflict clause as written: a created_by assignment would overwrite the creator.
      if (text.includes('created_by = EXCLUDED.created_by'))
        existing.created_by = createdBy ?? null
      return [{ id: existing.id, updated_at: existing.updated_at, inserted: false }]
    }
    const row: Row = {
      id: `00000000-0000-4000-8000-${String(++db.seq).padStart(12, '0')}`,
      app_id: appId!,
      owner_org: ownerOrg!,
      platform: platform!,
      ciphertext: ciphertext!,
      key_version: keyVersion!,
      summary: JSON.parse(summary!),
      created_by: createdBy ?? null,
      updated_by: updatedBy ?? null,
      created_at: updatedAt!,
      updated_at: updatedAt!,
    }
    db.rows.push(row)
    return [{ id: row.id, updated_at: row.updated_at, inserted: true }]
  }
  throw new Error(`unexpected query in test: ${text.slice(0, 80)}`)
}

function fakeClient(inTransaction: boolean) {
  return mockPgClient(async (sql: string, params: readonly unknown[] = []) => {
    const { text, wrapped } = inner(sql)
    const trimmed = text.trimStart()
    const isReadOnlySelect = trimmed.startsWith('SELECT')
      || (trimmed.startsWith('WITH') && !trimmed.includes('INSERT INTO') && !trimmed.includes('UPDATE ') && !trimmed.includes('DELETE '))
    const cacheable = !inTransaction && isReadOnlySelect
    const key = `${sql}\u0000${JSON.stringify(params)}`
    db.queries.push(text)
    let rows: Record<string, unknown>[]
    if (cacheable && db.cache.has(key)) {
      rows = db.cache.get(key) as Record<string, unknown>[]
    }
    else {
      rows = execute(sql, params)
      if (cacheable)
        db.cache.set(key, rows)
    }
    return { rows: wrapped ? rows.map(row => ({ row })) : rows }
  })
}

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: async () => fakeClient(false),
  closeClient: () => {},
  getPgExecutor: () => ({ execute: async () => ({ rows: [] }) }),
  withPgTransaction: async (_pg: unknown, run: (client: unknown) => Promise<unknown>) => run(fakeClient(true)),
}))

vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: async () => true,
}))

const { getBuildCredentialsStatus, loadStoredBuildCredentials, putBuildCredentials, storeBuildCredentialsWithVersion } = await import('../backend/functions/_backend/public/build/credentials.ts')

const APP_ID = 'com.test.cache'
const ENV = { BUILD_CREDENTIALS_ENCRYPTION_KEY: 'cache-test-build-credentials-secret-0123456789' }
type Apikey = NonNullable<Parameters<typeof putBuildCredentials>[1]>
const apikey = { id: 1, name: 'test', user_id: '00000000-0000-0000-0000-000000000001' } as unknown as Apikey
const otherApikey = { id: 2, name: 'other', user_id: '00000000-0000-0000-0000-000000000002' } as unknown as Apikey
const androidCredentials = {
  ANDROID_KEYSTORE_FILE: Buffer.from('keystore-bytes').toString('base64'),
  KEYSTORE_KEY_ALIAS: 'upload',
  KEYSTORE_KEY_PASSWORD: 'key-password',
  KEYSTORE_STORE_PASSWORD: 'store-password',
}

function app(actors: Apikey[] = [apikey]) {
  const hono = new Hono()
  let puts = 0
  hono.put('/build/credentials', c => putBuildCredentials(c, actors[Math.min(puts++, actors.length - 1)]))
  hono.get('/build/credentials', c => getBuildCredentialsStatus(c))
  // Same lookup /build/request runs for use_stored_credentials.
  hono.get('/resolve', async c => c.json({ found: !!(await loadStoredBuildCredentials(c, APP_ID, 'android')) }))
  return hono
}

describe('stored build credentials under the Hyperdrive read cache', () => {
  beforeEach(() => {
    // hono/adapter env() reads process.env under Node.
    vi.stubEnv('BUILD_CREDENTIALS_ENCRYPTION_KEY', ENV.BUILD_CREDENTIALS_ENCRYPTION_KEY)
    db.rows = []
    db.audit = []
    db.queries = []
    db.cache.clear()
    db.failNextSummary = false
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('a build right after the first push finds what status reports as configured', async () => {
    const hono = app()
    const put = await hono.request('/build/credentials', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: APP_ID, platform: 'android', mode: 'replace', credentials: androidCredentials }),
    }, ENV)
    expect(put.status).toBe(200)

    const status = await (await hono.request(`/build/credentials?app_id=${APP_ID}`, {}, ENV)).json() as { platforms: Array<{ platform: string, configured: boolean }> }
    expect(status.platforms.find(p => p.platform === 'android')?.configured).toBe(true)

    // Still inside the cache window of every read the push made.
    const resolved = await (await hono.request('/resolve', {}, ENV)).json() as { found: boolean }
    expect(resolved.found).toBe(true)
    expect(db.audit.map(a => a.operation)).toEqual(['INSERT'])
  })

  it('audits a second push as an update even when its own pre-read is a cached miss', async () => {
    const hono = app([apikey, otherApikey])
    for (const password of ['first-password', 'second-password']) {
      const put = await hono.request('/build/credentials', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app_id: APP_ID, platform: 'android', mode: 'replace', credentials: { ...androidCredentials, KEYSTORE_KEY_PASSWORD: password } }),
      }, ENV)
      expect(put.status).toBe(200)
    }
    expect(db.rows).toHaveLength(1)
    expect(db.rows[0]!.created_by).toBe(apikey.user_id)
    expect(db.rows[0]!.updated_by).toBe(otherApikey.user_id)
    expect(db.audit.map(a => a.operation)).toEqual(['INSERT', 'UPDATE'])
  })

  it('audits a merge into an existing row as an update', async () => {
    const hono = app()
    for (const [mode, credentials] of [['replace', androidCredentials], ['merge', { KEYSTORE_KEY_ALIAS: 'renamed' }]] as const) {
      db.cache.clear() // past the cache window: the merge reads the stored row
      const put = await hono.request('/build/credentials', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app_id: APP_ID, platform: 'android', mode, credentials }),
      }, ENV)
      expect(put.status).toBe(200)
    }
    expect(db.audit.map(a => a.operation)).toEqual(['INSERT', 'UPDATE'])
  })
  // iOS signing setup: saves the certificate, then the profile on the version it got back, within
  // the cache window of its own first read (which predates the certificate).
  it('a merge on the version the caller just saved is not rejected by the cached pre-read', async () => {
    const hono = new Hono()
    const actor = { userId: apikey.user_id, apikeyId: 1, apikeyName: 'test' }
    hono.post('/flow', async (c) => {
      const first = await storeBuildCredentialsWithVersion(c, { appId: APP_ID, platform: 'android', mode: 'merge', incoming: androidCredentials, actor, expectedVersion: null })
      const second = await storeBuildCredentialsWithVersion(c, { appId: APP_ID, platform: 'android', mode: 'merge', incoming: { KEYSTORE_KEY_ALIAS: 'renamed' }, actor, expectedVersion: first.version, expectedCredentials: first.credentials })
      // A truly concurrent change still fails: the stored version is no longer `first`.
      const stale = await storeBuildCredentialsWithVersion(c, { appId: APP_ID, platform: 'android', mode: 'merge', incoming: { KEYSTORE_KEY_ALIAS: 'lost' }, actor, expectedVersion: first.version, expectedCredentials: first.credentials })
        .then(() => 'stored', (error: { status?: number }) => error.status)
      return c.json({ alias: second.credentials.KEYSTORE_KEY_ALIAS, stale })
    })
    const result = await (await hono.request('/flow', { method: 'POST' }, ENV)).json() as { alias: string, stale: unknown }
    expect(result).toEqual({ alias: 'renamed', stale: 409 })
    expect(db.rows).toHaveLength(1)
    expect(db.audit.map(a => a.operation)).toEqual(['INSERT', 'UPDATE'])
  })

  it('status route uses the summary-only projection without reading ciphertext while preserving response shape', async () => {
    const hono = app()
    // Store large multi-100-KiB credential payload (e.g. keystore/cert blobs).
    const largeKeystore = Buffer.alloc(150 * 1024, 0x41).toString('base64')
    const put = await hono.request('/build/credentials', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        app_id: APP_ID,
        platform: 'android',
        mode: 'replace',
        credentials: { ...androidCredentials, ANDROID_KEYSTORE_FILE: largeKeystore },
      }),
    }, ENV)
    expect(put.status).toBe(200)
    expect(db.rows[0]!.ciphertext.length).toBeGreaterThan(200_000)

    db.queries = []
    const res = await hono.request(`/build/credentials?app_id=${APP_ID}`, {}, ENV)
    expect(res.status).toBe(200)
    const body = await res.json() as {
      app_id: string
      platforms: Array<{ platform: string, configured: boolean, created_at?: string, updated_at?: string, summary?: unknown }>
    }

    // Verify status query omitted ciphertext and other unused columns.
    const statusQueries = db.queries.filter(q => q.includes('FROM public.app_build_credentials'))
    expect(statusQueries).toHaveLength(1)
    expect(statusQueries[0]).not.toContain('ciphertext')
    expect(statusQueries[0]).not.toContain('key_version')
    expect(statusQueries[0]).not.toContain('created_by')
    expect(statusQueries[0]).toContain('platform')
    expect(statusQueries[0]).toContain('summary')
    expect(statusQueries[0]).toContain('created_at')
    expect(statusQueries[0]).toContain('updated_at')

    // Exact response shape preserved for configured + unconfigured platforms.
    expect(body).toEqual({
      app_id: APP_ID,
      platforms: [
        { platform: 'ios', configured: false },
        {
          platform: 'android',
          configured: true,
          created_at: db.rows[0]!.created_at,
          updated_at: db.rows[0]!.updated_at,
          summary: db.rows[0]!.summary,
        },
      ],
    })
  })

  it('status route returns 503 database_unavailable when summary query fails', async () => {
    const hono = app()
    db.failNextSummary = true
    const res = await hono.request(`/build/credentials?app_id=${APP_ID}`, {}, ENV)
    expect(res.status).toBe(503)
  })
})
