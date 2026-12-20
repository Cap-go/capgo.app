import type { PoolClient } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { lockPurgeQueueTests, unlockPurgeQueueTests } from './purge-queue-test-lock.ts'
import { getPostgresClient, resetAndSeedAppData, resetAppData } from './test-utils.ts'

/**
 * Purge scopes of the plugin edge cache queue (updates_cache_purge_pending):
 * bundle-name lookups (versions tag) are purged on any app_versions identity
 * change except a soft delete, the app's main tag keeps its channel-served gate. Every scenario
 * runs in its own rolled-back transaction with the purge switch on.
 */

const APP_ID = `com.test.edgecachescope.${randomUUID().slice(0, 8)}`
let client: PoolClient

/** Sets the purge switch inside the current transaction (it may already exist locally). */
async function setPurgeSwitch(value: 'true' | 'false') {
  await client.query(
    `INSERT INTO private.settings (name, value) VALUES ('CAPGO_UPDATES_CACHE_PURGE_ENABLED', $1)
     ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value`,
    [value],
  )
}

async function inTransaction(run: () => Promise<void>, purgeSwitch: 'true' | 'false' = 'true') {
  await client.query('BEGIN')
  try {
    await setPurgeSwitch(purgeSwitch)
    await run()
  }
  finally {
    await client.query('ROLLBACK')
  }
}

async function pending() {
  const { rows } = await client.query<{ scope: string, initial: boolean }>(
    'SELECT scope, initial FROM public.updates_cache_purge_pending WHERE app_id = $1 ORDER BY id',
    [APP_ID],
  )
  return rows.map(row => row.scope)
}

async function clearPending() {
  await client.query('DELETE FROM public.updates_cache_purge_pending WHERE app_id = $1', [APP_ID])
}

async function insertBundle(name: string) {
  await client.query(
    `INSERT INTO public.app_versions (app_id, name, owner_org, storage_provider)
     SELECT app_id, $2, owner_org, 'r2-direct' FROM public.apps WHERE app_id = $1`,
    [APP_ID, name],
  )
}

