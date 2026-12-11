/**
 * validateApiKeyForApp: the terminal worker's own key check for sessions started directly on
 * the terminal worker. It must require app.build_native, like /build/terminal and native builds.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  buildAllowed: true,
  queries: [] as { sql: string, params: unknown[] }[],
}))

vi.mock('drizzle-orm/postgres/client', () => ({
  connect: async () => ({
    async end() {},
    async query(sql: string, params: unknown[] = []) {
      db.queries.push({ sql, params })
      if (sql.includes('find_apikey_by_value'))
        return { rowCount: 1, rows: [{ id: '7', user_id: USER, rbac_id: RBAC, expires_at: null }] }
      if (sql.includes('is_allowed_capgkey'))
        return { rowCount: 1, rows: [{ ok: true }] }
      if (sql.includes('rbac_check_permission_direct'))
        return { rowCount: 1, rows: [{ ok: db.buildAllowed }] }
      if (sql.includes('app_forever'))
        return { rowCount: 1, rows: [{ app_forever: true, app_until_ms: null, org_forever: null, org_until_ms: null }] }
      if (sql.includes('owner_org'))
        return { rowCount: 1, rows: [{ owner_org: ORG }] }
      throw new Error(`unexpected query: ${sql}`)
    },
  }),
}))

const ORG = 'ab111111-1111-4111-8111-111111111111'
const USER = '33333333-3333-4333-8333-333333333333'
const RBAC = '44444444-4444-4444-8444-444444444444'
const hyperdrive = { connectionString: 'postgres://unused' }

beforeEach(() => {
  db.buildAllowed = true
  db.queries = []
})

describe('validateApiKeyForApp', () => {
  it('checks app.build_native for the key owner, org and app', async () => {
    const { validateApiKeyForApp } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    await expect(validateApiKeyForApp(hyperdrive, 'key', ORG, 'com.example.app')).resolves.toEqual({ apikeyId: 7, userId: USER, rbacId: RBAC })
    const check = db.queries.find(query => query.sql.includes('rbac_check_permission_direct'))
    expect(check?.sql).toContain('\'app.build_native\'')
    expect(check?.params).toEqual([USER, ORG, 'com.example.app', 'key'])
  })

  it('refuses a write key without build permission', async () => {
    db.buildAllowed = false
    const { validateApiKeyForApp } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    await expect(validateApiKeyForApp(hyperdrive, 'key', ORG, 'com.example.app')).rejects.toThrow('apikey_missing_build_permission')
  })

  it('accepts an uppercase spelling of the org UUID and checks it in lowercase', async () => {
    const { validateApiKeyForApp } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    await expect(validateApiKeyForApp(hyperdrive, 'key', ORG.toUpperCase(), 'com.example.app')).resolves.toEqual({ apikeyId: 7, userId: USER, rbacId: RBAC })
    const check = db.queries.find(query => query.sql.includes('rbac_check_permission_direct'))
    expect(check?.params).toEqual([USER, ORG, 'com.example.app', 'key'])
    const scope = db.queries.find(query => query.sql.includes('app_forever'))
    expect(scope?.sql).toContain('rb.org_id = $3::uuid')
    expect(scope?.params).toEqual([RBAC, 'com.example.app', ORG])
  })

  it('refuses an org id that is not a UUID before the permission query', async () => {
    const { validateApiKeyForApp } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    await expect(validateApiKeyForApp(hyperdrive, 'key', 'not-a-uuid', 'com.example.app')).rejects.toThrow('app_org_mismatch')
    expect(db.queries.some(query => query.sql.includes('rbac_check_permission_direct'))).toBe(false)
  })
})
