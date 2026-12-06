import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockCheckWebhookPermissionV2,
  mockCloseClient,
  mockGetDeliveryById,
  mockGetPgClient,
  mockGetWebhookById,
  mockGetWebhookPublicUrlValidationError,
  mockQueryJson,
  mockQueryJsonOne,
  mockQueueWebhookDelivery,
} = vi.hoisted(() => ({
  mockCheckWebhookPermissionV2: vi.fn(),
  mockCloseClient: vi.fn(),
  mockGetDeliveryById: vi.fn(),
  mockGetPgClient: vi.fn(),
  mockGetWebhookById: vi.fn(),
  mockGetWebhookPublicUrlValidationError: vi.fn(),
  mockQueryJson: vi.fn(),
  mockQueryJsonOne: vi.fn(),
  mockQueueWebhookDelivery: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/public/webhooks/index.ts', () => ({
  checkWebhookPermissionV2: mockCheckWebhookPermissionV2,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: mockCloseClient,
  getPgClient: mockGetPgClient,
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  queryJson: mockQueryJson,
  queryJsonOne: mockQueryJsonOne,
}))

vi.mock('../supabase/functions/_backend/utils/webhook.ts', () => ({
  getDeliveryById: mockGetDeliveryById,
  getWebhookById: mockGetWebhookById,
  getWebhookLogUrlMetadata: (url: string) => ({ valid: true, length: url.length }),
  getWebhookPublicUrlValidationError: mockGetWebhookPublicUrlValidationError,
  queueWebhookDelivery: mockQueueWebhookDelivery,
}))

const { getDeliveries, retryDelivery } = await import('../supabase/functions/_backend/public/webhooks/deliveries.ts')

function createContext() {
  return {
    get: () => 'req-1',
    json: (payload: unknown, status = 200) => new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  } as any
}

const auth = { userId: 'user-1' } as any

