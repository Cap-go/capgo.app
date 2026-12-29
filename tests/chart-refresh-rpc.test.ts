import type { Database } from '../src/types/database.types'
import { randomUUID } from 'node:crypto'
import { createClient } from './sql-data-client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  executeSQL,
  getSupabaseClient,
  resetAndSeedAppDataStats,
  resetAppDataStats,
  SUPABASE_ANON_KEY,
  SUPABASE_BASE_URL,
  USER_EMAIL,
  USER_EMAIL_NONMEMBER,
  USER_ID,
  USER_PASSWORD,
  USER_PASSWORD_NONMEMBER,
} from './test-utils.ts'

const orgId = randomUUID()
const staleAppId = `com.chart.refresh.stale.${randomUUID().slice(0, 8)}`
const freshAppId = `com.chart.refresh.fresh.${randomUUID().slice(0, 8)}`

function createAuthClient() {
  return createClient<Database>(SUPABASE_BASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: false,
    },
  })
}

async function clearCronStatAppMessages(appIds: string[]) {
  await executeSQL(
    `DELETE FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = ANY($1::text[])`,
    [appIds],
  )
}

async function countCronStatAppMessages(appId: string): Promise<number> {
  const rows = await executeSQL(
    `SELECT COUNT(*)::integer AS count FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = $1`,
    [appId],
  )
  return rows[0]?.count ?? 0
}

async function countStatsRefreshAuditLogs(): Promise<number> {
  const rows = await executeSQL(
    `SELECT COUNT(*)::integer AS count
     FROM public.audit_logs
     WHERE org_id = $1::uuid
       AND operation = 'UPDATE'
       AND table_name IN ('apps', 'orgs')
       AND changed_fields && ARRAY['stats_refresh_requested_at', 'stats_updated_at']::text[]
       AND NOT EXISTS (
         SELECT 1
         FROM pg_catalog.unnest(changed_fields) AS changed_field(field_name)
         WHERE changed_field.field_name <> ALL(ARRAY['stats_refresh_requested_at', 'stats_updated_at', 'updated_at']::text[])
       )`,
    [orgId],
  )
  return rows[0]?.count ?? 0
}

async function getAppRefreshState(appId: string) {
  const { data, error } = await getSupabaseClient()
    .from('app_stats_refresh_state')
    .select('stats_refresh_requested_at,stats_updated_at')
    .eq('app_id', appId)
    .single()

  if (error)
    throw error

  return data
}

async function getOrgRefreshState() {
  const [state] = await executeSQL<{
    manual_refresh_requested_at: string | null
    stats_refresh_requested_at: string | null
    stats_updated_at: string | null
  }>(`
    SELECT manual_refresh_requested_at::text AS manual_refresh_requested_at,
           stats_refresh_requested_at::text AS stats_refresh_requested_at,
           stats_updated_at::text AS stats_updated_at
    FROM public.org_stats_refresh_state
    WHERE org_id = $1
  `, [orgId])

  return state
}

async function getLegacyOrgRefreshState() {
  const [state] = await executeSQL<{
    last_stats_updated_at: string | null
    stats_refresh_requested_at: string | null
    stats_updated_at: string | null
    xmin: string
  }>(`
    SELECT xmin::text AS xmin,
           last_stats_updated_at::text AS last_stats_updated_at,
           stats_refresh_requested_at::text AS stats_refresh_requested_at,
           stats_updated_at::text AS stats_updated_at
    FROM public.orgs
    WHERE id = $1
  `, [orgId])

  return state
}

async function getDateRangeMetrics(scope: 'app' | 'org', metricDateText: string) {
  if (scope === 'app') {
    return getSupabaseClient().rpc('get_app_metrics', {
      p_app_id: staleAppId,
      p_end_date: metricDateText,
      p_org_id: orgId,
      p_start_date: metricDateText,
    })
  }

  return getSupabaseClient().rpc('get_app_metrics', {
    end_date: metricDateText,
    org_id: orgId,
    start_date: metricDateText,
  })
}

