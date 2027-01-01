import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgExecutor } from './support/reylo-mock-client.ts'

const ORG_ID = '00000000-0000-4000-8000-000000000123'
const TEST_ORG_ID = '00000000-0000-4000-8000-000000000124'
const ADMIN_1_ID = '00000000-0000-4000-8000-000000000201'
const ADMIN_2_ID = '00000000-0000-4000-8000-000000000202'

const {
  claimNotifOrgOnceMock,
  closeClientMock,
  cloudlogMock,
  getPgExecutorMock,
  getPgClientMock,
  hasNotifOrgClaimMock,
  isBentoConfiguredMock,
  logPgErrorMock,
  sendNotifOrgMock,
  sendNotifOrgOnceMock,
  trackBentoEventBatchMock,
} = vi.hoisted(() => ({
  closeClientMock: vi.fn(),
  claimNotifOrgOnceMock: vi.fn(),
  cloudlogMock: vi.fn(),
  getPgExecutorMock: vi.fn(),
  getPgClientMock: vi.fn(),
  hasNotifOrgClaimMock: vi.fn(),
  isBentoConfiguredMock: vi.fn(),
  logPgErrorMock: vi.fn(),
  sendNotifOrgMock: vi.fn(),
  sendNotifOrgOnceMock: vi.fn(),
  trackBentoEventBatchMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/bento.ts', () => ({
  isBentoConfigured: isBentoConfiguredMock,
  trackBentoEventBatch: trackBentoEventBatchMock,
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: cloudlogMock,
  cloudlogErr: vi.fn(),
  serializeError: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/notifications.ts', () => ({
  // Tests drive the boolean claim outcome; 'failed' passes through for write errors.
  claimNotifOrgOnceWithResult: async (...args: unknown[]) => {
    const result = await claimNotifOrgOnceMock(...args)
    return result === true ? 'claimed' : result === false ? 'already_claimed' : result
  },
  buildNotifDeliveryUniqId: (uniqId: string) => `${uniqId}:delivered`,
  hasNotifOrgClaim: hasNotifOrgClaimMock,
  sendNotifOrg: sendNotifOrgMock,
  sendNotifOrgOnce: sendNotifOrgOnceMock,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', async () => {
  const actual = await vi.importActual<typeof import('../backend/functions/_backend/utils/pg.ts')>('../backend/functions/_backend/utils/pg.ts')
  return {
    ...actual,
    closeClient: closeClientMock,
    getPgExecutor: getPgExecutorMock,
    getPgClient: getPgClientMock,
    logPgError: logPgErrorMock,
  }
})

const {
  orgEmailNotificationTestUtils,
  prepareEmailToOrgMembers,
  sendEmailBatchToOrgMembers,
  sendEmailToOrgMembers,
  sendNotifToOrgMembers,
  sendNotifToOrgMembersOnce,
  sendNotifToOrgMembersOnceWithResult,
} = await import('../backend/functions/_backend/utils/org_email_notifications.ts')

function createContext() {
  return {
    env: {},
    req: { header: () => undefined },
    get: (key: string) => key === 'requestId' ? 'request-id' : undefined,
  } as any
}

function createPgStub(options?: {
  adminUsers?: { id: string, email: string, email_preferences?: Record<string, boolean> }[]
  failTables?: string[]
  kind?: string
  managementEmail?: string
}) {
  const adminUsers = options?.adminUsers ?? []
  const failTables = new Set(options?.failTables ?? [])
  const kind = options?.kind
  const managementEmail = options?.managementEmail ?? 'billing@example.com'

  const getRowsForTable = (table: any): any[] => {
    if (table === 'orgs' && failTables.has('orgs'))
      throw new Error('orgs lookup failed')
    if (table === 'org_users' && failTables.has('org_users'))
      throw new Error('org_users lookup failed')
    if (table === 'role_bindings' && failTables.has('role_bindings'))
      throw new Error('role_bindings lookup failed')
    if (table === 'group_members' && failTables.has('group_members'))
      throw new Error('group_members lookup failed')
    if (table === 'users' && failTables.has('users'))
      throw new Error('users lookup failed')

    if (table === 'orgs') {
      return [{ management_email: managementEmail, email_preferences: { onboarding: true } }]
    }
    if (table === 'org_users') {
      return adminUsers.map(user => ({ user_id: user.id }))
    }
    if (
      table === 'role_bindings'
    ) {
      return adminUsers.map(user => ({ principal_id: user.id, expires_at: null }))
    }
    if (
      table === 'group_members'
    ) {
      return []
    }
    if (table === 'users') {
      return adminUsers.map(user => ({
        id: user.id,
        email: user.email,
        email_preferences: user.email_preferences ?? { onboarding: true },
      }))
    }

    return []
  }

  return Object.assign(
    mockPgExecutor(async (sql: string) => {
      const table = /FROM public\.(\w+)/i.exec(sql)?.[1]
      if (!table)
        throw new Error(`Unexpected query: ${sql}`)
      return { rows: getRowsForTable(table) }
    }),
    { kind },
  ) as any
}

function sendOnboardingOnce(client: unknown) {
  return sendNotifToOrgMembersOnce(
    createContext(),
    'user:need_onboarding',
    'onboarding',
    { org_id: ORG_ID },
    ORG_ID,
    ORG_ID,
    client as any,
  )
}

function sendRetentionOnceWithResult(client: unknown) {
  return sendNotifToOrgMembersOnceWithResult(
    createContext(),
    'org:apps_will_be_deleted',
    'onboarding',
    { org_id: ORG_ID },
    ORG_ID,
    'retention:app_deletion_warning:2026-01-01T00:00:00Z',
    client as any,
    'admins',
    { recordDelivery: true },
  )
}

function sendDowngradeOnceWithResult(client: unknown) {
  return sendNotifToOrgMembersOnceWithResult(
    createContext(),
    'device:downgrade_blocked',
    'device_error',
    { app_id: 'com.test.app' },
    ORG_ID,
    'com.test.app',
    client as any,
  )
}

describe('org email notification recipient selection', () => {
  it.concurrent('prefers the management email when it is eligible', () => {
    expect(
      orgEmailNotificationTestUtils.getEligibleEmailTargets(
        ['admin1@example.com', 'admin2@example.com'],
        'billing@example.com',
      ),
    ).toEqual({
      allEmails: ['admin1@example.com', 'admin2@example.com', 'billing@example.com'],
      primaryEmail: 'billing@example.com',
      additionalEmails: ['admin1@example.com', 'admin2@example.com'],
    })
  })

  it.concurrent('falls back to the first admin when the management email is not eligible', () => {
    expect(
      orgEmailNotificationTestUtils.getEligibleEmailTargets(
        ['admin1@example.com', 'admin2@example.com'],
        null,
      ),
    ).toEqual({
      allEmails: ['admin1@example.com', 'admin2@example.com'],
      primaryEmail: 'admin1@example.com',
      additionalEmails: ['admin2@example.com'],
    })
  })
})

describe('sendNotifToOrgMembersOnce', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    closeClientMock.mockResolvedValue(undefined)
    isBentoConfiguredMock.mockReturnValue(true)
    hasNotifOrgClaimMock.mockResolvedValue(false)
    getPgClientMock.mockReturnValue({ id: 'owned-pg-client' } as any)
    getPgExecutorMock.mockReturnValue(createPgStub({
      adminUsers: [{ id: ADMIN_1_ID, email: 'admin@example.com' }],
      kind: 'write-client',
    }))
  })

  it('closes its owned primary reader when recipient lookup returns no organization', async () => {
    getPgExecutorMock.mockReturnValue(createPgStub({ failTables: ['orgs'] }))
    await expect(sendEmailToOrgMembers(createContext(), 'user:need_onboarding', 'onboarding', {}, TEST_ORG_ID)).resolves.toBe(0)
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), { id: 'owned-pg-client' })
  })

  it('leaves an injected notification reader owned by its caller', async () => {
    await sendEmailToOrgMembers(createContext(), 'user:need_onboarding', 'onboarding', {}, TEST_ORG_ID, createPgStub({ failTables: ['orgs'] }))
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(closeClientMock).not.toHaveBeenCalled()
  })

  it.each(['orgs', 'role_bindings', 'users'])('strict report preparation rejects a failed %s lookup before any send', async (table) => {
    getPgExecutorMock.mockReturnValue(createPgStub({
      adminUsers: [{ id: ADMIN_1_ID, email: 'admin@example.com' }],
      failTables: [table],
    }))
    await expect(prepareEmailToOrgMembers(createContext(), 'bundle:install_stats_24h', 'deploy_stats_24h', TEST_ORG_ID, undefined, { requireCompleteRecipients: true })).rejects.toThrow('Email recipient resolution failed')
    expect(trackBentoEventBatchMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledOnce()
  })

  it('propagates a connection failure before preparing a delivery', async () => {
    getPgClientMock.mockRejectedValueOnce(new Error('connection unavailable'))
    await expect(prepareEmailToOrgMembers(createContext(), 'bundle:install_stats_24h', 'deploy_stats_24h', TEST_ORG_ID, undefined, { requireCompleteRecipients: true })).rejects.toThrow('connection unavailable')
    expect(trackBentoEventBatchMock).not.toHaveBeenCalled()
  })

  it('prepares 24h report recipients without sending and respects their preferences', async () => {
    getPgExecutorMock.mockReturnValue(createPgStub({
      managementEmail: '',
      adminUsers: [
        { id: ADMIN_1_ID, email: 'enabled@example.com', email_preferences: { deploy_stats_24h: true } },
        { id: ADMIN_2_ID, email: 'disabled@example.com', email_preferences: { deploy_stats_24h: false } },
      ],
    }))
    const delivery = await prepareEmailToOrgMembers(createContext(), 'bundle:install_stats_24h', 'deploy_stats_24h', TEST_ORG_ID, undefined, { requireCompleteRecipients: true })
    expect(trackBentoEventBatchMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledOnce()
    expect(delivery?.send({ install_count_24h: '10' })).toBe(1)
    expect(trackBentoEventBatchMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), [
      { email: 'enabled@example.com', event: 'bundle:install_stats_24h', data: { install_count_24h: '10' } },
    ])
  })

  it('batches all eligible recipients of prepareEmailToOrgMembers.send into one Bento batch call', async () => {
    getPgExecutorMock.mockReturnValue(createPgStub({
      managementEmail: 'billing@example.com',
      adminUsers: [
        { id: ADMIN_1_ID, email: 'admin1@example.com', email_preferences: { weekly_stats: true } },
        { id: ADMIN_2_ID, email: 'admin2@example.com', email_preferences: { weekly_stats: true } },
      ],
    }))
    const delivery = await prepareEmailToOrgMembers(createContext(), 'user:weekly_stats', 'weekly_stats', TEST_ORG_ID)
    expect(delivery?.send({ app_id: 'com.example.app' })).toBe(3)
    expect(trackBentoEventBatchMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), [
      { email: 'admin1@example.com', event: 'user:weekly_stats', data: { app_id: 'com.example.app' } },
      { email: 'admin2@example.com', event: 'user:weekly_stats', data: { app_id: 'com.example.app' } },
      { email: 'billing@example.com', event: 'user:weekly_stats', data: { app_id: 'com.example.app' } },
    ])
  })

  it('batches additional recipients in sendNotifToOrgMembers into one Bento batch call', async () => {
    sendNotifOrgMock.mockResolvedValueOnce(true)
    const pgDb = createPgStub({
      managementEmail: 'billing@example.com',
      adminUsers: [
        { id: ADMIN_1_ID, email: 'admin1@example.com', email_preferences: { usage_limit: true } },
        { id: ADMIN_2_ID, email: 'admin2@example.com', email_preferences: { usage_limit: true } },
      ],
    })
    await expect(sendNotifToOrgMembers(
      createContext(),
      'org:usage_limit',
      'usage_limit',
      { org_id: ORG_ID },
      ORG_ID,
      'uniq-1',
      '0 0 * * 1',
      pgDb,
    )).resolves.toBe(true)

    expect(sendNotifOrgMock).toHaveBeenCalledOnce()
    expect(trackBentoEventBatchMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), [
      { email: 'admin1@example.com', event: 'org:usage_limit', data: { org_id: ORG_ID } },
      { email: 'admin2@example.com', event: 'org:usage_limit', data: { org_id: ORG_ID } },
    ])
  })

  it('skips trackBentoEventBatch in sendNotifToOrgMembers when only primaryEmail is eligible', async () => {
    sendNotifOrgMock.mockResolvedValueOnce(true)
    const pgDb = createPgStub({
      managementEmail: 'billing@example.com',
      adminUsers: [],
    })
    await expect(sendNotifToOrgMembers(
      createContext(),
      'org:usage_limit',
      'usage_limit',
      { org_id: ORG_ID },
      ORG_ID,
      'uniq-2',
      '0 0 * * 1',
      pgDb,
    )).resolves.toBe(true)

    expect(sendNotifOrgMock).toHaveBeenCalledOnce()
    expect(trackBentoEventBatchMock).not.toHaveBeenCalled()
  })

  it('resolves multi-org reports with one shared PG client and sends one combined Bento batch', async () => {
    const orgA = ORG_ID
    const orgB = TEST_ORG_ID
    getPgExecutorMock.mockReturnValue(mockPgExecutor(async (sql: string, params?: readonly unknown[]) => {
      const table = /FROM public\.(\w+)/i.exec(sql)?.[1]
      if (table === 'orgs') {
        const id = String(params?.[0])
        return { rows: [{ management_email: id === orgA ? 'billing-a@example.com' : '', email_preferences: { weekly_stats: true } }] }
      }
      if (table === 'role_bindings') {
        const id = String(params?.[0])
        const principalType = String(params?.[1])
        if (principalType === 'group')
          return { rows: [] }
        return { rows: [{ principal_id: id === orgA ? ADMIN_1_ID : ADMIN_2_ID, expires_at: null }] }
      }
      if (table === 'users') {
        const raw = String(params?.[0] ?? '')
        const rows = []
        if (raw.includes(ADMIN_1_ID))
          rows.push({ id: ADMIN_1_ID, email: 'admin-a@example.com', email_preferences: { weekly_stats: true } })
        if (raw.includes(ADMIN_2_ID))
          rows.push({ id: ADMIN_2_ID, email: 'admin-b@example.com', email_preferences: { weekly_stats: true } })
        return { rows }
      }
      return { rows: [] }
    }))

    const total = await sendEmailBatchToOrgMembers(
      createContext(),
      'user:weekly_stats',
      'weekly_stats',
      [
        { orgId: orgA, eventData: { app_id: 'app.a1' } },
        { orgId: orgA, eventData: { app_id: 'app.a2' } },
        { orgId: orgB, eventData: { app_id: 'app.b1' } },
      ],
      undefined,
      { requireCompleteRecipients: true },
    )

    expect(total).toBe(5)
    expect(getPgClientMock).toHaveBeenCalledOnce()
    expect(closeClientMock).toHaveBeenCalledOnce()
    expect(trackBentoEventBatchMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), [
      { email: 'admin-a@example.com', event: 'user:weekly_stats', data: { app_id: 'app.a1' } },
      { email: 'billing-a@example.com', event: 'user:weekly_stats', data: { app_id: 'app.a1' } },
      { email: 'admin-a@example.com', event: 'user:weekly_stats', data: { app_id: 'app.a2' } },
      { email: 'billing-a@example.com', event: 'user:weekly_stats', data: { app_id: 'app.a2' } },
      { email: 'admin-b@example.com', event: 'user:weekly_stats', data: { app_id: 'app.b1' } },
    ])
  })

  it('fails closed in sendEmailBatchToOrgMembers without sending when any org lookup fails', async () => {
    getPgExecutorMock.mockReturnValue(createPgStub({ failTables: ['role_bindings'] }))

    await expect(sendEmailBatchToOrgMembers(
      createContext(),
      'user:weekly_stats',
      'weekly_stats',
      [{ orgId: ORG_ID, eventData: { app_id: 'app.a1' } }],
      undefined,
      { requireCompleteRecipients: true },
    )).rejects.toThrow('Email recipient resolution failed')

    expect(trackBentoEventBatchMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledOnce()
  })

  it('skips DB and Bento work in sendEmailBatchToOrgMembers when reports or recipients are empty', async () => {
    await expect(sendEmailBatchToOrgMembers(createContext(), 'user:weekly_stats', 'weekly_stats', [])).resolves.toBe(0)
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(trackBentoEventBatchMock).not.toHaveBeenCalled()

    getPgExecutorMock.mockReturnValue(createPgStub({ managementEmail: '', adminUsers: [] }))
    await expect(sendEmailBatchToOrgMembers(
      createContext(),
      'user:weekly_stats',
      'weekly_stats',
      [{ orgId: ORG_ID, eventData: { app_id: 'app.a1' } }],
    )).resolves.toBe(0)
    expect(trackBentoEventBatchMock).not.toHaveBeenCalled()
  })

  it('never runs overlapping queries on a single shared pg.Client across orgs or role binding lookups', async () => {
    let inFlight = 0
    let maxInFlight = 0
    let totalQueries = 0

    const sequentialOnlyClient = mockPgExecutor(async (sql: string, params?: readonly unknown[]) => {
      inFlight++
      totalQueries++
      if (inFlight > maxInFlight)
        maxInFlight = inFlight
      if (inFlight > 1)
        throw new Error(`Overlapping query on single pg.Client: ${sql}`)
      // Yield a macrotask/microtask boundary so any Promise.all / concurrent pool overlaps.
      await Promise.resolve()
      await Promise.resolve()
      try {
        const table = /FROM public\.(\w+)/i.exec(sql)?.[1]
        if (table === 'orgs')
          return { rows: [{ management_email: '', email_preferences: { weekly_stats: true } }] }
        if (table === 'role_bindings') {
          const principalType = String(params?.[1])
          return { rows: principalType === 'user' ? [{ principal_id: ADMIN_1_ID, expires_at: null }] : [] }
        }
        if (table === 'users')
          return { rows: [{ id: ADMIN_1_ID, email: 'admin@example.com', email_preferences: { weekly_stats: true } }] }
        return { rows: [] }
      }
      finally {
        inFlight--
      }
    })
    getPgExecutorMock.mockReturnValue(sequentialOnlyClient)
    trackBentoEventBatchMock.mockResolvedValueOnce(true)

    const sent = await sendEmailBatchToOrgMembers(
      createContext(),
      'user:weekly_stats',
      'weekly_stats',
      [
        { orgId: ORG_ID, eventData: { app_id: 'app.a1' } },
        { orgId: TEST_ORG_ID, eventData: { app_id: 'app.b1' } },
      ],
      undefined,
      { requireCompleteRecipients: true },
    )

    expect(sent).toBe(2)
    expect(totalQueries).toBe(8)
    expect(maxInFlight).toBe(1)
  })

  it('logs and returns 0 when sendEmailBatchToOrgMembers Bento delivery fails', async () => {
    trackBentoEventBatchMock.mockResolvedValueOnce(false)

    const sent = await sendEmailBatchToOrgMembers(
      createContext(),
      'user:weekly_stats',
      'weekly_stats',
      [{ orgId: ORG_ID, eventData: { app_id: 'app.a1' } }],
    )

    expect(sent).toBe(0)
    expect(cloudlogMock).toHaveBeenCalledWith(expect.objectContaining({
      message: 'sendEmailBatchToOrgMembers: delivery failed',
      eventName: 'user:weekly_stats',
      totalEvents: 2,
    }))
  })

  it('throws on retryable explicit rejection when retryOnExplicitRejection is enabled, but does not throw on partial/ambiguous failure', async () => {
    trackBentoEventBatchMock.mockImplementationOnce(async (_c, _events, _signal, options) => {
      options?.onOutcome?.({
        acceptedChunks: 0,
        acceptedEvents: 0,
        failedChunks: 1,
        failedEvents: 2,
        retryable: true,
        rejection: 'HTTP 429',
      })
      return false
    })

    const { onError } = await import('../backend/functions/_backend/utils/on_error.ts')
    const app = new Hono()
    app.onError(onError('cron_email'))
    app.post('/triggers/cron_email', async (c) => {
      await sendEmailBatchToOrgMembers(
        c,
        'user:weekly_stats',
        'weekly_stats',
        [{ orgId: ORG_ID, eventData: { app_id: 'app.a1' } }],
        undefined,
        { requireCompleteRecipients: true, retryOnExplicitRejection: true },
      )
      return c.json({ status: 'ok' })
    })
    const response = await app.request('/triggers/cron_email', {
      method: 'POST',
      headers: {
        'x-capgo-queue-name': 'cron_email',
        'x-capgo-queue-read-count': '1',
        'x-capgo-queue-max-reads': '5',
      },
    })
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'bento_batch_rejected',
      message: 'Bento batch delivery rejected before acceptance for user:weekly_stats (HTTP 429)',
      moreInfo: {},
    })

    trackBentoEventBatchMock.mockImplementationOnce(async (_c, _events, _signal, options) => {
      options?.onOutcome?.({
        acceptedChunks: 1,
        acceptedEvents: 1,
        failedChunks: 1,
        failedEvents: 1,
        retryable: false,
      })
      return false
    })

    await expect(sendEmailBatchToOrgMembers(
      createContext(),
      'user:weekly_stats',
      'weekly_stats',
      [{ orgId: ORG_ID, eventData: { app_id: 'app.a1' } }],
      undefined,
      { requireCompleteRecipients: true, retryOnExplicitRejection: true },
    )).resolves.toBe(1)
  })

  it('forwards totalTimeoutMs and returns accepted count without throwing when a batch stops mid-way at the deadline', async () => {
    trackBentoEventBatchMock.mockImplementationOnce(async (_c, _events, _signal, options) => {
      options?.onOutcome?.({
        acceptedChunks: 1,
        acceptedEvents: 1000,
        failedChunks: 2,
        failedEvents: 1500,
        retryable: false,
      })
      return false
    })

    const sent = await sendEmailBatchToOrgMembers(
      createContext(),
      'user:weekly_stats',
      'weekly_stats',
      [{ orgId: ORG_ID, eventData: { app_id: 'app.a1' } }],
      undefined,
      {
        requireCompleteRecipients: true,
        retryOnExplicitRejection: true,
        totalTimeoutMs: 25_000,
      },
    )

    expect(sent).toBe(1000)
    expect(trackBentoEventBatchMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Array),
      undefined,
      expect.objectContaining({
        totalTimeoutMs: 25_000,
        onOutcome: expect.any(Function),
      }),
    )
    expect(cloudlogMock).toHaveBeenCalledWith(expect.objectContaining({
      message: 'sendEmailBatchToOrgMembers: delivery failed',
      eventName: 'user:weekly_stats',
      acceptedEvents: 1000,
      failedEvents: 1500,
      retryable: false,
    }))
  })

  it('logs background Bento batch failure from prepareEmailToOrgMembers.send', async () => {
    trackBentoEventBatchMock.mockResolvedValueOnce(false)
    const delivery = await prepareEmailToOrgMembers(createContext(), 'user:weekly_stats', 'weekly_stats', TEST_ORG_ID)
    expect(delivery?.send({ app_id: 'com.example.app' })).toBe(2)

    await Promise.resolve()
    await Promise.resolve()

    expect(cloudlogMock).toHaveBeenCalledWith(expect.objectContaining({
      message: 'orgEmailNotifications: background Bento batch delivery failed',
      caller: 'sendEmailToOrgMembers',
      eventName: 'user:weekly_stats',
      totalEvents: 2,
    }))
  })

  it('treats an existing org-level claim as already delivered without sending recipients again', async () => {
    hasNotifOrgClaimMock.mockResolvedValue(true)

    const sent = await sendOnboardingOnce({})

    expect(sent).toBe(false)
    expect(hasNotifOrgClaimMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'write-client' }),
      'user:need_onboarding',
      ORG_ID,
      ORG_ID,
    )
    expect(sendNotifOrgOnceMock).not.toHaveBeenCalled()
    expect(claimNotifOrgOnceMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), { id: 'owned-pg-client' })
  })
  it('reports an existing org-level claim as terminal and a failed claim lookup as retryable', async () => {
    const send = () => sendDowngradeOnceWithResult({})

    hasNotifOrgClaimMock.mockResolvedValue(true)
    await expect(send()).resolves.toBe('already_claimed')

    hasNotifOrgClaimMock.mockResolvedValue(null)
    await expect(send()).resolves.toBe('failed')
    expect(sendNotifOrgOnceMock).not.toHaveBeenCalled()
  })

  it('keeps org lookup failures retryable instead of reporting a missing org', async () => {
    getPgExecutorMock.mockReturnValue(createPgStub({ failTables: ['orgs'], kind: 'write-client' }))

    await expect(sendDowngradeOnceWithResult({})).resolves.toBe('failed')
    expect(claimNotifOrgOnceMock).not.toHaveBeenCalled()
  })

  it('keeps org claim write failures retryable and reports duplicate claims as terminal', async () => {
    hasNotifOrgClaimMock
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    const send = () => sendDowngradeOnceWithResult(createPgStub())

    claimNotifOrgOnceMock.mockResolvedValue('failed')
    await expect(send()).resolves.toBe('failed')

    hasNotifOrgClaimMock
      .mockReset()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    claimNotifOrgOnceMock.mockResolvedValue(false)
    await expect(send()).resolves.toBe('already_claimed')
  })

  it('fails closed when the org-level claim lookup errors', async () => {
    hasNotifOrgClaimMock.mockResolvedValue(null)

    const sent = await sendOnboardingOnce({})

    expect(sent).toBe(false)
    expect(sendNotifOrgOnceMock).not.toHaveBeenCalled()
    expect(claimNotifOrgOnceMock).not.toHaveBeenCalled()
    expect(cloudlogMock).toHaveBeenCalledWith(expect.objectContaining({
      message: 'sendNotifToOrgMembersOnce: org claim lookup failed',
      orgId: ORG_ID,
      uniqId: ORG_ID,
    }))
  })

  it('backfills the org-level claim once all recipient claims already exist', async () => {
    hasNotifOrgClaimMock
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    claimNotifOrgOnceMock.mockResolvedValue(true)

    const sent = await sendOnboardingOnce(createPgStub())

    expect(sent).toBe(true)
    expect(sendNotifOrgOnceMock).not.toHaveBeenCalled()
    expect(claimNotifOrgOnceMock).toHaveBeenCalledWith(
      expect.anything(),
      'user:need_onboarding',
      ORG_ID,
      ORG_ID,
      expect.anything(),
    )
    expect(hasNotifOrgClaimMock).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({ kind: 'write-client' }),
      'user:need_onboarding',
      ORG_ID,
      expect.any(String),
    )
  })

  it('returns false when recipient claims exist but the org-level backfill claim fails', async () => {
    hasNotifOrgClaimMock
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    claimNotifOrgOnceMock.mockResolvedValue(false)

    const sent = await sendOnboardingOnce(createPgStub())

    expect(sent).toBe(false)
    expect(sendNotifOrgOnceMock).not.toHaveBeenCalled()
    expect(claimNotifOrgOnceMock).toHaveBeenCalledWith(
      expect.anything(),
      'user:need_onboarding',
      ORG_ID,
      ORG_ID,
      expect.anything(),
    )
  })

  it('does not write the org-level claim when any unsent recipient is not already claimed', async () => {
    sendNotifOrgOnceMock
      .mockResolvedValueOnce({ sent: true, cleanupFailed: false })
      .mockResolvedValueOnce({ sent: false, cleanupFailed: false })
    hasNotifOrgClaimMock
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)

    const sent = await sendOnboardingOnce(createPgStub({
      adminUsers: [{ id: ADMIN_1_ID, email: 'admin@example.com' }],
    }))

    expect(sent).toBe(false)
    expect(sendNotifOrgOnceMock).toHaveBeenCalledTimes(2)
    expect(claimNotifOrgOnceMock).not.toHaveBeenCalled()
  })

  it('does not write the org-level claim when recipient cleanup fails', async () => {
    sendNotifOrgOnceMock.mockResolvedValue({ sent: false, cleanupFailed: true })

    const sent = await sendOnboardingOnce(createPgStub())

    expect(sent).toBe(false)
    expect(hasNotifOrgClaimMock).toHaveBeenCalledTimes(3)
    expect(claimNotifOrgOnceMock).not.toHaveBeenCalled()
    expect(cloudlogMock).toHaveBeenCalledWith(expect.objectContaining({
      message: 'sendNotifToOrgMembersOnce: recipient cleanup failed',
      cleanupFailedRecipients: ['billing@example.com', 'admin@example.com'],
    }))
  })

  it('reads one-time recipients from the primary client before finalizing the org claim', async () => {
    const primaryClient = createPgStub({
      adminUsers: [{ id: ADMIN_1_ID, email: 'admin@example.com' }],
      managementEmail: '',
      kind: 'write-client',
    })
    getPgExecutorMock.mockReturnValue(primaryClient)
    claimNotifOrgOnceMock.mockResolvedValue(true)
    sendNotifOrgOnceMock.mockResolvedValue({ sent: true, cleanupFailed: false })

    const sent = await sendOnboardingOnce(createPgStub())

    expect(sent).toBe(true)
    expect(sendNotifOrgOnceMock).toHaveBeenCalledTimes(1)
    expect(sendNotifOrgOnceMock).toHaveBeenCalledWith(
      expect.anything(),
      'user:need_onboarding',
      { org_id: ORG_ID },
      ORG_ID,
      expect.any(String),
      'admin@example.com',
      expect.anything(),
      primaryClient,
      { recordDelivery: false },
    )
    expect(claimNotifOrgOnceMock).toHaveBeenCalledWith(
      expect.anything(),
      'user:need_onboarding',
      ORG_ID,
      ORG_ID,
      primaryClient,
    )
  })

  it('fails closed when recipient discovery is incomplete on the one-time path', async () => {
    const primaryClient = createPgStub({
      adminUsers: [{ id: ADMIN_1_ID, email: 'admin@example.com' }],
      failTables: ['role_bindings'],
      kind: 'write-client',
    })
    getPgExecutorMock.mockReturnValue(primaryClient)

    const sent = await sendOnboardingOnce(createPgStub())

    expect(sent).toBe(false)
    expect(sendNotifOrgOnceMock).not.toHaveBeenCalled()
    expect(claimNotifOrgOnceMock).not.toHaveBeenCalled()
    expect(cloudlogMock).toHaveBeenCalledWith(expect.objectContaining({
      message: 'sendNotifToOrgMembersOnce: recipient resolution failed',
      orgId: ORG_ID,
    }))
  })

  describe('with recordDelivery', () => {
    it('asks each recipient send to record a delivery marker', async () => {
      sendNotifOrgOnceMock.mockResolvedValue({ sent: true, cleanupFailed: false })
      claimNotifOrgOnceMock.mockResolvedValue(true)

      await expect(sendRetentionOnceWithResult(createPgStub())).resolves.toBe('sent')

      expect(sendNotifOrgOnceMock).toHaveBeenCalledTimes(2)
      for (const call of sendNotifOrgOnceMock.mock.calls)
        expect(call[8]).toEqual({ recordDelivery: true })
      expect(claimNotifOrgOnceMock).toHaveBeenCalledWith(
        expect.anything(),
        'org:apps_will_be_deleted',
        ORG_ID,
        'retention:app_deletion_warning:2026-01-01T00:00:00Z',
        expect.anything(),
      )
    })

    it('does not backfill the org claim from recipient claims that have no delivery marker', async () => {
      // Org claim missing, both recipient claims present (a failed send may
      // have left them behind), no delivery markers.
      hasNotifOrgClaimMock.mockImplementation(async (_c: unknown, _client: unknown, _event: string, _org: string, uniqId: string) => {
        if (uniqId === 'retention:app_deletion_warning:2026-01-01T00:00:00Z')
          return false
        return !uniqId.endsWith(':delivered')
      })

      await expect(sendRetentionOnceWithResult(createPgStub())).resolves.toBe('already_claimed')

      expect(sendNotifOrgOnceMock).not.toHaveBeenCalled()
      expect(claimNotifOrgOnceMock).not.toHaveBeenCalled()
    })

    it('backfills the org claim when an earlier send recorded its delivery', async () => {
      hasNotifOrgClaimMock.mockImplementation(async (_c: unknown, _client: unknown, _event: string, _org: string, uniqId: string) =>
        uniqId !== 'retention:app_deletion_warning:2026-01-01T00:00:00Z')
      claimNotifOrgOnceMock.mockResolvedValue(true)

      await expect(sendRetentionOnceWithResult(createPgStub())).resolves.toBe('sent')

      expect(sendNotifOrgOnceMock).not.toHaveBeenCalled()
      expect(claimNotifOrgOnceMock).toHaveBeenCalledWith(
        expect.anything(),
        'org:apps_will_be_deleted',
        ORG_ID,
        'retention:app_deletion_warning:2026-01-01T00:00:00Z',
        expect.anything(),
      )
    })

    it('stays retryable when a delivery marker lookup fails', async () => {
      hasNotifOrgClaimMock.mockImplementation(async (_c: unknown, _client: unknown, _event: string, _org: string, uniqId: string) => {
        if (uniqId === 'retention:app_deletion_warning:2026-01-01T00:00:00Z')
          return false
        return uniqId.endsWith(':delivered') ? null : true
      })

      await expect(sendRetentionOnceWithResult(createPgStub())).resolves.toBe('failed')
      expect(claimNotifOrgOnceMock).not.toHaveBeenCalled()
    })

    it('claims a distinct no-recipient id so it never reads as a delivered warning', async () => {
      getPgExecutorMock.mockReturnValue(createPgStub({ managementEmail: '', kind: 'write-client' }))
      claimNotifOrgOnceMock.mockResolvedValue(true)

      await expect(sendRetentionOnceWithResult(createPgStub())).resolves.toBe('no_recipients')

      expect(claimNotifOrgOnceMock).toHaveBeenCalledWith(
        expect.anything(),
        'org:apps_will_be_deleted',
        ORG_ID,
        'retention:app_deletion_warning:2026-01-01T00:00:00Z:no_recipients',
        expect.anything(),
      )
    })

    async function expectedRecipientUniqId(uniqId: string, email: string) {
      const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email.trim().toLowerCase()))
      const hash = Array.from(new Uint8Array(hashBuffer)).map(byte => byte.toString(16).padStart(2, '0')).join('')
      return `${uniqId}:${hash}`
    }

    it('does not backfill the org claim when only some recipients have a delivery marker', async () => {
      const primaryUniqId = await expectedRecipientUniqId(
        'retention:app_deletion_warning:2026-01-01T00:00:00Z',
        'billing@example.com',
      )
      hasNotifOrgClaimMock.mockImplementation(async (_c: unknown, _client: unknown, _event: string, _org: string, uniqId: string) => {
        if (uniqId === 'retention:app_deletion_warning:2026-01-01T00:00:00Z')
          return false
        if (uniqId === `${primaryUniqId}:delivered`)
          return true
        return !uniqId.endsWith(':delivered')
      })

      await expect(sendRetentionOnceWithResult(createPgStub())).resolves.toBe('already_claimed')

      expect(sendNotifOrgOnceMock).not.toHaveBeenCalled()
      expect(claimNotifOrgOnceMock).not.toHaveBeenCalled()
    })

    it('does not write the org claim when another claimed recipient has no delivery marker yet', async () => {
      const primaryUniqId = await expectedRecipientUniqId(
        'retention:app_deletion_warning:2026-01-01T00:00:00Z',
        'billing@example.com',
      )
      hasNotifOrgClaimMock.mockImplementation(async (_c: unknown, _client: unknown, _event: string, _org: string, uniqId: string) => {
        if (uniqId === 'retention:app_deletion_warning:2026-01-01T00:00:00Z')
          return false
        if (uniqId === primaryUniqId)
          return false
        return !uniqId.endsWith(':delivered')
      })
      sendNotifOrgOnceMock.mockResolvedValue({ sent: true, cleanupFailed: false })

      await expect(sendRetentionOnceWithResult(createPgStub())).resolves.toBe('sent')

      expect(sendNotifOrgOnceMock).toHaveBeenCalledTimes(1)
      expect(claimNotifOrgOnceMock).not.toHaveBeenCalled()
    })

    it('keeps concurrent multi-recipient stage sends retryable when one recipient fails while another app runs', async () => {
      const stageUniqId = 'legacy-channel-shutdown:2027-03-31:90d'
      const claims = new Set<string>()
      let releaseSecondRecipient!: () => void
      const secondRecipientInFlight = new Promise<void>((resolve) => {
        releaseSecondRecipient = resolve
      })
      let markSecondRecipientStarted!: () => void
      const secondRecipientStarted = new Promise<void>((resolve) => {
        markSecondRecipientStarted = resolve
      })
      let secondRecipientAttempts = 0
      const deliveredEmails: string[] = []

      hasNotifOrgClaimMock.mockImplementation(async (_c: unknown, _client: unknown, _event: string, _org: string, uniqId: string) =>
        claims.has(uniqId))
      claimNotifOrgOnceMock.mockImplementation(async (_c: unknown, _event: string, _org: string, uniqId: string) => {
        if (claims.has(uniqId))
          return false
        claims.add(uniqId)
        return true
      })
      sendNotifOrgOnceMock.mockImplementation(async (_c: unknown, _event: string, _data: unknown, _org: string, recipientUniqId: string, email: string) => {
        if (claims.has(recipientUniqId))
          return { sent: false, cleanupFailed: false }
        claims.add(recipientUniqId)
        if (email === 'admin@example.com') {
          secondRecipientAttempts++
          if (secondRecipientAttempts === 1) {
            markSecondRecipientStarted()
            await secondRecipientInFlight
            // Simulate failed Bento send: claim cleaned up, no delivery marker written.
            claims.delete(recipientUniqId)
            return { sent: false, cleanupFailed: false }
          }
        }
        claims.add(`${recipientUniqId}:delivered`)
        deliveredEmails.push(email)
        return { sent: true, cleanupFailed: false }
      })

      const sendForApp = (appId: string) => sendNotifToOrgMembersOnceWithResult(
        createContext(),
        'plugin:legacy_channel_upgrade',
        'channel_self_rejected',
        { app_id: appId },
        ORG_ID,
        stageUniqId,
        createPgStub(),
        'admins',
        { recordDelivery: true },
      )

      const appAPromise = sendForApp('com.example.one')
      await secondRecipientStarted

      // App B races while recipient 1 is delivered and recipient 2 is in-flight without a delivery marker.
      await expect(sendForApp('com.example.two')).resolves.toBe('already_claimed')
      expect(claims.has(stageUniqId)).toBe(false)

      releaseSecondRecipient()
      await expect(appAPromise).resolves.toBe('failed')
      expect(claims.has(stageUniqId)).toBe(false)

      // Retry skips already-delivered recipient 1, delivers recipient 2, and claims the org stage.
      await expect(sendForApp('com.example.one')).resolves.toBe('sent')
      expect(claims.has(stageUniqId)).toBe(true)
      expect(deliveredEmails.sort()).toEqual(['admin@example.com', 'billing@example.com'])
    })
  })

  it('sends to multiple recipients concurrently with bounded concurrency while preserving order', async () => {
    const adminUsers = Array.from({ length: 10 }, (_, index) => ({
      id: `admin-${index}`,
      email: `admin${index}@example.com`,
    }))
    getPgExecutorMock.mockReturnValue(createPgStub({
      adminUsers,
      managementEmail: 'billing@example.com',
      kind: 'write-client',
    }))
    claimNotifOrgOnceMock.mockResolvedValue(true)

    let active = 0
    let maxActive = 0
    sendNotifOrgOnceMock.mockImplementation(async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise(resolve => setTimeout(resolve, 10))
      active--
      return { sent: true, cleanupFailed: false }
    })

    const sent = await sendOnboardingOnce(createPgStub())

    expect(sent).toBe(true)
    expect(sendNotifOrgOnceMock).toHaveBeenCalledTimes(11)
    expect(maxActive).toBeGreaterThan(1)
    expect(maxActive).toBeLessThanOrEqual(6)
    expect(claimNotifOrgOnceMock).toHaveBeenCalledTimes(1)
  })
})
