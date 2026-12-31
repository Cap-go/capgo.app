import type { PgQueryOptions } from '../backend/functions/_backend/plugin_runtime/utils/pg_client.ts'
import { describe, expect, it, vi } from 'vitest'
import { DRIZZLE_CONNECTION, Client as StandaloneClient } from '../backend/functions/_backend/plugin_runtime/utils/pg_client.ts'
import { PoolClient } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { getPgExecutor, transactionBeginSql, withPgTransaction } from '../backend/functions/_backend/utils/pg.ts'
import { getOrgWithCustomerInfo } from '../backend/functions/_backend/utils/plans.ts'
import { getPlanUsageAndFitUncached, withAdminPgTransaction } from '../backend/functions/_backend/utils/supabase.ts'
import { encodeMockQueryResult } from './support/reylo-mock-client.ts'

const ORG_ID = '00000000-0000-4000-8000-000000000099'

function createContext() {
  return {
    env: { STRIPE_SECRET_KEY: 'sk_test_fake' },
    get: (key: string) => key === 'requestId' ? 'req-tx-timeout-test' : undefined,
  } as any
}

function handleQuery(text: string): { rows: Record<string, unknown>[] } {
  if (text.startsWith('BEGIN') || text === 'COMMIT' || text === 'ROLLBACK')
    return { rows: [] }
  if (text.includes('get_plan_usage_and_fit_uncached')) {
    return {
      rows: [{
        is_good_plan: true,
        total_percent: 42,
        mau_percent: 42,
        bandwidth_percent: 0,
        storage_percent: 10,
        build_time_percent: 5,
      }],
    }
  }
  if (text.includes('FROM public.orgs AS o')) {
    return {
      rows: [{
        customer_id: 'cus_tx_timeout',
        has_usage_credits: false,
        name: 'Tx Timeout Org',
        website: 'https://example.test',
        onboarding: null,
        stripe_info: {
          status: 'succeeded',
          subscription_id: 'sub_tx_timeout',
          subscription_anchor_start: '2026-10-01T00:00:00Z',
          subscription_anchor_end: '2099-11-01T00:00:00Z',
          trial_at: null,
          created_at: '2025-01-01T00:00:00Z',
          product_id: 'prod_solo',
          price_id: 'price_solo',
        },
      }],
    }
  }
  if (text === 'SELECT 1')
    return { rows: [{ '?column?': 1 }] }
  throw new Error(`Unexpected SQL: ${text}`)
}

function makeFakeStandaloneClient(sqlLog: string[], onQuery?: (text: string) => void) {
  const end = vi.fn(async () => undefined)
  const query = vi.fn(async (text: string, _values?: readonly unknown[], options?: PgQueryOptions) => {
    sqlLog.push(text)
    onQuery?.(text)
    return encodeMockQueryResult(handleQuery(text), options, text)
  })
  const client = Object.assign(Object.create(StandaloneClient.prototype), {
    [DRIZZLE_CONNECTION]: true as const,
    isPooled: false,
    end,
    query,
  }) as StandaloneClient & { end: typeof end }
  return client
}

function makeFakePoolClient(sqlLog: string[]) {
  const end = vi.fn(async () => undefined)
  const release = vi.fn((_error?: Error | boolean) => undefined)
  const query = vi.fn(async (text: string, _values?: readonly unknown[], options?: PgQueryOptions) => {
    sqlLog.push(text)
    return encodeMockQueryResult(handleQuery(text), options, text)
  })
  const client = Object.assign(Object.create(PoolClient.prototype), {
    [DRIZZLE_CONNECTION]: true as const,
    isPooled: true,
    end,
    release,
    query,
  }) as PoolClient & { end: typeof end, release: typeof release }
  return client
}