describe('updates cache purge scopes', () => {
  beforeAll(async () => {
    await resetAndSeedAppData(APP_ID)
    client = await (await getPostgresClient()).connect()
    await lockPurgeQueueTests(client)
  })

  afterAll(async () => {
    if (client)
      await unlockPurgeQueueTests(client)
    client?.release()
    await resetAppData(APP_ID)
  })

  it('queues only the versions scope for a new, renamed or deleted unserved bundle', async () => {
    await inTransaction(async () => {
      await clearPending()
      await insertBundle('9.9.9-scope')
      expect(await pending()).toEqual(['versions'])

      await clearPending()
      // Metadata of an unserved bundle changes no cached read.
      await client.query(`UPDATE public.app_versions SET comment = 'note', link = 'https://example.com' WHERE app_id = $1 AND name = '9.9.9-scope'`, [APP_ID])
      expect(await pending()).toEqual([])

      await client.query(`UPDATE public.app_versions SET name = '9.9.9-scope-b' WHERE app_id = $1 AND name = '9.9.9-scope'`, [APP_ID])
      expect(await pending()).toEqual(['versions'])

      await clearPending()
      // A soft delete changes no bundle-name lookup (deleted rows included):
      // version_retention soft-deletes thousands of unserved bundles nightly.
      await client.query(`UPDATE public.app_versions SET deleted = true WHERE app_id = $1 AND name = '9.9.9-scope-b'`, [APP_ID])
      expect(await pending()).toEqual([])

      await clearPending()
      await client.query(`DELETE FROM public.app_versions WHERE app_id = $1 AND name = '9.9.9-scope-b'`, [APP_ID])
      expect(await pending()).toEqual(['versions'])
    })
  })

  it('keeps the main tag for served bundles and channel changes', async () => {
    await inTransaction(async () => {
      await clearPending()
      await client.query(
        `UPDATE public.app_versions SET comment = 'release note'
         WHERE id = (SELECT version FROM public.channels WHERE app_id = $1 AND name = 'production')`,
        [APP_ID],
      )
      expect(await pending()).toEqual(['app'])

      await clearPending()
      await client.query(`UPDATE public.channels SET allow_device_self_set = NOT allow_device_self_set WHERE app_id = $1 AND name = 'production'`, [APP_ID])
      expect(await pending()).toEqual(['app'])

      // Channel pause (20261002150000) stays in the compared columns.
      await clearPending()
      await client.query(`UPDATE public.channels SET paused_at = now() WHERE app_id = $1 AND name = 'production'`, [APP_ID])
      expect(await pending()).toEqual(['app'])
    })
  })

  it('claims one entry per (app, scope) and re-purges each scope', async () => {
    await inTransaction(async () => {
      // Claims are global and a concurrent drain (woken by any test's commit)
      // makes claim_updates_cache_purge() answer 'busy' while it holds the
      // claim lock. Wait for it and keep the lock for this transaction: the
      // claim below takes it again in the same session.
      await client.query(`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('updates_cache_purge_claim'))`)
      // Start from an empty, unthrottled queue in this transaction.
      await client.query('DELETE FROM public.updates_cache_purge_pending')
      await client.query(`UPDATE public.updates_cache_purge_state SET last_claim_at = '-infinity'`)
      await insertBundle('9.9.8-scope')
      await insertBundle('9.9.7-scope')
      await client.query(`UPDATE public.channels SET allow_emulator = NOT allow_emulator WHERE app_id = $1 AND name = 'production'`, [APP_ID])

      const { rows: [{ claim }] } = await client.query<{ claim: { status: string, lease_token: string, apps: { app_id: string, scope: string, initial: boolean }[] } }>(
        'SELECT public.claim_updates_cache_purge(100) AS claim',
      )
      expect(claim.status).toBe('ok')
      expect(claim.apps.filter(app => app.app_id === APP_ID).map(app => app.scope).sort()).toEqual(['app', 'versions'])

      await client.query('SELECT public.ack_updates_cache_purge($1, true, 5)', [claim.lease_token])
      const { rows } = await client.query<{ scope: string, initial: boolean, delay: number }>(
        `SELECT scope, initial, extract(epoch FROM due_at - clock_timestamp())::float8 AS delay
         FROM public.updates_cache_purge_pending WHERE app_id = $1 ORDER BY scope, due_at`,
        [APP_ID],
      )
      expect(rows.map(row => [row.scope, row.initial])).toEqual([
        ['app', false],
        ['app', false],
        ['app', false],
        ['app', false],
        ['versions', false],
        ['versions', false],
        ['versions', false],
        ['versions', false],
      ])
      // Re-purges are scheduled +3s / +10s / +60s / +180s from the ack. Test
      // latency only shortens the remaining delay; 1s of slack keeps the +3s
      // entry from passing as an immediate re-purge.
      const expected = [3, 10, 60, 180, 3, 10, 60, 180]
      rows.forEach((row, index) => {
        expect(row.delay).toBeLessThanOrEqual(expected[index])
        expect(row.delay).toBeGreaterThan(expected[index] - 1)
      })
    })
  })

  it('queues, claims and acknowledges the files scope of a deleted bundle', async () => {
    await inTransaction(async () => {
      await client.query(`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('updates_cache_purge_claim'))`)
      await client.query('DELETE FROM public.updates_cache_purge_pending')
      await client.query(`UPDATE public.updates_cache_purge_state SET last_claim_at = '-infinity'`)
      // The call on_version_update makes with the deletion (the SQL function
      // swallows errors, so the row itself proves the scope is accepted).
      await client.query('SELECT public.notify_updates_edge_cache_purge($1::text[], $2::text)', [[APP_ID], 'files'])
      expect(await pending()).toEqual(['files'])

      const { rows: [{ claim }] } = await client.query<{ claim: { status: string, lease_token: string, apps: { app_id: string, scope: string }[] } }>(
        'SELECT public.claim_updates_cache_purge(100) AS claim',
      )
      expect(claim.status).toBe('ok')
      expect(claim.apps.filter(app => app.app_id === APP_ID).map(app => app.scope)).toEqual(['files'])

      await client.query('SELECT public.ack_updates_cache_purge($1, true, 5)', [claim.lease_token])
      expect(await pending()).toEqual(['files', 'files', 'files', 'files'])
    })
  })

  it('schedules snippet-only follow-up purges (+3s/+10s/+30s) when acknowledging a plugin_state purge, without looping', async () => {
    await inTransaction(async () => {
      await client.query(`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('updates_cache_purge_claim'))`)
      await client.query('DELETE FROM public.updates_cache_purge_pending')
      await client.query(`UPDATE public.updates_cache_purge_state SET last_claim_at = '-infinity'`)
      await client.query(
        `INSERT INTO public.updates_cache_purge_pending (app_id, scope, due_at, initial)
         VALUES ($1, 'plugin_state', clock_timestamp(), false)`,
        [APP_ID],
      )

      const { rows: [{ claim }] } = await client.query<{ claim: { status: string, lease_token: string, apps: { app_id: string, scope: string, initial: boolean }[] } }>(
        'SELECT public.claim_updates_cache_purge(100) AS claim',
      )
      expect(claim.status).toBe('ok')
      expect(claim.apps.filter(app => app.app_id === APP_ID)).toEqual([{ app_id: APP_ID, scope: 'plugin_state', initial: false }])

      await client.query('SELECT public.ack_updates_cache_purge($1, true, 5)', [claim.lease_token])
      const { rows } = await client.query<{ scope: string, initial: boolean, delay: number }>(
        `SELECT scope, initial, extract(epoch FROM due_at - clock_timestamp())::float8 AS delay
         FROM public.updates_cache_purge_pending WHERE app_id = $1 ORDER BY due_at`,
        [APP_ID],
      )
      expect(rows.map(row => [row.scope, row.initial])).toEqual([
        ['plugin_state_snippet', false],
        ['plugin_state_snippet', false],
        ['plugin_state_snippet', false],
      ])
      const expected = [3, 10, 30]
      rows.forEach((row, index) => {
        expect(row.delay).toBeLessThanOrEqual(expected[index])
        expect(row.delay).toBeGreaterThan(expected[index] - 1)
      })

      // Acknowledging the snippet-only follow-ups does not schedule further rows.
      await client.query(`UPDATE public.updates_cache_purge_pending SET due_at = clock_timestamp() - interval '1 second' WHERE app_id = $1`, [APP_ID])
      await client.query(`UPDATE public.updates_cache_purge_state SET last_claim_at = '-infinity'`)
      const { rows: [{ claim: followUp }] } = await client.query<{ claim: { status: string, lease_token: string, apps: { app_id: string, scope: string, initial: boolean }[] } }>(
        'SELECT public.claim_updates_cache_purge(100) AS claim',
      )
      expect(followUp.status).toBe('ok')
      expect(followUp.apps.filter(app => app.app_id === APP_ID)).toEqual([{ app_id: APP_ID, scope: 'plugin_state_snippet', initial: false }])
      await client.query('SELECT public.ack_updates_cache_purge($1, true, 5)', [followUp.lease_token])
      expect(await pending()).toEqual([])
    })
  })

  it('queues nothing while the purge switch is off', async () => {
    await inTransaction(async () => {
      await clearPending()
      await insertBundle('9.9.6-scope')
      expect(await pending()).toEqual([])
    }, 'false')
  })
})
