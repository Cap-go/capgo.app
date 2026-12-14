import { HTTPException } from 'hono/http-exception'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_ID = '11111111-1111-4111-8111-111111111111'

const mockedModules = [
  '../supabase/functions/_backend/utils/hono.ts',
  '../supabase/functions/_backend/utils/pg.ts',
  '../supabase/functions/_backend/utils/plans.ts',
  '../supabase/functions/_backend/utils/retry.ts',
]

describe('cron_stat_org resilience', () => {
  function setupCommonMocks(
    checkPlanStatusOnly: ReturnType<typeof vi.fn>,
    withPgTransactionImpl?: ReturnType<typeof vi.fn>,
  ) {
    let clientSeq = 0
    const withPgTransaction = withPgTransactionImpl ?? vi.fn(async (
      _client: unknown,
      fn: (tx: ReturnType<typeof mockPgClient>) => Promise<unknown>,
    ) => await fn(mockPgClient(vi.fn().mockResolvedValue({ rows: [{ mark_org_stats_refreshed: null }] }))))

    vi.doMock('../supabase/functions/_backend/utils/hono.ts', () => ({
      BRES: { status: 'ok' },
      middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => await next(),
      parseBody: async (c: { req: { json: () => Promise<unknown> } }) => await c.req.json(),
      simpleError: (errorCode: string, message: string, moreInfo: Record<string, unknown> = {}) => {
        throw new HTTPException(400, { message, cause: { error: errorCode, ...moreInfo } })
      },
    }))
    vi.doMock('../supabase/functions/_backend/utils/pg.ts', () => ({
      closeClient: vi.fn(),
      getPgExecutor: vi.fn((client: { id: number }) => ({ client })),
      getPgClient: vi.fn(async () => ({ id: ++clientSeq })),
      withPgTransaction,
    }))
    vi.doMock('../supabase/functions/_backend/utils/plans.ts', () => ({
      checkPlanStatusOnly,
    }))
    vi.doMock('../supabase/functions/_backend/utils/retry.ts', async () => {
      const actual = await vi.importActual<typeof import('../supabase/functions/_backend/utils/retry.ts')>(
        '../supabase/functions/_backend/utils/retry.ts',
      )
      return {
        ...actual,
        retryWithBackoff: (
          fn: Parameters<typeof actual.retryWithBackoff>[0],
          opts: Parameters<typeof actual.retryWithBackoff>[1],
        ) => actual.retryWithBackoff(fn, { ...opts, baseDelayMs: 0 }),
      }
    })
    return { withPgTransaction }
  }

  async function runCronStatOrg(
    checkPlanStatusOnly: ReturnType<typeof vi.fn>,
    body: Record<string, unknown> = { orgId: ORG_ID, statsTargetAt: '2026-12-01T00:00:00.000Z' },
    withPgTransactionImpl?: ReturnType<typeof vi.fn>,
  ) {
    setupCommonMocks(checkPlanStatusOnly, withPgTransactionImpl)
    const { app: cronStatOrg } = await import('../supabase/functions/_backend/triggers/cron_stat_org.ts')
    return cronStatOrg.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  afterEach(() => {
    mockedModules.forEach(path => vi.doUnmock(path))
    vi.resetModules()
  })

  it('runs checkPlanStatusOnly and marks org stats refreshed on one primary client', async () => {
    const checkPlanStatusOnly = vi.fn().mockResolvedValue(undefined)
    const response = await runCronStatOrg(checkPlanStatusOnly)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(checkPlanStatusOnly).toHaveBeenCalledTimes(1)

    const { closeClient, getPgClient, withPgTransaction } = await import('../supabase/functions/_backend/utils/pg.ts')
    expect(getPgClient).toHaveBeenCalledTimes(1)
    expect(withPgTransaction).toHaveBeenCalledTimes(1)
    expect(closeClient).toHaveBeenCalledTimes(1)
  })

  it('retries dead Hyperdrive client DrizzleQueryError in checkPlanStatusOnly on a fresh client and reuses it', async () => {
    const connectionDrop = Object.assign(new Error('Failed query: UPDATE public.stripe_info SET is_above_plan = $1'), {
      name: 'DrizzleQueryError',
      cause: new Error('Client has encountered a connection error and is not queryable'),
    })
    const checkPlanStatusOnly = vi.fn()
      .mockRejectedValueOnce(connectionDrop)
      .mockResolvedValueOnce(undefined)

    const response = await runCronStatOrg(checkPlanStatusOnly)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(checkPlanStatusOnly).toHaveBeenCalledTimes(2)

    const { closeClient, getPgClient, withPgTransaction } = await import('../supabase/functions/_backend/utils/pg.ts')
    expect(getPgClient).toHaveBeenCalledTimes(2)
    const [originalClient, freshClient] = await Promise.all(
      vi.mocked(getPgClient).mock.results.map(result => result.value),
    )
    expect(checkPlanStatusOnly.mock.calls[0]?.[2].client).toBe(originalClient)
    expect(checkPlanStatusOnly.mock.calls[1]?.[2].client).toBe(freshClient)
    expect(vi.mocked(withPgTransaction).mock.calls[0]?.[0]).toBe(freshClient)
    expect(vi.mocked(closeClient).mock.calls.map(call => call[1])).toEqual([freshClient, originalClient])
  })

  it('retries mark_org_stats_refreshed on a fresh client without repeating checkPlanStatusOnly', async () => {
    const checkPlanStatusOnly = vi.fn().mockResolvedValue(undefined)
    const txDrop = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    const withPgTransaction = vi.fn()
      .mockRejectedValueOnce(txDrop)
      .mockImplementationOnce(async (_client: unknown, fn: (tx: ReturnType<typeof mockPgClient>) => Promise<unknown>) =>
        await fn(mockPgClient(vi.fn().mockResolvedValue({ rows: [{ mark_org_stats_refreshed: null }] }))))

    const response = await runCronStatOrg(checkPlanStatusOnly, undefined, withPgTransaction)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(checkPlanStatusOnly).toHaveBeenCalledTimes(1)
    expect(withPgTransaction).toHaveBeenCalledTimes(2)

    const { closeClient, getPgClient } = await import('../supabase/functions/_backend/utils/pg.ts')
    expect(getPgClient).toHaveBeenCalledTimes(2)
    expect(closeClient).toHaveBeenCalledTimes(2)
  })

  it('balances closeClient calls when getPgClient returns a shared pool object across retries', async () => {
    const sharedPool = { id: 1 }
    const checkPlanStatusOnly = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Connection terminated unexpectedly'), { name: 'DrizzleQueryError' }))
      .mockResolvedValueOnce(undefined)

    setupCommonMocks(checkPlanStatusOnly)
    const pgMod = await import('../supabase/functions/_backend/utils/pg.ts')
    vi.mocked(pgMod.getPgClient).mockImplementation(async () => sharedPool as any)

    const { app: cronStatOrg } = await import('../supabase/functions/_backend/triggers/cron_stat_org.ts')
    const response = await cronStatOrg.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID }),
    })

    expect(response.status).toBe(200)
    expect(pgMod.getPgClient).toHaveBeenCalledTimes(2)
    expect(pgMod.closeClient).toHaveBeenCalledTimes(2)
  })

  it('does not retry non-connection database errors', async () => {
    const syntaxError = Object.assign(new Error('Failed query: UPDATE public.stripe_info'), {
      name: 'DrizzleQueryError',
      cause: Object.assign(new Error('invalid input syntax for type uuid'), { code: '22P02' }),
    })
    const checkPlanStatusOnly = vi.fn().mockRejectedValue(syntaxError)
    const response = await runCronStatOrg(checkPlanStatusOnly)

    expect(response.status).toBe(500)
    expect(checkPlanStatusOnly).toHaveBeenCalledTimes(1)

    const { closeClient, getPgClient } = await import('../supabase/functions/_backend/utils/pg.ts')
    expect(getPgClient).toHaveBeenCalledTimes(1)
    expect(closeClient).toHaveBeenCalledTimes(1)
  })

  it('closes every fresh client when connection drops persist across all retries', async () => {
    const checkPlanStatusOnly = vi.fn().mockRejectedValue(
      Object.assign(new Error('Connection terminated unexpectedly'), { name: 'DrizzleQueryError' }),
    )
    const response = await runCronStatOrg(checkPlanStatusOnly)

    expect(response.status).toBe(500)
    expect(checkPlanStatusOnly).toHaveBeenCalledTimes(3)

    const { closeClient, getPgClient } = await import('../supabase/functions/_backend/utils/pg.ts')
    expect(getPgClient).toHaveBeenCalledTimes(3)
    expect(closeClient).toHaveBeenCalledTimes(3)
  })
})