describe('chart refresh RPCs', () => {
  const authorizedClient = createAuthClient()
  const unauthorizedClient = createAuthClient()

  beforeAll(async () => {
    const { error: authorizedSignInError } = await authorizedClient.auth.signInWithPassword({
      email: USER_EMAIL,
      password: USER_PASSWORD,
    })
    expect(authorizedSignInError).toBeNull()

    const { error: unauthorizedSignInError } = await unauthorizedClient.auth.signInWithPassword({
      email: USER_EMAIL_NONMEMBER,
      password: USER_PASSWORD_NONMEMBER,
    })
    expect(unauthorizedSignInError).toBeNull()

    await getSupabaseClient().from('orgs').insert({
      created_by: USER_ID,
      id: orgId,
      management_email: USER_EMAIL,
      name: `Chart Refresh Org ${orgId}`,
      updated_at: new Date().toISOString(),
    }).throwOnError()

    await getSupabaseClient().from('org_users').insert({
      org_id: orgId,
      user_id: USER_ID,
      rbac_role_name: 'org_super_admin',
    }).throwOnError()

    await getSupabaseClient().from('apps').insert([
      {
        app_id: staleAppId,
        created_at: new Date().toISOString(),
        icon_url: '',
        last_version: '1.0.0',
        name: 'Stale Chart Refresh App',
        owner_org: orgId,
        updated_at: new Date().toISOString(),
        user_id: USER_ID,
      },
      {
        app_id: freshAppId,
        created_at: new Date().toISOString(),
        icon_url: '',
        last_version: '1.0.0',
        name: 'Fresh Chart Refresh App',
        owner_org: orgId,
        updated_at: new Date().toISOString(),
        user_id: USER_ID,
      },
    ]).throwOnError()

    await resetAndSeedAppDataStats(staleAppId)
  })

  beforeEach(async () => {
    await clearCronStatAppMessages([staleAppId, freshAppId])
    await executeSQL(`
      UPDATE private.manual_stat_app_refresh_cursor
      SET slot_minute = pg_catalog.to_timestamp(0),
          slot_used = 0
      WHERE id = true
    `)

    await getSupabaseClient().from('app_metrics_cache').delete().eq('org_id', orgId).throwOnError()
    await getSupabaseClient().from('orgs').update({
      stats_refresh_requested_at: null,
      stats_updated_at: null,
    }).eq('id', orgId).throwOnError()
    await getSupabaseClient().from('app_stats_refresh_state').update({
      stats_refresh_requested_at: null,
      stats_updated_at: null,
    }).in('app_id', [staleAppId, freshAppId]).throwOnError()
    await executeSQL(`
      INSERT INTO public.org_stats_refresh_state (
        org_id, manual_refresh_requested_at, manual_refresh_scheduled_until, stats_refresh_requested_at, stats_updated_at
      ) VALUES ($1, NULL, NULL, NULL, NULL)
      ON CONFLICT (org_id) DO UPDATE SET
        manual_refresh_requested_at = NULL,
        manual_refresh_scheduled_until = NULL,
        stats_refresh_requested_at = NULL,
        stats_updated_at = NULL
    `, [orgId])
    await getSupabaseClient().from('audit_logs').delete().eq('org_id', orgId).throwOnError()
  })

  afterAll(async () => {
    await clearCronStatAppMessages([staleAppId, freshAppId])
    await executeSQL(`
      UPDATE private.manual_stat_app_refresh_cursor
      SET slot_minute = pg_catalog.to_timestamp(0),
          slot_used = 0
      WHERE id = true
    `)
    await resetAppDataStats(staleAppId)
    await getSupabaseClient().from('app_metrics_cache').delete().eq('org_id', orgId)
    await getSupabaseClient().from('apps').delete().in('app_id', [staleAppId, freshAppId])
    await getSupabaseClient().from('org_users').delete().eq('org_id', orgId)
    await getSupabaseClient().from('orgs').delete().eq('id', orgId)
    await authorizedClient.auth.signOut()
    await unauthorizedClient.auth.signOut()
  })

  it('queue_cron_stat_app_for_app only stamps refresh_requested_at when it enqueues work', async () => {
    await getSupabaseClient().from('app_stats_refresh_state').update({
      stats_updated_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    }).eq('app_id', staleAppId).throwOnError()

    const { data: appBefore } = await getSupabaseClient()
      .from('apps')
      .select('updated_at')
      .eq('app_id', staleAppId)
      .single()

    await getSupabaseClient().rpc('queue_cron_stat_app_for_app', {
      p_app_id: staleAppId,
      p_org_id: orgId,
    }).throwOnError()

    const queuedState = await getAppRefreshState(staleAppId)
    expect(queuedState?.stats_refresh_requested_at).toBeTruthy()
    expect(await countCronStatAppMessages(staleAppId)).toBe(1)

    const { data: appAfter } = await getSupabaseClient()
      .from('apps')
      .select('updated_at')
      .eq('app_id', staleAppId)
      .single()
    expect(appAfter?.updated_at).toBe(appBefore?.updated_at)

    await getSupabaseClient().from('app_stats_refresh_state').update({
      stats_refresh_requested_at: null,
      stats_updated_at: new Date().toISOString(),
    }).eq('app_id', freshAppId).throwOnError()

    await getSupabaseClient().rpc('queue_cron_stat_app_for_app', {
      p_app_id: freshAppId,
      p_org_id: orgId,
    }).throwOnError()

    const skippedState = await getAppRefreshState(freshAppId)
    expect(skippedState?.stats_refresh_requested_at).toBeNull()
    expect(await countCronStatAppMessages(freshAppId)).toBe(0)
  })

  it('only returns app refresh state to users who can read the app', async () => {
    const { data: authorizedState, error: authorizedError } = await authorizedClient
      .rpc('get_app_stats_refresh_state', { p_app_id: staleAppId })
      .single()
    expect(authorizedError).toBeNull()
    expect(authorizedState?.owner_org).toBe(orgId)

    const { data: unauthorizedState, error: unauthorizedError } = await unauthorizedClient
      .rpc('get_app_stats_refresh_state', { p_app_id: staleAppId })
      .maybeSingle()
    expect(unauthorizedError).toBeNull()
    expect(unauthorizedState).toBeNull()
  })

  it('request_app_chart_refresh queues once when stale and rejects users without access', async () => {
    await getSupabaseClient().from('app_stats_refresh_state').update({
      stats_updated_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    }).eq('app_id', staleAppId).throwOnError()

    const { data: firstResponse, error: firstError } = await authorizedClient.rpc('request_app_chart_refresh', {
      app_id: staleAppId,
    }).single()

    expect(firstError).toBeNull()
    expect(firstResponse?.queued_app_ids).toEqual([staleAppId])
    expect(firstResponse?.queued_count).toBe(1)
    expect(firstResponse?.skipped_count).toBe(0)
    expect(await countCronStatAppMessages(staleAppId)).toBe(1)
    expect(await countStatsRefreshAuditLogs()).toBe(0)

    const { data: secondResponse, error: secondError } = await authorizedClient.rpc('request_app_chart_refresh', {
      app_id: staleAppId,
    }).single()

    expect(secondError).toBeNull()
    expect(secondResponse?.queued_count).toBe(0)
    expect(secondResponse?.skipped_count).toBe(1)
    expect(await countCronStatAppMessages(staleAppId)).toBe(1)

    const { data: deniedData, error: deniedError } = await unauthorizedClient.rpc('request_app_chart_refresh', {
      app_id: staleAppId,
    }).single()

    expect(deniedData).toBeNull()
    expect(deniedError?.message).toContain('App access denied')
  })

  it('request_org_chart_refresh stamps org refresh state and only queues stale apps', async () => {
    await getSupabaseClient().from('app_stats_refresh_state').update({
      stats_updated_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    }).eq('app_id', staleAppId).throwOnError()
    await getSupabaseClient().from('app_stats_refresh_state').update({
      stats_updated_at: new Date().toISOString(),
    }).eq('app_id', freshAppId).throwOnError()

    const legacyStateBefore = await getLegacyOrgRefreshState()
    const { data, error } = await authorizedClient.rpc('request_org_chart_refresh', {
      org_id: orgId,
    }).single()

    expect(error).toBeNull()
    expect(data?.queued_app_ids).toEqual([staleAppId])
    expect(data?.queued_count).toBe(1)
    expect(data?.skipped_count).toBe(1)
    expect(data?.requested_at).toBeTruthy()

    const orgState = await getOrgRefreshState()
    expect(orgState?.manual_refresh_requested_at).toBeTruthy()
    expect(orgState?.stats_refresh_requested_at).toBeNull()
    expect(await getLegacyOrgRefreshState()).toEqual(legacyStateBefore)

    const staleState = await getAppRefreshState(staleAppId)
    const freshState = await getAppRefreshState(freshAppId)
    expect(staleState?.stats_refresh_requested_at).toBeTruthy()
    expect(freshState?.stats_refresh_requested_at).toBeNull()
    expect(await countCronStatAppMessages(staleAppId)).toBe(1)
    expect(await countCronStatAppMessages(freshAppId)).toBe(0)
    expect(await countStatsRefreshAuditLogs()).toBe(0)
  })

  it('request_org_chart_refresh preserves the current org request marker when no apps are queued', async () => {
    const inProgressRequestedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString()

    await executeSQL(`
      UPDATE public.org_stats_refresh_state
      SET manual_refresh_requested_at = $2
      WHERE org_id = $1
    `, [orgId, inProgressRequestedAt])
    await getSupabaseClient().from('app_stats_refresh_state').update({
      stats_refresh_requested_at: inProgressRequestedAt,
      stats_updated_at: new Date().toISOString(),
    }).in('app_id', [staleAppId, freshAppId]).throwOnError()

    const beforeOrgState = await getOrgRefreshState()
    const legacyStateBefore = await getLegacyOrgRefreshState()
    expect(beforeOrgState?.manual_refresh_requested_at).toBeTruthy()

    const { data, error } = await authorizedClient.rpc('request_org_chart_refresh', {
      org_id: orgId,
    }).single()

    expect(error).toBeNull()
    expect(data?.queued_app_ids).toEqual([])
    expect(data?.queued_count).toBe(0)
    expect(data?.skipped_count).toBe(2)
    expect(new Date(`${data?.requested_at}Z`).toISOString()).toBe(inProgressRequestedAt)

    const afterOrgState = await getOrgRefreshState()
    expect(afterOrgState).toEqual(beforeOrgState)
    expect(await getLegacyOrgRefreshState()).toEqual(legacyStateBefore)
    expect(await countCronStatAppMessages(staleAppId)).toBe(0)
    expect(await countCronStatAppMessages(freshAppId)).toBe(0)
  })

  it('request_org_chart_refresh staggers stale apps at 10 per minute aligned to minute boundaries', async () => {
    const burstOrgId = randomUUID()
    const prefix = `com.chart.refresh.burst.${randomUUID().slice(0, 8)}`
    const appIds = Array.from({ length: 25 }, (_, index) => `${prefix}.app${String(index).padStart(2, '0')}`)

    await getSupabaseClient().from('orgs').insert({
      created_by: USER_ID,
      id: burstOrgId,
      management_email: USER_EMAIL,
      name: `Chart Refresh Burst Org ${burstOrgId}`,
      updated_at: new Date().toISOString(),
    }).throwOnError()
    await getSupabaseClient().from('org_users').insert({
      org_id: burstOrgId,
      user_id: USER_ID,
      rbac_role_name: 'org_super_admin',
    }).throwOnError()
    await getSupabaseClient().from('apps').insert(
      appIds.map(appId => ({
        app_id: appId,
        created_at: new Date().toISOString(),
        icon_url: '',
        last_version: '1.0.0',
        name: `Burst App ${appId}`,
        owner_org: burstOrgId,
        updated_at: new Date().toISOString(),
        user_id: USER_ID,
      })),
    ).throwOnError()

    try {
      const [{ before_epoch: beforeEpoch }] = await executeSQL<{ before_epoch: number }>(
        `SELECT EXTRACT(EPOCH FROM pg_catalog.clock_timestamp())::float AS before_epoch`,
      )
      const { data, error } = await authorizedClient.rpc('request_org_chart_refresh', {
        org_id: burstOrgId,
      }).single()

      expect(error).toBeNull()
      expect(data?.queued_count).toBe(25)
      expect(data?.skipped_count).toBe(0)
      expect(data?.queued_app_ids).toEqual(appIds)

      const rows = await executeSQL<{
        app_id: string
        delay_seconds: number
        vt: string
        vt_epoch: number
        vt_second: number
      }>(
        `SELECT
          message->'payload'->>'appId' AS app_id,
          EXTRACT(EPOCH FROM vt)::float - $2::float AS delay_seconds,
          vt::text AS vt,
          EXTRACT(EPOCH FROM vt)::float AS vt_epoch,
          EXTRACT(SECOND FROM vt)::float AS vt_second
        FROM pgmq.q_cron_stat_app
        WHERE message->'payload'->>'orgId' = $1
        ORDER BY msg_id`,
        [burstOrgId, beforeEpoch],
      )

      expect(rows).toHaveLength(25)
      const slot0 = rows.slice(0, 10)
      const slot1 = rows.slice(10, 20)
      const slot2 = rows.slice(20, 25)

      for (const row of slot0) {
        expect(row.delay_seconds).toBeGreaterThanOrEqual(-1)
        expect(row.delay_seconds).toBeLessThanOrEqual(5)
      }

      const slot1Epochs = slot1.map(row => row.vt_epoch)
      expect(Math.max(...slot1Epochs) - Math.min(...slot1Epochs)).toBeLessThanOrEqual(1)
      for (const row of slot1) {
        expect(row.delay_seconds).toBeGreaterThanOrEqual(9)
        expect(row.delay_seconds).toBeLessThanOrEqual(75)
        expect(row.vt_second >= 58 || row.vt_second <= 2).toBe(true)
      }

      const slot1Epoch = slot1[0]!.vt_epoch
      for (const row of slot2) {
        expect(Math.abs((row.vt_epoch - slot1Epoch) - 60)).toBeLessThanOrEqual(2)
      }

      const { data: repeatData, error: repeatError } = await authorizedClient.rpc('request_org_chart_refresh', {
        org_id: burstOrgId,
      }).single()

      expect(repeatError).toBeNull()
      expect(repeatData?.queued_count).toBe(0)
      expect(repeatData?.skipped_count).toBe(25)

      const rowsAfter = await executeSQL<{ app_id: string, vt: string }>(
        `SELECT message->'payload'->>'appId' AS app_id, vt::text AS vt
        FROM pgmq.q_cron_stat_app
        WHERE message->'payload'->>'orgId' = $1
        ORDER BY msg_id`,
        [burstOrgId],
      )
      expect(rowsAfter.slice(10)).toEqual(rows.slice(10).map(({ app_id, vt }) => ({ app_id, vt })))

      // Simulate > 5 min elapsed during a long manual refresh: slot 0 finished
      // inside this manual generation while slots 1 & 2 remain queued. Even
      // after process_cron_stats_jobs() runs, a repeat org refresh must neither
      // re-enqueue slot 0 nor shift parked manual jobs.
      const finishedAppIds = appIds.slice(0, 10)
      const parkedAppIds = appIds.slice(10)
      await getSupabaseClient().from('app_versions').insert(
        appIds.map(appId => ({ app_id: appId, name: '1.0.0', owner_org: burstOrgId })),
      ).throwOnError()
      await executeSQL(
        `UPDATE public.org_stats_refresh_state
         SET manual_refresh_requested_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '7 minutes'
         WHERE org_id = $1`,
        [burstOrgId],
      )
      await executeSQL(
        `UPDATE public.app_stats_refresh_state
         SET stats_refresh_requested_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '7 minutes',
             stats_updated_at = CASE
               WHEN app_id = ANY($2::varchar[])
               THEN pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '6 minutes'
               ELSE NULL
             END
         WHERE owner_org = $1`,
        [burstOrgId, finishedAppIds],
      )
      await clearCronStatAppMessages(finishedAppIds)

      const { data: midStaggerRepeat, error: midStaggerRepeatError } = await authorizedClient.rpc('request_org_chart_refresh', {
        org_id: burstOrgId,
      }).single()
      expect(midStaggerRepeatError).toBeNull()
      expect(midStaggerRepeat?.queued_count).toBe(0)
      expect(midStaggerRepeat?.skipped_count).toBe(25)
      expect(await executeSQL(
        `SELECT 1 FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = ANY($1::varchar[])`,
        [finishedAppIds],
      )).toEqual([])

      const parkedStateBefore = await executeSQL<{ app_id: string, stats_refresh_requested_at: string }>(
        `SELECT app_id, stats_refresh_requested_at::text AS stats_refresh_requested_at
         FROM public.app_stats_refresh_state
         WHERE app_id = ANY($1::varchar[])
         ORDER BY app_id`,
        [parkedAppIds],
      )

      await executeSQL(`SELECT public.process_cron_stats_jobs()`)

      const parkedStateAfterCron = await executeSQL<{ app_id: string, stats_refresh_requested_at: string }>(
        `SELECT app_id, stats_refresh_requested_at::text AS stats_refresh_requested_at
         FROM public.app_stats_refresh_state
         WHERE app_id = ANY($1::varchar[])
         ORDER BY app_id`,
        [parkedAppIds],
      )
      expect(parkedStateAfterCron).toEqual(parkedStateBefore)

      const { data: postCronRepeat, error: postCronRepeatError } = await authorizedClient.rpc('request_org_chart_refresh', {
        org_id: burstOrgId,
      }).single()
      expect(postCronRepeatError).toBeNull()
      expect(postCronRepeat?.queued_count).toBe(0)
      expect(postCronRepeat?.skipped_count).toBe(25)

      const rowsAfterCronRepeat = await executeSQL<{ app_id: string, vt: string }>(
        `SELECT message->'payload'->>'appId' AS app_id, vt::text AS vt
         FROM pgmq.q_cron_stat_app
         WHERE message->'payload'->>'appId' = ANY($1::varchar[])
         ORDER BY msg_id`,
        [parkedAppIds],
      )
      expect(rowsAfterCronRepeat).toEqual(rows.slice(10).map(({ app_id, vt }) => ({ app_id, vt })))

      // Adding and queueing a new app mid-stagger advances manual_refresh_requested_at;
      // the active generation boundary must stay anchored to the oldest pending manual job.
      const newAppId = `${prefix}.app99`
      await clearCronStatAppMessages(finishedAppIds)
      await executeSQL(
        `UPDATE public.app_stats_refresh_state
         SET stats_refresh_requested_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '7 minutes'
         WHERE app_id = ANY($1::varchar[])`,
        [finishedAppIds],
      )
      await getSupabaseClient().from('apps').insert({
        app_id: newAppId,
        created_at: new Date().toISOString(),
        icon_url: '',
        last_version: '1.0.0',
        name: 'Joined Mid-Stagger App',
        owner_org: burstOrgId,
        updated_at: new Date().toISOString(),
        user_id: USER_ID,
      }).throwOnError()

      const { data: joinData, error: joinError } = await authorizedClient.rpc('request_org_chart_refresh', {
        org_id: burstOrgId,
      }).single()
      expect(joinError).toBeNull()
      expect(joinData?.queued_app_ids).toEqual([newAppId])

      const maxParkedEpoch = Math.max(...rows.slice(10).map(row => row.vt_epoch))
      const [joinedRow] = await executeSQL<{ vt_epoch: number, vt_second: number }>(
        `SELECT
           EXTRACT(EPOCH FROM vt)::float AS vt_epoch,
           EXTRACT(SECOND FROM vt)::float AS vt_second
         FROM pgmq.q_cron_stat_app
         WHERE message->'payload'->>'appId' = $1`,
        [newAppId],
      )
      expect(joinedRow).toBeDefined()
      expect(Math.abs(joinedRow!.vt_epoch - maxParkedEpoch)).toBeLessThanOrEqual(2)
      expect(joinedRow!.vt_second >= 58 || joinedRow!.vt_second <= 2).toBe(true)

      const { data: postJoinRepeat, error: postJoinRepeatError } = await authorizedClient.rpc('request_org_chart_refresh', {
        org_id: burstOrgId,
      }).single()
      expect(postJoinRepeatError).toBeNull()
      expect(postJoinRepeat?.queued_count).toBe(0)
      expect(await executeSQL(
        `SELECT 1 FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = ANY($1::varchar[])`,
        [finishedAppIds],
      )).toEqual([])

      // Simulate all originally queued apps (parkedAppIds) finishing while newAppId
      // remains queued: manualGenerationStartedAt keeps the boundary anchored.
      await executeSQL(
        `UPDATE public.app_stats_refresh_state
         SET stats_updated_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '1 minute'
         WHERE app_id = ANY($1::varchar[])`,
        [parkedAppIds],
      )
      await clearCronStatAppMessages(parkedAppIds)

      const { data: postOriginalDrained, error: postOriginalDrainedError } = await authorizedClient.rpc('request_org_chart_refresh', {
        org_id: burstOrgId,
      }).single()
      expect(postOriginalDrainedError).toBeNull()
      expect(postOriginalDrained?.queued_count).toBe(0)
      expect(await executeSQL(
        `SELECT 1 FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = ANY($1::varchar[])`,
        [finishedAppIds],
      )).toEqual([])

      // An expired generation anchor (> ceil(26/10) + 10 = 13 min) releases
      // healthy apps so overlapping failing apps cannot block manual refreshes.
      await executeSQL(
        `UPDATE public.app_stats_refresh_state
         SET stats_refresh_requested_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '30 minutes'
         WHERE app_id = $1`,
        [newAppId],
      )
      await executeSQL(
        `UPDATE pgmq.q_cron_stat_app
         SET message = pg_catalog.jsonb_set(
           message,
           ARRAY['payload', 'manualGenerationStartedAt'],
           pg_catalog.to_jsonb(
             pg_catalog.to_char(
               pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '30 minutes',
               'YYYY-MM-DD"T"HH24:MI:SS.US'
             )
           ),
           true
         )
         WHERE message->'payload'->>'appId' = $1`,
        [newAppId],
      )

      const { data: postExpiredAnchor, error: postExpiredAnchorError } = await authorizedClient.rpc('request_org_chart_refresh', {
        org_id: burstOrgId,
      }).single()
      expect(postExpiredAnchorError).toBeNull()
      expect(postExpiredAnchor?.queued_count).toBeGreaterThanOrEqual(10)
      expect((await executeSQL(
        `SELECT 1 FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = ANY($1::varchar[])`,
        [finishedAppIds],
      )).length).toBeGreaterThan(0)
      await clearCronStatAppMessages([newAppId])
    }
    finally {
      await clearCronStatAppMessages(appIds)
      await executeSQL(`DELETE FROM public.app_versions WHERE owner_org = $1`, [burstOrgId])
      await executeSQL(`DELETE FROM public.app_stats_refresh_state WHERE owner_org = $1`, [burstOrgId])
      await executeSQL(`DELETE FROM public.org_stats_refresh_state WHERE org_id = $1`, [burstOrgId])
      await getSupabaseClient().from('audit_logs').delete().eq('org_id', burstOrgId)
      await getSupabaseClient().from('apps').delete().eq('owner_org', burstOrgId)
      await getSupabaseClient().from('org_users').delete().eq('org_id', burstOrgId)
      await getSupabaseClient().from('orgs').delete().eq('id', burstOrgId)
    }
  })

  it('request_org_chart_refresh bin-packs incremental app additions into existing tail slot capacity', async () => {
    const packOrgId = randomUUID()
    const prefix = `com.chart.refresh.pack.${randomUUID().slice(0, 8)}`
    const allPackAppIds = Array.from({ length: 22 }, (_, index) => `${prefix}.app${String(index + 1).padStart(2, '0')}`)

    await getSupabaseClient().from('orgs').insert({
      created_by: USER_ID,
      id: packOrgId,
      management_email: USER_EMAIL,
      name: `Chart Refresh Pack Org ${packOrgId}`,
      updated_at: new Date().toISOString(),
    }).throwOnError()
    await getSupabaseClient().from('org_users').insert({
      org_id: packOrgId,
      user_id: USER_ID,
      rbac_role_name: 'org_super_admin',
    }).throwOnError()

    try {
      const [{ started_epoch: startedEpoch }] = await executeSQL<{ started_epoch: number }>(
        `SELECT EXTRACT(EPOCH FROM pg_catalog.clock_timestamp())::float AS started_epoch`,
      )
      await getSupabaseClient().from('apps').insert(
        allPackAppIds.slice(0, 2).map(appId => ({
          app_id: appId,
          created_at: new Date().toISOString(),
          icon_url: '',
          last_version: '1.0.0',
          name: `Pack App ${appId}`,
          owner_org: packOrgId,
          updated_at: new Date().toISOString(),
          user_id: USER_ID,
        })),
      ).throwOnError()
      const { error: initialError } = await authorizedClient.rpc('request_org_chart_refresh', {
        org_id: packOrgId,
      }).single()
      expect(initialError).toBeNull()

      for (const appId of allPackAppIds.slice(2)) {
        await getSupabaseClient().from('apps').insert({
          app_id: appId,
          created_at: new Date().toISOString(),
          icon_url: '',
          last_version: '1.0.0',
          name: `Pack App ${appId}`,
          owner_org: packOrgId,
          updated_at: new Date().toISOString(),
          user_id: USER_ID,
        }).throwOnError()
        const { error: stepError } = await authorizedClient.rpc('request_org_chart_refresh', {
          org_id: packOrgId,
        }).single()
        expect(stepError).toBeNull()
      }

      const queued = await executeSQL<{ vt_epoch: number, bucket: string }>(
        `SELECT
           EXTRACT(EPOCH FROM vt)::float AS vt_epoch,
           CASE
             WHEN EXTRACT(EPOCH FROM vt)::float <= $2::float + 5
             THEN pg_catalog.date_trunc('minute', pg_catalog.to_timestamp($2::float))::text
             ELSE pg_catalog.date_trunc('minute', vt + INTERVAL '10 seconds')::text
           END AS bucket
         FROM pgmq.q_cron_stat_app
         WHERE message->'payload'->>'orgId' = $1`,
        [packOrgId, startedEpoch],
      )
      expect(queued).toHaveLength(22)
      const maxDelay = Math.max(...queued.map(row => row.vt_epoch)) - startedEpoch
      expect(maxDelay).toBeLessThanOrEqual(195)
      const counts = new Map<string, number>()
      for (const row of queued)
        counts.set(row.bucket, (counts.get(row.bucket) ?? 0) + 1)
      for (const count of counts.values())
        expect(count).toBeLessThanOrEqual(10)
    }
    finally {
      await clearCronStatAppMessages(allPackAppIds)
      await executeSQL(`DELETE FROM public.app_stats_refresh_state WHERE owner_org = $1`, [packOrgId])
      await executeSQL(`DELETE FROM public.org_stats_refresh_state WHERE org_id = $1`, [packOrgId])
      await getSupabaseClient().from('audit_logs').delete().eq('org_id', packOrgId)
      await getSupabaseClient().from('apps').delete().eq('owner_org', packOrgId)
      await getSupabaseClient().from('org_users').delete().eq('org_id', packOrgId)
      await getSupabaseClient().from('orgs').delete().eq('id', packOrgId)
    }
  })

  it('request_org_chart_refresh enforces a global 10/min budget across orgs and persists reservations after consumption', async () => {
    const orgA = randomUUID()
    const orgB = randomUUID()
    const durableOrg = randomUUID()
    const smallOrg = randomUUID()
    const prefix = `com.chart.refresh.global.${randomUUID().slice(0, 8)}`
    const appsA = Array.from({ length: 15 }, (_, index) => `${prefix}.a.${String(index + 1).padStart(2, '0')}`)
    const appsB = Array.from({ length: 15 }, (_, index) => `${prefix}.b.${String(index + 1).padStart(2, '0')}`)
    const smallApp = `${prefix}.small.01`
    const durableApps = Array.from({ length: 20 }, (_, index) => `${prefix}.d.${String(index + 1).padStart(2, '0')}`)
    const durableNewApps = Array.from({ length: 3 }, (_, index) => `${prefix}.d.new.${index + 1}`)

    for (const [id, name] of [[orgA, 'Global A'], [orgB, 'Global B'], [smallOrg, 'Global Small'], [durableOrg, 'Global Durable']] as const) {
      await getSupabaseClient().from('orgs').insert({
        created_by: USER_ID,
        id,
        management_email: USER_EMAIL,
        name: `${name} ${id}`,
        updated_at: new Date().toISOString(),
      }).throwOnError()
      await getSupabaseClient().from('org_users').insert({
        org_id: id,
        user_id: USER_ID,
        rbac_role_name: 'org_super_admin',
      }).throwOnError()
    }

    try {
      await getSupabaseClient().from('apps').insert([
        ...appsA.map(appId => ({ app_id: appId, created_at: new Date().toISOString(), icon_url: '', last_version: '1.0.0', name: appId, owner_org: orgA, updated_at: new Date().toISOString(), user_id: USER_ID })),
        ...appsB.map(appId => ({ app_id: appId, created_at: new Date().toISOString(), icon_url: '', last_version: '1.0.0', name: appId, owner_org: orgB, updated_at: new Date().toISOString(), user_id: USER_ID })),
        { app_id: smallApp, created_at: new Date().toISOString(), icon_url: '', last_version: '1.0.0', name: smallApp, owner_org: smallOrg, updated_at: new Date().toISOString(), user_id: USER_ID },
      ]).throwOnError()

      const [{ started_epoch: startedEpoch }] = await executeSQL<{ started_epoch: number }>(
        `SELECT EXTRACT(EPOCH FROM pg_catalog.clock_timestamp())::float AS started_epoch`,
      )
      expect((await authorizedClient.rpc('request_org_chart_refresh', { org_id: orgA }).single()).error).toBeNull()
      expect((await authorizedClient.rpc('request_org_chart_refresh', { org_id: orgB }).single()).error).toBeNull()

      const combined = await executeSQL<{ bucket: string }>(
        `SELECT
           CASE
             WHEN EXTRACT(EPOCH FROM vt)::float <= $3::float + 5
             THEN pg_catalog.date_trunc('minute', pg_catalog.to_timestamp($3::float))::text
             ELSE pg_catalog.date_trunc('minute', vt + INTERVAL '10 seconds')::text
           END AS bucket
         FROM pgmq.q_cron_stat_app
         WHERE message->'payload'->>'orgId' IN ($1, $2)`,
        [orgA, orgB, startedEpoch],
      )
      expect(combined).toHaveLength(30)
      const counts = new Map<string, number>()
      for (const row of combined)
        counts.set(row.bucket, (counts.get(row.bucket) ?? 0) + 1)
      for (const count of counts.values())
        expect(count).toBeLessThanOrEqual(10)

      // Small org behind orgA + orgB (30 apps = 3 full slots) receives global scheduled_until.
      const { data: smallRefresh, error: smallRefreshError } = await authorizedClient
        .rpc('request_org_chart_refresh', { org_id: smallOrg })
        .single()
      expect(smallRefreshError).toBeNull()
      expect(smallRefresh?.queued_count).toBe(1)
      expect(smallRefresh?.scheduled_until).toBeTruthy()
      const [smallQueueRow] = await executeSQL<{ vt_utc: string }>(
        `SELECT pg_catalog.timezone('UTC', vt)::text AS vt_utc
         FROM pgmq.q_cron_stat_app
         WHERE message->'payload'->>'orgId' = $1`,
        [smallOrg],
      )
      expect(smallQueueRow).toBeTruthy()
      const scheduledMs = Date.parse(`${smallRefresh?.scheduled_until}Z`)
      const vtMs = Date.parse(`${smallQueueRow!.vt_utc}Z`)
      expect(Math.abs(scheduledMs - vtMs)).toBeLessThanOrEqual(1000)
      expect((vtMs / 1000) - startedEpoch).toBeGreaterThanOrEqual(120)

      const { data: pendingState, error: pendingStateError } = await authorizedClient
        .rpc('get_org_stats_refresh_state', { p_org_id: smallOrg })
        .single()
      expect(pendingStateError).toBeNull()
      expect(pendingState?.stats_refresh_scheduled_until).toBe(smallRefresh?.scheduled_until)

      await executeSQL(
        `UPDATE public.org_stats_refresh_state
         SET stats_updated_at = GREATEST(manual_refresh_requested_at, COALESCE(stats_refresh_requested_at, manual_refresh_requested_at))
         WHERE org_id = $1`,
        [smallOrg],
      )
      const { data: settledState, error: settledStateError } = await authorizedClient
        .rpc('get_org_stats_refresh_state', { p_org_id: smallOrg })
        .single()
      expect(settledStateError).toBeNull()
      expect(settledState?.stats_refresh_scheduled_until).toBeNull()

      // Durable reservation after full consumption in the same minute.
      await clearCronStatAppMessages([...appsA, ...appsB, smallApp])
      await executeSQL(`UPDATE private.manual_stat_app_refresh_cursor SET slot_minute = pg_catalog.to_timestamp(0), slot_used = 0 WHERE id = true`)

      await getSupabaseClient().from('apps').insert(
        durableApps.map(appId => ({ app_id: appId, created_at: new Date().toISOString(), icon_url: '', last_version: '1.0.0', name: appId, owner_org: durableOrg, updated_at: new Date().toISOString(), user_id: USER_ID })),
      ).throwOnError()
      expect((await authorizedClient.rpc('request_org_chart_refresh', { org_id: durableOrg }).single()).error).toBeNull()
      await clearCronStatAppMessages(durableApps)

      await getSupabaseClient().from('apps').insert(
        durableNewApps.map(appId => ({ app_id: appId, created_at: new Date().toISOString(), icon_url: '', last_version: '1.0.0', name: appId, owner_org: durableOrg, updated_at: new Date().toISOString(), user_id: USER_ID })),
      ).throwOnError()
      const [{ before_epoch: beforeDurable }] = await executeSQL<{ before_epoch: number }>(
        `SELECT EXTRACT(EPOCH FROM pg_catalog.clock_timestamp())::float AS before_epoch`,
      )
      const { data: durableResult, error: durableError } = await authorizedClient.rpc('request_org_chart_refresh', { org_id: durableOrg }).single()
      expect(durableError).toBeNull()
      expect(durableResult?.queued_count).toBe(3)

      const deferredRows = await executeSQL<{ delay_seconds: number, vt_second: number }>(
        `SELECT
           EXTRACT(EPOCH FROM vt)::float - $2::float AS delay_seconds,
           EXTRACT(SECOND FROM vt)::float AS vt_second
         FROM pgmq.q_cron_stat_app
         WHERE message->'payload'->>'orgId' = $1`,
        [durableOrg, beforeDurable],
      )
      expect(deferredRows).toHaveLength(3)
      for (const row of deferredRows) {
        expect(row.delay_seconds).toBeGreaterThanOrEqual(55)
        expect(row.vt_second >= 58 || row.vt_second <= 2).toBe(true)
      }
      const [cursor] = await executeSQL<{ slot_used: number }>(
        `SELECT slot_used FROM private.manual_stat_app_refresh_cursor WHERE id = true`,
      )
      expect(cursor?.slot_used).toBe(3)
    }
    finally {
      await clearCronStatAppMessages([...appsA, ...appsB, smallApp, ...durableApps, ...durableNewApps])
      for (const id of [orgA, orgB, smallOrg, durableOrg]) {
        await executeSQL(`DELETE FROM public.app_stats_refresh_state WHERE owner_org = $1`, [id])
        await executeSQL(`DELETE FROM public.org_stats_refresh_state WHERE org_id = $1`, [id])
        await getSupabaseClient().from('audit_logs').delete().eq('org_id', id)
        await getSupabaseClient().from('apps').delete().eq('owner_org', id)
        await getSupabaseClient().from('org_users').delete().eq('org_id', id)
        await getSupabaseClient().from('orgs').delete().eq('id', id)
      }
    }
  })

  it('request_org_chart_refresh promotes a cron-parked app to readable immediately', async () => {
    await getSupabaseClient().from('app_stats_refresh_state').update({
      stats_updated_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    }).eq('app_id', staleAppId).throwOnError()
    await getSupabaseClient().from('app_stats_refresh_state').update({
      stats_updated_at: new Date().toISOString(),
    }).eq('app_id', freshAppId).throwOnError()

    await getSupabaseClient().rpc('queue_cron_stat_app_for_app', {
      p_app_id: staleAppId,
      p_delay_seconds: 1800,
      p_org_id: orgId,
    }).throwOnError()

    const [parkedBefore] = await executeSQL<{ parked: boolean }>(
      `SELECT vt > pg_catalog.clock_timestamp() + interval '10 minutes' AS parked
       FROM pgmq.q_cron_stat_app
       WHERE message->'payload'->>'appId' = $1`,
      [staleAppId],
    )
    expect(parkedBefore?.parked).toBe(true)

    const { data: firstResponse, error: firstError } = await authorizedClient.rpc('request_org_chart_refresh', {
      org_id: orgId,
    }).single()

    expect(firstError).toBeNull()
    expect(firstResponse?.queued_app_ids).toEqual([staleAppId])
    expect(firstResponse?.queued_count).toBe(1)

    const [promoted] = await executeSQL<{ readable: boolean }>(
      `SELECT vt <= pg_catalog.clock_timestamp() AS readable
       FROM pgmq.q_cron_stat_app
       WHERE message->'payload'->>'appId' = $1`,
      [staleAppId],
    )
    expect(promoted?.readable).toBe(true)

    const { data: secondResponse, error: secondError } = await authorizedClient.rpc('request_org_chart_refresh', {
      org_id: orgId,
    }).single()

    expect(secondError).toBeNull()
    expect(secondResponse?.queued_count).toBe(0)
  })

  it('request_org_chart_refresh tracks a retained earlier cron job without delaying it or moving the cursor', async () => {
    const retainedOrg = randomUUID()
    const retainedApp = `com.chart.refresh.retained.${randomUUID().slice(0, 8)}`
    await getSupabaseClient().from('orgs').insert({
      created_by: USER_ID,
      id: retainedOrg,
      management_email: USER_EMAIL,
      name: `Retained Cron ${retainedOrg}`,
      updated_at: new Date().toISOString(),
    }).throwOnError()
    await getSupabaseClient().from('org_users').insert({
      org_id: retainedOrg,
      user_id: USER_ID,
      rbac_role_name: 'org_super_admin',
    }).throwOnError()

    try {
      await getSupabaseClient().from('apps').insert({
        app_id: retainedApp,
        created_at: new Date().toISOString(),
        icon_url: '',
        last_version: '1.0.0',
        name: retainedApp,
        owner_org: retainedOrg,
        updated_at: new Date().toISOString(),
        user_id: USER_ID,
      }).throwOnError()

      const [{ cursor_target: cursorTarget }] = await executeSQL<{ cursor_target: string }>(
        `UPDATE private.manual_stat_app_refresh_cursor
         SET slot_minute = pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp() + INTERVAL '10 seconds') + INTERVAL '10 minutes',
             slot_used = 0
         WHERE id = true
         RETURNING slot_minute::text AS cursor_target`,
      )
      await executeSQL(`DELETE FROM public.org_stats_refresh_state WHERE org_id = $1`, [retainedOrg])
      await getSupabaseClient().rpc('queue_cron_stat_app_for_app', {
        p_app_id: retainedApp,
        p_delay_seconds: 480,
        p_org_id: retainedOrg,
      }).throwOnError()

      const [beforeRow] = await executeSQL<{ vt_utc: string }>(
        `SELECT pg_catalog.timezone('UTC', vt)::text AS vt_utc
         FROM pgmq.q_cron_stat_app
         WHERE message->'payload'->>'appId' = $1`,
        [retainedApp],
      )

      const { data: first, error: firstError } = await authorizedClient
        .rpc('request_org_chart_refresh', { org_id: retainedOrg })
        .single()
      expect(firstError).toBeNull()
      expect(first?.queued_count).toBe(1)
      expect(first?.requested_at).toBeTruthy()
      expect(first?.scheduled_until).toBeTruthy()

      const [afterRow] = await executeSQL<{ vt_utc: string, retained: boolean }>(
        `SELECT
           pg_catalog.timezone('UTC', vt)::text AS vt_utc,
           COALESCE((message->'payload'->>'retainedCronSlot')::boolean, false) AS retained
         FROM pgmq.q_cron_stat_app
         WHERE message->'payload'->>'appId' = $1`,
        [retainedApp],
      )
      expect(afterRow?.vt_utc).toBe(beforeRow?.vt_utc)
      expect(afterRow?.retained).toBe(true)
      expect(Date.parse(`${first?.scheduled_until}Z`)).toBe(Date.parse(`${beforeRow?.vt_utc}Z`))

      const { data: state, error: stateError } = await authorizedClient
        .rpc('get_org_stats_refresh_state', { p_org_id: retainedOrg })
        .single()
      expect(stateError).toBeNull()
      expect(state?.stats_refresh_scheduled_until).toBe(first?.scheduled_until)

      const [cursorAfter] = await executeSQL<{ slot_minute: string, slot_used: number }>(
        `SELECT slot_minute::text AS slot_minute, slot_used
         FROM private.manual_stat_app_refresh_cursor
         WHERE id = true`,
      )
      expect(cursorAfter).toEqual({ slot_minute: cursorTarget, slot_used: 0 })
    }
    finally {
      await clearCronStatAppMessages([retainedApp])
      await executeSQL(`DELETE FROM public.app_stats_refresh_state WHERE owner_org = $1`, [retainedOrg])
      await executeSQL(`DELETE FROM public.org_stats_refresh_state WHERE org_id = $1`, [retainedOrg])
      await getSupabaseClient().from('audit_logs').delete().eq('org_id', retainedOrg)
      await getSupabaseClient().from('apps').delete().eq('owner_org', retainedOrg)
      await getSupabaseClient().from('org_users').delete().eq('org_id', retainedOrg)
      await getSupabaseClient().from('orgs').delete().eq('id', retainedOrg)
    }
  })

  it('returns org refresh state only to callers with org.read access', async () => {
    const updatedAt = new Date(Date.now() - 60_000).toISOString()
    const requestedAt = new Date().toISOString()
    await executeSQL(`
      UPDATE public.org_stats_refresh_state
      SET stats_updated_at = $2, manual_refresh_requested_at = $3
      WHERE org_id = $1
    `, [orgId, updatedAt, requestedAt])

    const { data: authorizedState, error: authorizedError } = await authorizedClient
      .rpc('get_org_stats_refresh_state', { p_org_id: orgId })
      .single()
    expect(authorizedError).toBeNull()
    expect(new Date(`${authorizedState?.stats_updated_at}Z`).toISOString()).toBe(updatedAt)
    expect(new Date(`${authorizedState?.stats_refresh_requested_at}Z`).toISOString()).toBe(requestedAt)

    const { data: unauthorizedState, error: unauthorizedError } = await unauthorizedClient
      .rpc('get_org_stats_refresh_state', { p_org_id: orgId })
      .maybeSingle()
    expect(unauthorizedError).toBeNull()
    expect(unauthorizedState).toBeNull()

    const { error: directReadError } = await authorizedClient
      .from('org_stats_refresh_state')
      .select('org_id')
      .eq('org_id', orgId)
    expect(directReadError).not.toBeNull()
  })

  it('keeps org refresh state private and outside logical replication publications', async () => {
    const [privileges] = await executeSQL<{
      anon_select: boolean
      authenticated_select: boolean
    }>(`
      SELECT
        has_table_privilege('anon', 'public.org_stats_refresh_state', 'SELECT') AS anon_select,
        has_table_privilege('authenticated', 'public.org_stats_refresh_state', 'SELECT') AS authenticated_select
    `)
    const publicationRows = await executeSQL(`
      SELECT pubname
      FROM pg_catalog.pg_publication_tables
      WHERE schemaname = 'public'
        AND tablename = 'org_stats_refresh_state'
    `)

    expect(privileges).toEqual({
      anon_select: false,
      authenticated_select: false,
    })
    expect(publicationRows).toEqual([])
  })

  it('get_orgs_v7 returns state timestamps and falls back only when the state row is missing', async () => {
    const legacyUpdatedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString()
    const legacyRequestedAt = new Date(Date.now() - 9 * 60 * 1000).toISOString()
    const stateUpdatedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString()
    const stateRequestedAt = new Date(Date.now() - 60 * 1000).toISOString()

    await getSupabaseClient().from('orgs').update({
      stats_refresh_requested_at: legacyRequestedAt,
      stats_updated_at: legacyUpdatedAt,
    }).eq('id', orgId).throwOnError()
    await executeSQL(`
      UPDATE public.org_stats_refresh_state
      SET stats_updated_at = $2, manual_refresh_requested_at = $3,
          stats_refresh_requested_at = $2
      WHERE org_id = $1
    `, [orgId, stateUpdatedAt, stateRequestedAt])

    const { data: stateRows, error: stateError } = await authorizedClient.rpc('get_orgs_v7')
    expect(stateError).toBeNull()
    const stateOrg = stateRows?.find(org => org.gid === orgId)
    expect(new Date(`${stateOrg?.stats_updated_at}Z`).toISOString()).toBe(stateUpdatedAt)
    expect(new Date(`${stateOrg?.stats_refresh_requested_at}Z`).toISOString()).toBe(stateRequestedAt)

    const { data: stateUserRows, error: stateUserError } = await getSupabaseClient().rpc('get_orgs_v7', {
      userid: USER_ID,
    })
    expect(stateUserError).toBeNull()
    const stateUserOrg = stateUserRows?.find(org => org.gid === orgId)
    expect(new Date(`${stateUserOrg?.stats_updated_at}Z`).toISOString()).toBe(stateUpdatedAt)
    expect(new Date(`${stateUserOrg?.stats_refresh_requested_at}Z`).toISOString()).toBe(stateRequestedAt)

    await executeSQL('DELETE FROM public.org_stats_refresh_state WHERE org_id = $1', [orgId])
    const { data: fallbackRows, error: fallbackError } = await authorizedClient.rpc('get_orgs_v7')
    expect(fallbackError).toBeNull()
    const fallbackOrg = fallbackRows?.find(org => org.gid === orgId)
    expect(new Date(`${fallbackOrg?.stats_updated_at}Z`).toISOString()).toBe(legacyUpdatedAt)
    expect(new Date(`${fallbackOrg?.stats_refresh_requested_at}Z`).toISOString()).toBe(legacyRequestedAt)

    const { data: fallbackUserRows, error: fallbackUserError } = await getSupabaseClient().rpc('get_orgs_v7', {
      userid: USER_ID,
    })
    expect(fallbackUserError).toBeNull()
    const fallbackUserOrg = fallbackUserRows?.find(org => org.gid === orgId)
    expect(new Date(`${fallbackUserOrg?.stats_updated_at}Z`).toISOString()).toBe(legacyUpdatedAt)
    expect(new Date(`${fallbackUserOrg?.stats_refresh_requested_at}Z`).toISOString()).toBe(legacyRequestedAt)
  })

  it('preserves the exact get_orgs_v7 output contract for both overloads', async () => {
    const expectedColumns = [
      'gid',
      'created_by',
      'created_at',
      'logo',
      'website',
      'name',
      'role',
      'is_invite',
      'paying',
      'trial_left',
      'can_use_more',
      'is_canceled',
      'app_count',
      'subscription_start',
      'subscription_end',
      'management_email',
      'is_yearly',
      'stats_updated_at',
      'stats_refresh_requested_at',
      'next_stats_update_at',
      'credit_available',
      'credit_total',
      'credit_next_expiration',
      'enforcing_2fa',
      '2fa_has_access',
      'enforce_hashed_api_keys',
      'password_policy_config',
      'password_has_access',
      'require_apikey_expiration',
      'max_apikey_expiration_days',
      'enforce_encrypted_bundles',
      'required_encryption_key',
    ]
    const rows = await executeSQL<{ columns: string[], overload: string }>(`
      SELECT overload, array_agg(arg_name ORDER BY ordinality) AS columns
      FROM (
        SELECT 'no_args' AS overload, args.arg_name, args.ordinality
        FROM pg_catalog.pg_proc proc
        JOIN LATERAL unnest(proc.proallargtypes, proc.proargmodes, proc.proargnames)
          WITH ORDINALITY AS args(type_oid, arg_mode, arg_name, ordinality) ON true
        WHERE proc.oid = 'public.get_orgs_v7()'::regprocedure
          AND args.arg_mode = 't'
        UNION ALL
        SELECT 'userid' AS overload, args.arg_name, args.ordinality
        FROM pg_catalog.pg_proc proc
        JOIN LATERAL unnest(proc.proallargtypes, proc.proargmodes, proc.proargnames)
          WITH ORDINALITY AS args(type_oid, arg_mode, arg_name, ordinality) ON true
        WHERE proc.oid = 'public.get_orgs_v7(uuid)'::regprocedure
          AND args.arg_mode = 't'
      ) output_args
      GROUP BY overload
      ORDER BY overload
    `)

    expect(rows.map(row => row.overload)).toEqual(['no_args', 'userid'])
    for (const row of rows)
      expect(row.columns).toEqual(expectedColumns)
  })

  it.each(['org', 'app'] as const)('get_app_metrics %s date-range overload invalidates only after state completion advances', async (scope) => {
    const metricDate = new Date()
    metricDate.setHours(0, 0, 0, 0)
    const metricDateText = metricDate.toISOString().slice(0, 10)

    await getSupabaseClient().from('daily_mau').upsert({
      app_id: staleAppId,
      date: metricDateText,
      mau: 5,
    }, {
      onConflict: 'app_id,date',
    }).throwOnError()
    await getSupabaseClient().from('daily_bandwidth').upsert({
      app_id: staleAppId,
      bandwidth: 0,
      date: metricDateText,
    }, {
      onConflict: 'app_id,date',
    }).throwOnError()

    const { data: initialMetrics, error: initialError } = await getDateRangeMetrics(scope, metricDateText)

    expect(initialError).toBeNull()
    const initialRow = initialMetrics?.find(row => row.app_id === staleAppId && row.date === metricDateText)
    expect(initialRow?.mau).toBe(5)

    const cacheRows = await executeSQL(
      'SELECT cached_at FROM public.app_metrics_cache WHERE org_id = $1 LIMIT 1',
      [orgId],
    )
    expect(cacheRows).toHaveLength(1)

    await getSupabaseClient().from('daily_mau').update({ mau: 9 }).eq('app_id', staleAppId).eq('date', metricDateText).throwOnError()

    const { data: cachedMetrics, error: cachedError } = await getDateRangeMetrics(scope, metricDateText)

    expect(cachedError).toBeNull()
    const cachedRow = cachedMetrics?.find(row => row.app_id === staleAppId && row.date === metricDateText)
    expect(cachedRow?.mau).toBe(5)
    const cacheAfterFreshRead = await executeSQL(
      'SELECT cached_at FROM public.app_metrics_cache WHERE org_id = $1 LIMIT 1',
      [orgId],
    )
    expect(cacheAfterFreshRead[0]?.cached_at).toEqual(cacheRows[0].cached_at)

    const refreshedAt = new Date(new Date(cacheRows[0].cached_at).getTime() + 60_000).toISOString()
    const legacyStateBefore = await getLegacyOrgRefreshState()
    await executeSQL(`
      UPDATE public.org_stats_refresh_state
      SET stats_updated_at = $2
      WHERE org_id = $1
    `, [orgId, refreshedAt])

    const { data: refreshedMetrics, error: refreshedError } = await getDateRangeMetrics(scope, metricDateText)

    expect(refreshedError).toBeNull()
    const refreshedRow = refreshedMetrics?.find(row => row.app_id === staleAppId && row.date === metricDateText)
    expect(refreshedRow?.mau).toBe(9)
    expect(await getLegacyOrgRefreshState()).toEqual(legacyStateBefore)
  })
})
