import { afterAll, describe, expect, it } from 'vitest'
import { readConsoleQueryCatalog } from '../backend/functions/_backend/private/console_query_run.ts'
import { compileConsoleQuery } from '../backend/functions/_backend/private/console_query_sql.ts'
import { getPgExecutor } from '../backend/functions/_backend/utils/pg.ts'
import { readAppOnboardingSignals } from '../backend/functions/_backend/utils/billing_queries.generated.ts'
import { getAppOwnerWithTrial } from '../backend/functions/_backend/plugin_runtime/queries.generated.ts'
import { utcTodayDateString } from '../backend/functions/_backend/plugin_runtime/utils/plan_sql.ts'
import { getPostgresClient } from './test-utils.ts'

afterAll(async () => (await getPostgresClient()).end())

describe('review regression DB checks', () => {
  it('includes FK-reachable non-allowlisted embed targets such as stripe_info in the console catalog', async () => {
    const client = await (await getPostgresClient()).connect()
    try {
      const catalog = await readConsoleQueryCatalog(client)
      expect(catalog.columns.has('stripe_info')).toBe(true)
      expect(catalog.foreignKeys.some(fk => fk.sourceTable === 'orgs' && fk.targetTable === 'stripe_info')).toBe(true)

      const compiled = compileConsoleQuery(catalog, {
        kind: 'table',
        name: 'orgs',
        args: [],
        operations: [{ method: 'select', args: ['created_at, stripe_info(paid_at, trial_at, status)'] }],
      })
      expect(compiled.text).toContain('"stripe_info"')
    }
    finally {
      client.release()
    }
  })

  it('ignores NULL created_at on app_versions when computing onboarding bundle timestamps', async () => {
    const client = await (await getPostgresClient()).connect()
    try {
      await client.query('BEGIN')
      const app = (await client.query<{ app_id: string, owner_org: string }>(
        'SELECT app_id, owner_org FROM public.apps ORDER BY app_id LIMIT 1',
      )).rows[0]
      const expected = '2026-06-15T12:00:00.000Z'
      await client.query('DELETE FROM public.app_versions WHERE app_id = $1', [app.app_id])
      await client.query(`
        INSERT INTO public.app_versions (app_id, owner_org, name, storage_provider, deleted, created_at)
        VALUES ($1, $2, 'null-ts', 'r2-direct', false, NULL),
               ($1, $2, 'real-ts', 'r2-direct', false, $3::timestamptz)
      `, [app.app_id, app.owner_org, expected])

      const rows = await readAppOnboardingSignals.run(getPgExecutor(client), { dueIds: [app.app_id] })
      expect(rows).toHaveLength(1)
      expect(new Date(rows[0].first_bundle_at as unknown as string).toISOString()).toBe(expected)
      expect(new Date(rows[0].last_bundle_at as unknown as string).toISOString()).toBe(expected)
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('returns boolean false (not null) for plan_valid when stripe_info fields are NULL and trial expired', async () => {
    const client = await (await getPostgresClient()).connect()
    try {
      await client.query('BEGIN')
      const customerId = 'cus_null_stripe_test'
      const appId = 'com.test.null.stripe'
      const orgId = '00000000-0000-4000-8000-000000009988'
      const userId = (await client.query<{ id: string }>('SELECT id FROM public.users LIMIT 1')).rows[0].id
      await client.query(`
        INSERT INTO public.stripe_info (customer_id, status, product_id, trial_at, mau_exceeded, storage_exceeded)
        VALUES ($1, NULL, 'prod_LQIregjtNduh4q', now() - interval '2 days', NULL, NULL)
      `, [customerId])
      await client.query(`
        INSERT INTO public.orgs (id, created_by, name, management_email, customer_id, has_usage_credits)
        VALUES ($1::uuid, $2::uuid, 'Null Stripe Org', 'null-stripe@example.com', $3, false)
      `, [orgId, userId, customerId])
      await client.query(`
        INSERT INTO public.apps (app_id, owner_org, user_id, name, icon_url)
        VALUES ($1, $2::uuid, $3::uuid, 'Null Stripe App', '')
      `, [appId, orgId, userId])

      const row = await getAppOwnerWithTrial.run(getPgExecutor(client), {
        todayDate: utcTodayDateString(),
        appId,
        checkMau: true,
        checkStorage: true,
      })
      expect(row?.plan_valid).toBe(false)
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })
})
