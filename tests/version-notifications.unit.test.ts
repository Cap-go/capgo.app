import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  skipQuery: vi.fn(),
  closeClient: vi.fn(),
  getPgClient: vi.fn(),
  sendEventToTracking: vi.fn(async () => undefined),
  sendEmailToOrgMembers: vi.fn(async () => 1),
  sendNotifToOrgMembersOnce: vi.fn(async () => true),
  purgeOnPremCache: vi.fn(async () => undefined),
  pending: true,
  publicChannel: true,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: mocks.getPgClient,
  closeClient: mocks.closeClient,
  getPgExecutor: vi.fn(() => ({})),
  // Runs the body on the mocked client: tests see the same queries.
  withPgTransaction: async (pg: any, run: (client: any) => unknown) => run(pg),
}))
vi.mock('../supabase/functions/_backend/utils/org_email_notifications.ts', () => ({
  sendEmailToOrgMembers: mocks.sendEmailToOrgMembers,
  sendNotifToOrgMembersOnce: mocks.sendNotifToOrgMembersOnce,
}))
vi.mock('../supabase/functions/_backend/utils/tracking.ts', () => ({ sendEventToTracking: mocks.sendEventToTracking }))
vi.mock('../supabase/functions/_backend/utils/cloudflare_cache_purge.ts', () => ({ purgeOnPremCache: mocks.purgeOnPremCache }))
vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({ cloudlog: vi.fn(), cloudlogErr: vi.fn(), serializeError: vi.fn((err: unknown) => String(err)) }))

const { app: versionApp } = await import('../supabase/functions/_backend/triggers/on_version_create.ts')
const { app: deployApp } = await import('../supabase/functions/_backend/triggers/on_deploy_history_create.ts')

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('API_SECRET', 'notification-test-secret')
  mocks.pending = true
  mocks.publicChannel = true
  mocks.getPgClient.mockResolvedValue(mockPgClient((sql, params) => mocks.query(sql, params ? [...params] : [])))
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('SELECT public') && sql.includes('FROM public.channels'))
      return { rows: [{ public: mocks.publicChannel }] }
    if (sql.includes('SELECT name, owner_org') && sql.includes('FROM public.app_versions'))
      return { rows: [{ name: '1.0.0', owner_org: 'org-id' }] }
    if (sql.includes('notify_updates_edge_cache_purge'))
      return { rows: [{ ok: null }] }
    if (sql.startsWith('UPDATE public.apps'))
      return { rows: [], rowCount: 1 }
    return mocks.skipQuery(sql)
  })
  mocks.skipQuery.mockResolvedValue({ rows: [{ skip_notifications: false }] })
})
afterEach(() => vi.unstubAllEnvs())

async function trigger(kind: 'version' | 'deploy') {
  const record = { id: kind === 'version' ? 123 : 456, version_id: 123, app_id: 'com.example.notifications', owner_org: 'org-id', name: '1.0.0', channel_id: 12 }
  return (kind === 'version' ? versionApp : deployApp).request('http://local/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', apisecret: 'notification-test-secret' },
    body: JSON.stringify({ type: 'INSERT', table: kind === 'version' ? 'app_versions' : 'deploy_history', record }),
  })
}

describe.each(['version', 'deploy'] as const)('%s notifications', (kind) => {
  it('emits genuine activity while app onboarding is pending', async () => {
    const response = await trigger(kind)
    expect(response.status, await response.text()).toBe(200)
    expect(mocks.sendEventToTracking).toHaveBeenCalledOnce()
    const notification = kind === 'version' ? mocks.sendEmailToOrgMembers : mocks.sendNotifToOrgMembersOnce
    expect(notification).toHaveBeenCalledWith(
      expect.anything(),
      kind === 'version' ? 'bundle:created' : 'bundle:deployed',
      kind === 'version' ? 'bundle_created' : 'bundle_deployed',
      expect.objectContaining({ app_id: 'com.example.notifications' }),
      'org-id',
      ...(kind === 'version' ? [expect.anything()] : ['bundle:deployed:123:12', expect.anything()]),
    )
  })

  it('still emits genuine activity after onboarding completes', async () => {
    mocks.pending = false
    expect((await trigger(kind)).status).toBe(200)
    expect(mocks.sendEventToTracking).toHaveBeenCalledOnce()
  })

  it('suppresses a demo even after the onboarding flag clears', async () => {
    mocks.pending = false
    mocks.skipQuery.mockResolvedValue({ rows: [{ skip_notifications: true }] })
    expect((await trigger(kind)).status).toBe(200)
    expect(mocks.sendEventToTracking).not.toHaveBeenCalled()
    expect(mocks.sendEmailToOrgMembers).not.toHaveBeenCalled()
    expect(mocks.sendNotifToOrgMembersOnce).not.toHaveBeenCalled()
  })

  it('suppresses stale events for versions already removed by demo cleanup', async () => {
    mocks.skipQuery.mockResolvedValue({ rows: [] })
    expect((await trigger(kind)).status).toBe(200)
    expect(mocks.sendEventToTracking).not.toHaveBeenCalled()
  })

  it('fails the request on a lookup error so the queue can retry', async () => {
    mocks.skipQuery.mockRejectedValue(new Error('temporary database failure'))
    const response = await trigger(kind)
    expect(response.status).toBe(500)
    expect(mocks.sendEventToTracking).not.toHaveBeenCalled()
    // deploy closes its channel/version lookup client before the skip check.
    expect(mocks.closeClient).toHaveBeenCalledTimes(kind === 'deploy' ? 2 : 1)
  })
})

it('keeps deployment notifications restricted to public channels', async () => {
  mocks.publicChannel = false
  expect((await trigger('deploy')).status).toBe(200)
  expect(mocks.sendEventToTracking).not.toHaveBeenCalled()
})
