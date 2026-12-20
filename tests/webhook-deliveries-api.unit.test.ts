import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  mockCheckWebhookPermissionV2,
  mockCloseClient,
  mockGetDeliveryById,
  mockGetPgClient,
  mockGetWebhookById,
  mockGetWebhookPublicUrlValidationError,
  mockQueueWebhookDelivery,
} = vi.hoisted(() => ({
  mockCheckWebhookPermissionV2: vi.fn(),
  mockCloseClient: vi.fn(),
  mockGetDeliveryById: vi.fn(),
  mockGetPgClient: vi.fn(),
  mockGetWebhookById: vi.fn(),
  mockGetWebhookPublicUrlValidationError: vi.fn(),
  mockQueueWebhookDelivery: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/public/webhooks/index.ts', () => ({
  checkWebhookPermissionV2: mockCheckWebhookPermissionV2,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: mockCloseClient,
  getPgClient: mockGetPgClient,
}))

vi.mock('../supabase/functions/_backend/utils/webhook.ts', () => ({
  getDeliveryById: mockGetDeliveryById,
  getWebhookById: mockGetWebhookById,
  getWebhookLogUrlMetadata: (url: string) => ({ valid: true, length: url.length }),
  getWebhookPublicUrlValidationError: mockGetWebhookPublicUrlValidationError,
  queueWebhookDelivery: mockQueueWebhookDelivery,
}))

const { getDeliveries, retryDelivery } = await import('../supabase/functions/_backend/public/webhooks/deliveries.ts')

const ORG_ID = '00000000-0000-4000-8000-000000000001'
const WEBHOOK_ID = '00000000-0000-4000-8000-000000000002'
const DELIVERY_ID = '00000000-0000-4000-8000-000000000003'

function deliveryRow(index: number) {
  return {
    id: `00000000-0000-4000-8000-${String(index + 10).padStart(12, '0')}`,
    webhook_id: WEBHOOK_ID,
    org_id: ORG_ID,
    audit_log_id: null,
    event_type: 'apps.UPDATE',
    status: 'delivered',
    request_payload: {},
    response_status: 200,
    response_body: 'ok',
    response_headers: null,
    attempt_count: 1,
    max_attempts: 5,
    next_retry_at: null,
    created_at: '2026-06-01T00:00:00.000Z',
    completed_at: '2026-06-01T00:00:01.000Z',
    duration_ms: 42,
    delivery_version: 'v1',
  }
}

function createContext() {
  return {
    get: () => 'req-1',
    json: (payload: unknown, status = 200) => new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  } as any
}

const auth = { userId: '00000000-0000-4000-8000-000000000099' } as any

