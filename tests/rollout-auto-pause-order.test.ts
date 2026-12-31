import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { __rolloutAutoPauseTestUtils__ } from '../backend/functions/_backend/triggers/cron_rollout_auto_pause.ts'
import { listAutoPauseChannels } from '../backend/functions/_backend/triggers/queries.generated.ts'
import { withPgTransaction } from '../backend/functions/_backend/utils/pg.ts'
import { readRolloutVersionTotals } from '../backend/functions/_backend/utils/queries.generated.ts'
import { executeSQL, getPostgresClient, ORG_ID, resetAndSeedAppData, resetAppData, USER_ID } from './test-utils.ts'

// The auto-pause cron takes the channels with the oldest of (last check, last
// failed attempt) first, so apps whose stats reads keep failing do not use up
// every run's time budget ahead of the others.

const appId = `com.rollout.order.${randomUUID().slice(0, 8)}`
const names = ['never-checked', 'checked-long-ago', 'failed-recently', 'checked-recently']
let channelIds: Record<string, number> = {}

describe('rollout auto-pause run order', () => {
  beforeAll(async () => {
    await resetAndSeedAppData(appId)
    const [version] = await executeSQL<{ id: number }>(
      `INSERT INTO public.app_versions (app_id, name, owner_org) VALUES ($1, '9.9.9', $2) RETURNING id`,
      [appId, ORG_ID],
    )
    const rows = await executeSQL<{ id: number, name: string }>(
      `INSERT INTO public.channels (app_id, name, owner_org, created_by, version, rollout_version, rollout_enabled, rollout_percentage_bps, auto_pause_enabled, auto_pause_last_checked_at)
        SELECT $1, ch.name, $2, $4, $3, $3, true, 1000, true, ch.checked_at
        FROM (VALUES
          ('never-checked', NULL::timestamptz),
          ('checked-long-ago', now() - INTERVAL '3 hours'),
          ('failed-recently', now() - INTERVAL '2 hours'),
          ('checked-recently', now() - INTERVAL '1 hour')
        ) AS ch(name, checked_at)
        RETURNING id, name`,
      [appId, ORG_ID, version!.id, USER_ID],
    )
    channelIds = Object.fromEntries(rows.map(row => [row.name, Number(row.id)]))
    await executeSQL(
      `INSERT INTO public.channel_auto_pause_attempts (channel_id, failed_at) VALUES ($1, now() - INTERVAL '30 minutes')`,
      [channelIds['failed-recently']],
    )
  })

  afterAll(async () => {
    await executeSQL(`DELETE FROM public.channels WHERE app_id = $1`, [appId])
    await resetAppData(appId)
  })

  it('puts recently failed channels behind channels checked earlier', async () => {
    const result = await __rolloutAutoPauseTestUtils__.loadAutoPauseChannels(await getPostgresClient() as any, 10_000)
    expect(result.error).toBeNull()
    const order = (result.data ?? []).filter(channel => channel.app_id === appId).map(channel => channel.name)
    expect(order).toEqual(['never-checked', 'checked-long-ago', 'checked-recently', 'failed-recently'])
    expect(names.every(name => order.includes(name))).toBe(true)
  })

  it('batches only with both database timeouts disabled', async () => {
    await withPgTransaction(await getPostgresClient(), async (client) => {
      const { rows } = await client.query("SELECT pg_catalog.current_setting('transaction_timeout', true) AS timeout")
      const hasTransactionTimeout = rows[0].timeout !== null
      if (hasTransactionTimeout)
        await client.query('SET LOCAL transaction_timeout = 0')

      for (const timeout of ['400ms', '15s', '20s', '45s', '1min', '0']) {
        await client.query("SELECT pg_catalog.set_config('statement_timeout', $1, true)", [timeout])
        const [row] = await listAutoPauseChannels.run(client, { limit: 1 })
        expect(row?.can_batch_stats).toBe(timeout === '0')
      }

      if (hasTransactionTimeout) {
        await client.query("SET LOCAL transaction_timeout = '20s'")
        const [row] = await listAutoPauseChannels.run(client, { limit: 1 })
        expect(row?.can_batch_stats).toBe(false)
      }
    })
  })

  it('keeps the attempts table away from API roles', async () => {
    const grants = await executeSQL<{ grantee: string }>(
      `SELECT DISTINCT grantee FROM information_schema.role_table_grants
        WHERE table_schema = 'public' AND table_name = 'channel_auto_pause_attempts'`,
    )
    const grantees = grants.map(grant => grant.grantee)
    expect(grantees).not.toContain('anon')
    expect(grantees).not.toContain('authenticated')
  })
})

it('returns one exact Postgres total per rollout window in input order', async () => {
  const app = `com.rollout.stats.${randomUUID().slice(0, 8)}`
  const start = '2026-01-01T23:30:00.000Z'
  const midnight = '2026-01-02T00:00:00.000Z'
  const end = '2026-01-02T00:30:00.000Z'
  try {
    await executeSQL(
      `INSERT INTO public.version_usage (app_id, channel_id, channel_name, version_name, timestamp, action)
       VALUES ($1, 8, 'old', 'v1', $2, 'install'),
              ($1, 8, 'old', 'v1', $3, 'install'),
              ($1, 8, 'old', 'V1', $3, 'fail'),
              ($1, 8, 'old', 'v1', $4, 'fail'),
              ($1, 2, 'old', 'v2', $2, 'install'),
              ($1, 2, 'old', 'v2', $3, 'fail'),
              ($1, 0, 'other', 'v1', $3, 'fail')`,
      [app, start, midnight, end],
    )
    const rows = await readRolloutVersionTotals.run(await getPostgresClient(), {
      appId: app,
      channelIds: [8, 3, 2, 0],
      channelNames: ['new', 'old', 'old', 'old'],
      versionNames: ['v1', 'v1', 'v2', 'v1'],
      periodStarts: [start, start, midnight, start],
      periodEnd: end,
    })
    expect(rows).toEqual([
      { install: 2n, fail: 0n },
      { install: 0n, fail: 0n },
      { install: 0n, fail: 1n },
      { install: 0n, fail: 0n },
    ])
  }
  finally {
    await executeSQL('DELETE FROM public.version_usage WHERE app_id = $1', [app])
  }
})