describe('webhook deliveries backend handlers', () => {
  let pg: { query: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    vi.clearAllMocks()
    pg = {
      query: vi.fn().mockResolvedValue({ rows: [{ id: 'wh-1', org_id: 'org-1' }], rowCount: 1 }),
    }
    mockCheckWebhookPermissionV2.mockResolvedValue(undefined)
    mockGetPgClient.mockResolvedValue(pg)
    mockGetWebhookPublicUrlValidationError.mockResolvedValue(null)
    mockQueueWebhookDelivery.mockResolvedValue(undefined)
  })

  it.each([-1, '-1', 1.5, '1.5', '', 'abc', null, Number.NaN])('rejects invalid page parameter %p', async (page) => {
    await expect(getDeliveries(createContext(), {
      orgId: 'org-1',
      webhookId: 'wh-1',
      page,
    }, auth)).rejects.toMatchObject({
      cause: { error: 'invalid_body' },
    })
    expect(mockGetPgClient).not.toHaveBeenCalled()
  })

  it('queries LIMIT 51 and derives fallback pagination when the count query fails', async () => {
    const fiftyOneRows = Array.from({ length: 51 }, (_, index) => ({ id: `del-${index}` }))
    mockQueryJson.mockResolvedValueOnce(fiftyOneRows)
    mockQueryJsonOne.mockRejectedValueOnce(new Error('count timed out'))

    const response = await getDeliveries(createContext(), {
      orgId: 'org-1',
      webhookId: 'wh-1',
      page: '1',
    }, auth)

    expect(mockQueryJson).toHaveBeenCalledWith(
      pg,
      expect.stringContaining('LIMIT $2 OFFSET $3'),
      ['wh-1', 51, 50],
    )
    const body = await response.json() as { deliveries: unknown[], pagination: Record<string, unknown> }
    expect(body.deliveries).toHaveLength(50)
    expect(body.pagination).toEqual({
      page: 1,
      per_page: 50,
      total: 101,
      total_is_estimated: true,
      has_more: true,
    })
  })

  it('sets has_more to false when count query fails and rows do not exceed page size', async () => {
    const twelveRows = Array.from({ length: 12 }, (_, index) => ({ id: `del-${index}` }))
    mockQueryJson.mockResolvedValueOnce(twelveRows)
    mockQueryJsonOne.mockRejectedValueOnce(new Error('count unavailable'))

    const response = await getDeliveries(createContext(), {
      orgId: 'org-1',
      webhookId: 'wh-1',
      page: 1,
    }, auth)

    const body = await response.json() as { deliveries: unknown[], pagination: Record<string, unknown> }
    expect(body.deliveries).toHaveLength(12)
    expect(body.pagination).toEqual({
      page: 1,
      per_page: 50,
      total: 62,
      total_is_estimated: false,
      has_more: false,
    })
  })

  it('returns null total on an empty out-of-range page when count query fails', async () => {
    mockQueryJson.mockResolvedValueOnce([])
    mockQueryJsonOne.mockRejectedValueOnce(new Error('count unavailable'))

    const response = await getDeliveries(createContext(), {
      orgId: 'org-1',
      webhookId: 'wh-1',
      page: 5,
    }, auth)

    const body = await response.json() as { deliveries: unknown[], pagination: Record<string, unknown> }
    expect(body.deliveries).toEqual([])
    expect(body.pagination).toEqual({
      page: 5,
      per_page: 50,
      total: null,
      total_is_estimated: false,
      has_more: false,
    })
  })

  it('uses exact count when count query succeeds', async () => {
    const fiftyOneRows = Array.from({ length: 51 }, (_, index) => ({ id: `del-${index}` }))
    mockQueryJson.mockResolvedValueOnce(fiftyOneRows)
    mockQueryJsonOne.mockResolvedValueOnce({ count: 120 })

    const response = await getDeliveries(createContext(), {
      orgId: 'org-1',
      webhookId: 'wh-1',
      page: 0,
    }, auth)

    const body = await response.json() as { deliveries: unknown[], pagination: Record<string, unknown> }
    expect(body.deliveries).toHaveLength(50)
    expect(body.pagination).toEqual({
      page: 0,
      per_page: 50,
      total: 120,
      total_is_estimated: false,
      has_more: true,
    })
  })

  it('rejects concurrent retryDelivery when atomic UPDATE matches 0 failed rows', async () => {
    mockGetDeliveryById.mockResolvedValue({
      id: 'del-1',
      org_id: 'org-1',
      webhook_id: 'wh-1',
      status: 'failed',
      attempt_count: 3,
      response_status: 500,
      response_body: 'boom',
      completed_at: '2026-06-01T00:00:00.000Z',
      duration_ms: 120,
      next_retry_at: null,
      request_payload: { event: 'apps.UPDATE', event_id: 'evt-1', timestamp: '2026-06-01T00:00:00.000Z', org_id: 'org-1', data: {} },
    })
    mockGetWebhookById.mockResolvedValue({
      id: 'wh-1',
      org_id: 'org-1',
      url: 'https://example.com/hook',
      enabled: true,
    })
    pg.query.mockResolvedValueOnce({ rows: [], rowCount: 0 })

    await expect(retryDelivery(createContext(), {
      orgId: 'org-1',
      deliveryId: 'del-1',
    }, auth)).rejects.toMatchObject({
      cause: { error: 'delivery_not_failed' },
    })

    expect(pg.query).toHaveBeenCalledWith(
      expect.stringContaining("WHERE id = $1 AND org_id = $2 AND status = 'failed'"),
      ['del-1', 'org-1'],
    )
    expect(mockQueueWebhookDelivery).not.toHaveBeenCalled()
  })

  it('rolls back delivery to failed state when queueWebhookDelivery throws after reset', async () => {
    const failedDelivery = {
      id: 'del-1',
      org_id: 'org-1',
      webhook_id: 'wh-1',
      status: 'failed',
      attempt_count: 5,
      response_status: 502,
      response_body: 'Bad Gateway',
      completed_at: '2026-06-01T00:00:00.000Z',
      duration_ms: 345,
      next_retry_at: '2026-06-01T01:00:00.000Z',
      request_payload: { event: 'apps.UPDATE', event_id: 'evt-1', timestamp: '2026-06-01T00:00:00.000Z', org_id: 'org-1', data: {} },
    }
    mockGetDeliveryById.mockResolvedValue(failedDelivery)
    mockGetWebhookById.mockResolvedValue({
      id: 'wh-1',
      org_id: 'org-1',
      url: 'https://example.com/hook',
      enabled: true,
    })

    const resetPg = { query: vi.fn().mockResolvedValue({ rows: [{ id: 'del-1' }], rowCount: 1 }) }
    const rollbackPg = { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 1 }) }
    mockGetPgClient
      .mockResolvedValueOnce(resetPg)
      .mockResolvedValueOnce(rollbackPg)
    mockQueueWebhookDelivery.mockRejectedValueOnce(new Error('pgmq unavailable'))

    await expect(retryDelivery(createContext(), {
      orgId: 'org-1',
      deliveryId: 'del-1',
    }, auth)).rejects.toThrow('pgmq unavailable')

    expect(rollbackPg.query).toHaveBeenCalledWith(
      expect.stringContaining("WHERE id = $1 AND org_id = $2 AND status = 'pending'"),
      [
        'del-1',
        'org-1',
        5,
        502,
        'Bad Gateway',
        '2026-06-01T00:00:00.000Z',
        345,
        '2026-06-01T01:00:00.000Z',
      ],
    )
    expect(mockCloseClient).toHaveBeenCalledTimes(2)
    expect(mockCloseClient).toHaveBeenNthCalledWith(1, expect.anything(), resetPg)
    expect(mockCloseClient).toHaveBeenNthCalledWith(2, expect.anything(), rollbackPg)
  })
})
