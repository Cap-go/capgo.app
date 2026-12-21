import { PGlite } from '@electric-sql/pglite'
import { Context } from 'hono'
import { Client } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  getPgExecutor: vi.fn(),
  getPgClient: vi.fn(),
  closeClient: vi.fn(),
  logPgError: vi.fn(),
  trackBentoEvent: vi.fn(),
  isOrgPlanStillValid: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgExecutor: mocks.getPgExecutor,
  getPgClient: mocks.getPgClient,
  closeClient: mocks.closeClient,
  logPgError: mocks.logPgError,
}))
vi.mock('../supabase/functions/_backend/utils/bento.ts', () => ({ trackBentoEvent: mocks.trackBentoEvent }))
vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({ cloudlog: vi.fn(), cloudlogErr: vi.fn(), serializeError: vi.fn() }))
vi.mock('../supabase/functions/_backend/utils/notification_plan_check.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/notification_plan_check.ts')>(),
  isOrgPlanStillValid: mocks.isOrgPlanStillValid,
}))

const { sendNotifOrgWithResult } = await import('../supabase/functions/_backend/utils/notifications.ts')
const orgId = '00000000-0000-4000-8000-000000000001'
const appId = 'com.example.recheck'
const cron = '0 0 * * 1'
let database: PGlite
const connection = new Client()
const context = new Context(new Request('https://example.com/notifications'))
// The caller passes a replica client; the recheck must use the primary client opened by sendNotifOrgWithResult.
const replicaClient = { name: 'replica' } as any
const primaryClient = { name: 'primary' } as any

beforeAll(async () => {
  database = await PGlite.create()
  await database.exec(`CREATE TABLE public.notifications (
    created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
    last_send_at timestamptz NOT NULL DEFAULT now(), total_send bigint NOT NULL DEFAULT 1,
    owner_org uuid NOT NULL, event varchar(255) NOT NULL, uniq_id varchar(255) NOT NULL,
    UNIQUE(owner_org, event, uniq_id)
  )`)
}, 30_000)

afterAll(async () => database?.close())

function databaseClient() {
  return mockPgClient((sql, params) => database.query(sql, params as unknown[]) as Promise<{ rows: Record<string, unknown>[] }>)
}

beforeEach(async () => {
  vi.resetAllMocks()
  mocks.getPgClient.mockResolvedValue(connection)
  // Only the first lookup (read) goes through the replica client below; claims use the real database.
  mocks.getPgExecutor.mockReturnValue(Object.assign(databaseClient(), primaryClient))
  mocks.closeClient.mockResolvedValue(undefined)
  mocks.trackBentoEvent.mockResolvedValue(true)
  await database.exec('TRUNCATE public.notifications')
})

function send(eventName: string) {
  const readClient = Object.assign(databaseClient(), replicaClient)
  return sendNotifOrgWithResult(context, eventName, { app_id: appId }, orgId, appId, cron, 'owner@example.com', readClient)
}

async function notificationRows() {
  const result = await database.query<{ count: number }>('SELECT count(*)::int AS count FROM public.notifications')
  return result.rows[0]!.count
}

describe('sendNotifOrgWithResult payment recheck', () => {
  it('drops a missing payment notice and releases the claim when the org already has a valid plan', async () => {
    mocks.isOrgPlanStillValid.mockResolvedValue(true)

    const result = await send('org:missing_payment')

    expect(result).toEqual({ sent: false, skipped: 'plan_valid' })
    expect(mocks.trackBentoEvent).not.toHaveBeenCalled()
    expect(await notificationRows()).toBe(0)
  })

  it('leaves an existing claim untouched when the org already has a valid plan', async () => {
    await database.query(
      "INSERT INTO public.notifications(owner_org, event, uniq_id, last_send_at, total_send) VALUES ($1, 'org:missing_payment', $2, '2026-01-01 00:00:00+00', 3)",
      [orgId, appId],
    )
    mocks.isOrgPlanStillValid.mockResolvedValue(true)

    const result = await send('org:missing_payment')

    expect(result).toEqual({ sent: false, skipped: 'plan_valid' })
    expect(mocks.trackBentoEvent).not.toHaveBeenCalled()
    const row = await database.query<{ count: number }>('SELECT total_send::int AS count FROM public.notifications')
    expect(row.rows).toEqual([{ count: 3 }])
  })

  it('rechecks the plan with the primary client, not the replica client', async () => {
    mocks.isOrgPlanStillValid.mockResolvedValue(false)

    await send('org:missing_payment')

    expect(mocks.getPgClient).toHaveBeenCalledWith(context)
    expect(mocks.isOrgPlanStillValid).toHaveBeenCalledTimes(1)
    const [, client, org, app] = mocks.isOrgPlanStillValid.mock.calls[0]!
    expect(client.name).toBe('primary')
    expect(client.name).not.toBe('replica')
    expect([org, app]).toEqual([orgId, appId])
  })

  it('still sends a missing payment notice while the plan is not valid', async () => {
    mocks.isOrgPlanStillValid.mockResolvedValue(false)

    const result = await send('org:missing_payment')

    expect(result.sent).toBe(true)
    expect(mocks.trackBentoEvent).toHaveBeenCalledTimes(1)
    expect(await notificationRows()).toBe(1)
  })

  it('does not recheck other events', async () => {
    mocks.isOrgPlanStillValid.mockResolvedValue(true)

    const result = await send('user:plugin_issue')

    expect(result.sent).toBe(true)
    expect(mocks.isOrgPlanStillValid).not.toHaveBeenCalled()
  })
})