describe('reused-client transactions preserve withPgTransaction statement_timeout', () => {
  it('sends identical BEGIN + SET LOCAL statement_timeout = 10000 on getPlanUsageAndFitUncached and getOrgWithCustomerInfo when reusing a PgExecutor', async () => {
    const expectedBegin = transactionBeginSql('read write')
    expect(expectedBegin).toContain('SET LOCAL statement_timeout = 10000')
    expect(expectedBegin).toContain('SET LOCAL idle_in_transaction_session_timeout = 15000')

    // Baseline: non-reused direct withPgTransaction path
    const baselineSql: string[] = []
    const baselineClient = makeFakeStandaloneClient(baselineSql)
    await withPgTransaction(baselineClient, async (tx) => {
      await tx.query('SELECT 1')
    })
    expect(baselineSql[0]).toBe(expectedBegin)
    expect(baselineSql.at(-1)).toBe('COMMIT')

    // Reused PgExecutor path: getPlanUsageAndFitUncached (supabase.ts)
    const uncachedSql: string[] = []
    const uncachedClient = makeFakeStandaloneClient(uncachedSql)
    const uncachedExecutor = getPgExecutor(uncachedClient, { logger: false })
    const usage = await getPlanUsageAndFitUncached(createContext(), ORG_ID, uncachedExecutor)
    expect(usage.is_good_plan).toBe(true)
    expect(usage.total_percent).toBe(42)
    expect(uncachedSql[0]).toBe(baselineSql[0])
    expect(uncachedSql[1]).toContain('get_plan_usage_and_fit_uncached')
    expect(uncachedSql[2]).toBe('COMMIT')
    expect(uncachedClient.end).not.toHaveBeenCalled()

    // Reused PgExecutor path: getOrgWithCustomerInfo (plans.ts)
    const orgSql: string[] = []
    const orgClient = makeFakeStandaloneClient(orgSql)
    const orgExecutor = getPgExecutor(orgClient, { logger: false })
    const org = await getOrgWithCustomerInfo(createContext(), ORG_ID, orgExecutor)
    expect(org.customer_id).toBe('cus_tx_timeout')
    expect(orgSql[0]).toBe(baselineSql[0])
    expect(orgSql[1]).toContain('FROM public.orgs AS o')
    expect(orgSql[2]).toBe('COMMIT')
    expect(orgClient.end).not.toHaveBeenCalled()

    // Reused raw PgClient path matches too and never closes the borrowed client
    const directSql: string[] = []
    const directClient = makeFakeStandaloneClient(directSql)
    await getPlanUsageAndFitUncached(createContext(), ORG_ID, directClient)
    await getOrgWithCustomerInfo(createContext(), ORG_ID, directClient)
    expect(directSql.filter(s => s.startsWith('BEGIN'))).toEqual([expectedBegin, expectedBegin])
    expect(directSql.filter(s => s === 'COMMIT')).toHaveLength(2)
    expect(directClient.end).not.toHaveBeenCalled()
  })

  it('does not release or close a borrowed PoolClient wrapped in PgExecutor and rolls back on error', async () => {
    const expectedBegin = transactionBeginSql('read write')
    const sqlLog: string[] = []
    const borrowedPoolClient = makeFakePoolClient(sqlLog)
    const executor = getPgExecutor(borrowedPoolClient, { logger: false })

    await getOrgWithCustomerInfo(createContext(), ORG_ID, executor)
    expect(sqlLog[0]).toBe(expectedBegin)
    expect(sqlLog.at(-1)).toBe('COMMIT')
    expect(borrowedPoolClient.release).not.toHaveBeenCalled()
    expect(borrowedPoolClient.end).not.toHaveBeenCalled()

    // Verify ROLLBACK on failure without releasing or closing the borrowed client
    const errorSql: string[] = []
    const failingClient = makeFakeStandaloneClient(errorSql, (text) => {
      if (text === 'SELECT 1')
        throw new Error('query boom')
    })
    const failingExecutor = getPgExecutor(failingClient, { logger: false })

    await expect(withAdminPgTransaction(failingExecutor, async (tx) => {
      await tx.query('SELECT 1')
    })).rejects.toThrow('query boom')

    expect(errorSql).toEqual([expectedBegin, 'SELECT 1', 'ROLLBACK'])
    expect(failingClient.end).not.toHaveBeenCalled()
  })
})
