import { afterAll, describe, expect, it } from 'vitest'
import { readConsoleQueryCatalog } from '../supabase/functions/_backend/private/console_query_run.ts'
import { compileConsoleQuery } from '../supabase/functions/_backend/private/console_query_sql.ts'
import { getPgExecutor } from '../supabase/functions/_backend/utils/pg.ts'
import { readAppOnboardingSignals } from '../supabase/functions/_backend/utils/billing_queries.generated.ts'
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
})
