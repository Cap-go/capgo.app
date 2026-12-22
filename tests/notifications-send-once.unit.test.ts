import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgExecutor } from './support/reylo-mock-client.ts'

const ORG_ID = '00000000-0000-4000-8000-000000000123'

const {
  closeClientMock,
  cloudlogMock,
  getPgExecutorMock,
  getPgClientMock,
  isOrgPlanStillValidMock,
  logPgErrorMock,
  trackBentoEventMock,
} = vi.hoisted(() => ({
  closeClientMock: vi.fn(),
  cloudlogMock: vi.fn(),
  getPgExecutorMock: vi.fn(),
  getPgClientMock: vi.fn(),
  isOrgPlanStillValidMock: vi.fn(),
  logPgErrorMock: vi.fn(),
  trackBentoEventMock: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/bento.ts', () => ({
  trackBentoEvent: trackBentoEventMock,
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: cloudlogMock,
  cloudlogErr: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', async () => {
  const actual = await vi.importActual<typeof import('../supabase/functions/_backend/utils/pg.ts')>('../supabase/functions/_backend/utils/pg.ts')
  return {
    ...actual,
    closeClient: closeClientMock,
    getPgExecutor: getPgExecutorMock,
    getPgClient: getPgClientMock,
    logPgError: logPgErrorMock,
  }
})

vi.mock('../supabase/functions/_backend/utils/notification_plan_check.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/notification_plan_check.ts')>(),
  isOrgPlanStillValid: isOrgPlanStillValidMock,
}))

function createContext() {
  return {
    get: (key: string) => key === 'requestId' ? 'request-id' : undefined,
  } as any
}

function createWriteClient(options?: { deleteError?: Error }) {
  const deleteMock = vi.fn()
  const whereMock = vi.fn()
  const insertMock = vi.fn().mockResolvedValue([{ ok: 1 }])
  const updateMock = vi.fn()
  const updateSetMock = vi.fn()
  const client = mockPgExecutor(async (sql: string, params?: readonly unknown[]) => {
    const paramList = params ? [...params] : []
    if (sql.includes('INSERT INTO public.notifications')) {
      expect(sql).toContain('ON CONFLICT (owner_org, event, uniq_id) DO NOTHING')
      return { rows: await insertMock(paramList) }
    }
    if (sql.includes('DELETE FROM public.notifications')) {
      deleteMock()
      expect(sql).toContain('owner_org = $3')
      whereMock(paramList)
      if (options?.deleteError)
        throw options.deleteError
      return { rows: [] }
    }
    if (!sql.includes('UPDATE public.notifications'))
      throw new Error(`Unexpected query: ${sql}`)
    updateMock()
    updateSetMock(paramList.slice(0, 2))
    return { rows: [{ ok: 1 }] }
  }) as any
  return { client, insertMock, deleteMock, whereMock, deleteWhereMock: whereMock, updateMock, updateSetMock }
}

function createReadClient(notification: { last_send_at: Date, total_send: number } | null) {
  return {
    client: mockPgExecutor(async () => ({
      rows: notification ? [{ ...notification, last_send_at_exact: notification.last_send_at.toISOString() }] : [],
    })) as any,
  }
}