describe('webhook deliveries backend handlers', () => {
  let pgQuery: ReturnType<typeof vi.fn<(sql: string, params?: readonly unknown[]) => Promise<{ rows?: Record<string, unknown>[], rowCount?: number }>>>
  let pg: ReturnType<typeof mockPgClient>

  beforeEach(() => {
    vi.clearAllMocks()
    pgQuery = vi.fn<(sql: string, params?: readonly unknown[]) => Promise<{ rows?: Record<string, unknown>[], rowCount?: number }>>().mockResolvedValue({ rows: [{ id: WEBHOOK_ID, org_id: ORG_ID }], rowCount: 1 })
    pg = mockPgClient((sql, params) => pgQuery(sql, params))
    mockCheckWebhookPermissionV2.mockResolvedValue(undefined)
    mockGetPgClient.mockResolvedValue(pg)
    mockGetWebhookPublicUrlValidationError.mockResolvedValue(null)
    mockQueueWebhookDelivery.mockResolvedValue(undefined)
  })

  it.each([-1, '-1', 1.5, '1.5', '', 'abc', null, Number.NaN])('rejects invalid page parameter %p', async (page) => {
    await expect(getDeliveries(createContext(), {
      orgId: ORG_ID,
      webhookId: WEBHOOK_ID,
      page,
    }, auth)).rejects.toMatchObject({
      cause: { error: 'invalid_body' },
    })
    expect(mockGetPgClient).not.toHaveBeenCalled()
  })

  it('queries LIMIT 51 and derives fallback pagination when the count query fails', async () => {
    const fiftyOneRows = Array.from({ length: 51 }, (_, index) => deliveryRow(index))
    pgQuery
      .mockResolvedValueOnce({ rows: [{ id: WEBHOOK_ID, org_id: ORG_ID }] })
      .mockResolvedValueOnce({ rows: fiftyOneRows })
      .mockRejectedValueOnce(new Error('count timed out'))

    const response = await getDeliveries(createContext(), {
      orgId: ORG_ID,
      webhookId: WEBHOOK_ID,
      page: '1',
    }, auth)

    expect(pgQuery).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('LIMIT $2 OFFSET $3'),
      [WEBHOOK_ID, 51, 50],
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
    const twelveRows = Array.from({ length: 12 }, (_, index) => deliveryRow(index))
    pgQuery
      .mockResolvedValueOnce({ rows: [{ id: WEBHOOK_ID, org_id: ORG_ID }] })
      .mockResolvedValueOnce({ rows: twelveRows })
      .mockRejectedValueOnce(new Error('count unavailable'))

    const response = await getDeliveries(createContext(), {
      orgId: ORG_ID,
      webhookId: WEBHOOK_ID,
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
    pgQuery
      .mockResolvedValueOnce({ rows: [{ id: WEBHOOK_ID, org_id: ORG_ID }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error('count unavailable'))

    const response = await getDeliveries(createContext(), {
      orgId: ORG_ID,
      webhookId: WEBHOOK_ID,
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
    const fiftyOneRows = Array.from({ length: 51 }, (_, index) => deliveryRow(index))
    pgQuery
      .mockResolvedValueOnce({ rows: [{ id: WEBHOOK_ID, org_id: ORG_ID }] })
      .mockResolvedValueOnce({ rows: fiftyOneRows })
      .mockResolvedValueOnce({ rows: [{ count: 120 }] })

    const response = await getDeliveries(createContext(), {
      orgId: ORG_ID,
      webhookId: WEBHOOK_ID,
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
      id: DELIVERY_ID,
      org_id: ORG_ID,
      webhook_id: WEBHOOK_ID,
      status: 'failed',
      attempt_count: 3,
      response_status: 500,
      response_body: 'boom',
      completed_at: '2026-06-01T00:00:00.000Z',
      duration_ms: 120,
      next_retry_at: null,
      request_payload: { event: 'apps.UPDATE', event_id: 'evt-1', timestamp: '2026-06-01T00:00:00.000Z', org_id: ORG_ID, data: {} },
    })
    mockGetWebhookById.mockResolvedValue({
      id: WEBHOOK_ID,
      org_id: ORG_ID,
      url: 'https://example.com/hook',
      enabled: true,
    })
    pgQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 })

    await expect(retryDelivery(createContext(), {
      orgId: ORG_ID,
      deliveryId: DELIVERY_ID,
    }, auth)).rejects.toMatchObject({
      cause: { error: 'delivery_not_failed' },
    })

    expect(pgQuery).toHaveBeenCalledWith(
      expect.stringContaining("WHERE id = $1 AND org_id = $2 AND status = 'failed'"),
      [DELIVERY_ID, ORG_ID],
    )
    expect(mockQueueWebhookDelivery).not.toHaveBeenCalled()
  })

  it('rolls back delivery to failed state when queueWebhookDelivery throws after reset', async () => {
    const failedDelivery = {
      id: DELIVERY_ID,
      org_id: ORG_ID,
      webhook_id: WEBHOOK_ID,
      status: 'failed',
      attempt_count: 5,
      response_status: 502,
      response_body: 'Bad Gateway',
      completed_at: '2026-06-01T00:00:00.000Z',
      duration_ms: 345,
      next_retry_at: '2026-06-01T01:00:00.000Z',
      request_payload: { event: 'apps.UPDATE', event_id: 'evt-1', timestamp: '2026-06-01T00:00:00.000Z', org_id: ORG_ID, data: {} },
    }
    mockGetDeliveryById.mockResolvedValue(failedDelivery)
    mockGetWebhookById.mockResolvedValue({
      id: WEBHOOK_ID,
      org_id: ORG_ID,
      url: 'https://example.com/hook',
      enabled: true,
    })

    const resetPg = mockPgClient(vi.fn().mockResolvedValue({ rows: [{ id: DELIVERY_ID }], rowCount: 1 }))
    const rollbackQuery = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 })
    const rollbackPg = mockPgClient(rollbackQuery)
    mockGetPgClient
      .mockResolvedValueOnce(resetPg)
      .mockResolvedValueOnce(rollbackPg)
    mockQueueWebhookDelivery.mockRejectedValueOnce(new Error('pgmq unavailable'))

    await expect(retryDelivery(createContext(), {
      orgId: ORG_ID,
      deliveryId: DELIVERY_ID,
    }, auth)).rejects.toThrow('pgmq unavailable')

    expect(rollbackQuery).toHaveBeenCalledWith(
      expect.stringContaining("WHERE id = $7 AND org_id = $8 AND status = 'pending'"),
      [
        5,
        502,
        'Bad Gateway',
        '2026-06-01T00:00:00.000Z',
        345,
        '2026-06-01T01:00:00.000Z',
        DELIVERY_ID,
        ORG_ID,
      ],
    )
    expect(mockCloseClient).toHaveBeenCalledTimes(2)
    expect(mockCloseClient).toHaveBeenNthCalledWith(1, expect.anything(), resetPg)
    expect(mockCloseClient).toHaveBeenNthCalledWith(2, expect.anything(), rollbackPg)
  })
})