describe.sequential('sendNotifOrgOnce', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.resetModules()
  })

  it('deletes the recipient claim when Bento throws', async () => {
    trackBentoEventMock.mockRejectedValue(new Error('bento exploded'))
    const { client, deleteMock, whereMock } = createWriteClient()

    const { sendNotifOrgOnce } = await import('../supabase/functions/_backend/utils/notifications.ts')

    const sent = await sendNotifOrgOnce(
      createContext(),
      'user:need_onboarding',
      { org_id: ORG_ID },
      ORG_ID,
      'org-123:recipient',
      'billing@example.com',
      {} as any,
      client,
    )

    expect(sent).toEqual({ sent: false, cleanupFailed: false })
    expect(deleteMock).toHaveBeenCalledTimes(1)
    expect(whereMock).toHaveBeenCalledTimes(1)
    expect(logPgErrorMock).toHaveBeenCalledWith(
      expect.anything(),
      'sendNotifOrgOnce',
      expect.any(Error),
    )
  })

  it('records a delivery marker only after Bento accepts the send when asked to', async () => {
    trackBentoEventMock.mockResolvedValue(true)
    const { client, insertMock: valuesMock } = createWriteClient()

    const { sendNotifOrgOnce } = await import('../supabase/functions/_backend/utils/notifications.ts')
    const send = (options?: { recordDelivery?: boolean }) => sendNotifOrgOnce(
      createContext(),
      'org:apps_will_be_deleted',
      { org_id: ORG_ID },
      ORG_ID,
      'retention:app_deletion_warning:2026-01-01T00:00:00Z:recipient',
      'billing@example.com',
      {} as any,
      client,
      options,
    )

    await expect(send()).resolves.toEqual({ sent: true, cleanupFailed: false })
    expect(valuesMock).toHaveBeenCalledTimes(1)

    valuesMock.mockClear()
    await expect(send({ recordDelivery: true })).resolves.toEqual({ sent: true, cleanupFailed: false })
    expect(valuesMock).toHaveBeenCalledTimes(2)
    expect(valuesMock).toHaveBeenLastCalledWith(expect.arrayContaining([
      'retention:app_deletion_warning:2026-01-01T00:00:00Z:recipient:delivered',
    ]))

    valuesMock.mockClear()
    trackBentoEventMock.mockResolvedValue(false)
    await expect(send({ recordDelivery: true })).resolves.toEqual({ sent: false, cleanupFailed: false })
    expect(valuesMock).toHaveBeenCalledTimes(1)
  })

  it('still reports a sent email when the delivery marker write fails', async () => {
    trackBentoEventMock.mockResolvedValue(true)
    const { client, deleteMock, insertMock } = createWriteClient()
    insertMock
      .mockResolvedValueOnce([{ ok: 1 }])
      .mockRejectedValueOnce(new Error('marker write failed'))

    const { sendNotifOrgOnce } = await import('../supabase/functions/_backend/utils/notifications.ts')
    const sent = await sendNotifOrgOnce(
      createContext(),
      'org:apps_will_be_deleted',
      { org_id: ORG_ID },
      ORG_ID,
      'retention:app_deletion_warning:2026-01-01T00:00:00Z:recipient',
      'billing@example.com',
      {} as any,
      client,
      { recordDelivery: true },
    )

    expect(sent).toEqual({ sent: true, cleanupFailed: false })
    expect(deleteMock).not.toHaveBeenCalled()
    expect(logPgErrorMock).toHaveBeenCalledWith(expect.anything(), 'sendNotifOrgOnce delivery marker', expect.any(Error))
  })

  it('surfaces cleanup failure when the recipient claim cannot be deleted', async () => {
    trackBentoEventMock.mockResolvedValue(false)
    const { client } = createWriteClient({ deleteError: new Error('delete exploded') })

    const { sendNotifOrgOnce } = await import('../supabase/functions/_backend/utils/notifications.ts')

    const sent = await sendNotifOrgOnce(
      createContext(),
      'user:need_onboarding',
      { org_id: ORG_ID },
      ORG_ID,
      'org-123:recipient',
      'billing@example.com',
      {} as any,
      client,
    )

    expect(sent).toEqual({ sent: false, cleanupFailed: true })
    expect(logPgErrorMock).toHaveBeenCalledWith(
      expect.anything(),
      'sendNotifOrgOnce cleanup',
      expect.any(Error),
    )
  })
})

describe.sequential('sendNotifOrg', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.resetModules()
    isOrgPlanStillValidMock.mockResolvedValue(false)
  })

  it('deletes the first-send claim when Bento returns false', async () => {
    trackBentoEventMock.mockResolvedValue(false)
    const readClient = createReadClient(null)
    const writeClient = createWriteClient()
    const pgClient = { id: 'pg-client' }
    getPgClientMock.mockReturnValue(pgClient)
    getPgExecutorMock.mockReturnValue(writeClient.client)
    closeClientMock.mockResolvedValue(undefined)

    const { sendNotifOrg } = await import('../supabase/functions/_backend/utils/notifications.ts')

    const sent = await sendNotifOrg(
      createContext(),
      'org:missing_payment',
      { org_id: ORG_ID },
      ORG_ID,
      'org-123:billing',
      '0 0 * * *',
      'billing@example.com',
      readClient.client,
    )

    expect(sent).toBe(false)
    expect(isOrgPlanStillValidMock).toHaveBeenCalledWith(expect.anything(), writeClient.client, ORG_ID, 'org-123:billing')
    expect(writeClient.insertMock).toHaveBeenCalledTimes(1)
    expect(writeClient.deleteMock).toHaveBeenCalledTimes(1)
    expect(writeClient.deleteWhereMock).toHaveBeenCalledTimes(1)
    expect(writeClient.updateMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), pgClient)
  })

  it('restores the previous send claim when Bento returns false after an update claim', async () => {
    trackBentoEventMock.mockResolvedValue(false)
    const previousLastSendAt = new Date('2026-01-01T00:00:00.000Z')
    const readClient = createReadClient({ last_send_at: previousLastSendAt, total_send: 3 })
    const writeClient = createWriteClient()
    const pgClient = { id: 'pg-client' }
    getPgClientMock.mockReturnValue(pgClient)
    getPgExecutorMock.mockReturnValue(writeClient.client)
    closeClientMock.mockResolvedValue(undefined)

    const { sendNotifOrg } = await import('../supabase/functions/_backend/utils/notifications.ts')

    const sent = await sendNotifOrg(
      createContext(),
      'org:missing_payment',
      { org_id: ORG_ID },
      ORG_ID,
      'org-123:billing',
      '0 0 * * *',
      'billing@example.com',
      readClient.client,
    )

    expect(sent).toBe(false)
    expect(isOrgPlanStillValidMock).toHaveBeenCalledWith(expect.anything(), writeClient.client, ORG_ID, 'org-123:billing')
    expect(writeClient.updateMock).toHaveBeenCalledTimes(2)
    expect(writeClient.updateSetMock).toHaveBeenNthCalledWith(2, [previousLastSendAt.toISOString(), 3])
    expect(writeClient.deleteMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), pgClient)
  })
})
