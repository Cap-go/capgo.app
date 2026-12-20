import type { Database } from '../src/types/database.types.ts'
import { randomUUID } from 'node:crypto'
import { env } from 'node:process'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ALLOWED_STATS_ACTIONS } from '../supabase/functions/_backend/plugin_runtime/plugins/stats_actions.ts'
import { APP_NAME, createAppVersions, executeSQL, fetchTestRequest, getBaseData, getSupabaseClient, getVersionFromAction, headers, ORG_ID, PLUGIN_BASE_URL, resetAndSeedAppData, resetAndSeedAppDataStats, resetAppData, resetAppDataStats, USER_ID, warmEdgeEndpoint } from './test-utils.ts'

const id = randomUUID()
const APP_NAME_STATS = `${APP_NAME}.${id}`

interface BatchStatsRes {
  status: string
  results?: Array<{
    status: 'ok' | 'error'
    error?: string
    message?: string
    index?: number
  }>
}

interface StatsRes {
  error?: string
  message?: string
  status?: string
}

type StatsAction = Database['public']['Enums']['stats_action']

interface StatsPayload extends ReturnType<typeof getBaseData> {
  action: StatsAction
  install_source?: string
  metadata?: Record<string, string>
}

async function postStats(data: object) {
  return fetchTestRequest(`${PLUGIN_BASE_URL}/stats`, {
    method: 'POST',
    retryUnsafe: true,
    headers,
    body: JSON.stringify(data),
  })
}

async function expectNoPrimaryStatsRows(appId: string, deviceIds: string[]) {
  const { count: deviceCount, error: deviceError } = await getSupabaseClient()
    .from('devices')
    .select('*', { count: 'exact', head: true })
    .eq('app_id', appId)
    .in('device_id', deviceIds)
  expect(deviceError).toBeNull()
  expect(deviceCount).toBe(0)

  const { count: statsCount, error: statsError } = await getSupabaseClient()
    .from('stats')
    .select('*', { count: 'exact', head: true })
    .eq('app_id', appId)
    .in('device_id', deviceIds)
  expect(statsError).toBeNull()
  expect(statsCount).toBe(0)
}

describe('[POST] /stats Cloudflare write guard', () => {
  it('rejects a version_build that is not semver', async () => {
    const baseData = getBaseData(APP_NAME_STATS) as StatsPayload
    baseData.device_id = randomUUID().toLowerCase()
    baseData.action = 'set'
    baseData.version_build = 'invalid_version'

    const response = await postStats(baseData)
    expect(response.status).toBe(400)
    expect((await response.json<StatsRes>()).error).toBe('semver_error')
  })

  it('returns ok without primary device or stats writes', async () => {
    const uuid = randomUUID().toLowerCase()
    const baseData = getBaseData(APP_NAME_STATS) as StatsPayload
    baseData.device_id = uuid
    baseData.action = 'set'
    baseData.version_build = getVersionFromAction('set')
    const version = await createAppVersions(baseData.version_build, APP_NAME_STATS)
    baseData.version_name = version.name

    const response = await postStats(baseData)
    expect(response.status).toBe(200)
    if (env.PLUGIN_STATE_KV_TESTS === 'true')
      expect(response.headers.get('X-Plugin-State')).toBe('kv')
    expect(await response.json<StatsRes>()).toEqual({ status: 'ok' })
    await expectNoPrimaryStatsRows(APP_NAME_STATS, [uuid])
  })

  it('returns batch ok without primary device or stats writes', async () => {
    const uuid1 = randomUUID().toLowerCase()
    const uuid2 = randomUUID().toLowerCase()
    const baseData1 = getBaseData(APP_NAME_STATS) as StatsPayload
    baseData1.device_id = uuid1
    baseData1.action = 'get'
    baseData1.version_build = getVersionFromAction('get')
    const version1 = await createAppVersions(baseData1.version_build, APP_NAME_STATS)
    baseData1.version_name = version1.name

    const baseData2 = getBaseData(APP_NAME_STATS) as StatsPayload
    baseData2.device_id = uuid2
    baseData2.action = 'set'
    baseData2.version_build = getVersionFromAction('set')
    const version2 = await createAppVersions(baseData2.version_build, APP_NAME_STATS)
    baseData2.version_name = version2.name

    const response = await postStats([baseData1, baseData2])
    expect(response.status).toBe(200)
    if (env.PLUGIN_STATE_KV_TESTS === 'true')
      expect(response.headers.get('X-Plugin-State')).toBe('kv')
    const responseData = await response.json<BatchStatsRes>()
    expect(responseData.status).toBe('ok')
    expect(responseData.results).toHaveLength(2)
    expect(responseData.results![0].status).toBe('ok')
    expect(responseData.results![1].status).toBe('ok')
    await expectNoPrimaryStatsRows(APP_NAME_STATS, [uuid1, uuid2])
  })
})

beforeAll(async () => {
  await resetAndSeedAppData(APP_NAME_STATS)
  await resetAndSeedAppDataStats(APP_NAME_STATS)
  await warmEdgeEndpoint(`${PLUGIN_BASE_URL}/stats`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...getBaseData(APP_NAME_STATS),
      action: 'get',
      device_id: randomUUID().toLowerCase(),
    }),
  })
})

afterAll(async () => {
  await resetAppData(APP_NAME_STATS)
  await resetAppDataStats(APP_NAME_STATS)
})

describe('stats Action Types', () => {
  it('test ALL_STATS_ACTIONS should contain all possible stats actions', () => {
    // Verify each action is unique
    const uniqueActions = new Set(ALLOWED_STATS_ACTIONS)
    expect(uniqueActions.size).toBe(ALLOWED_STATS_ACTIONS.length)

    // Verify version generation is unique and valid semver
    const versions = ALLOWED_STATS_ACTIONS.map(action => getVersionFromAction(action))
    const uniqueVersions = new Set(versions)
    expect(uniqueVersions.size).toBe(ALLOWED_STATS_ACTIONS.length)
    type StatsActionEnum = Database['public']['Enums']['stats_action']
    const assertEqual = <T extends readonly StatsActionEnum[]>(value: T) => value
    assertEqual(ALLOWED_STATS_ACTIONS)
  })
})

describe('rollout trigger metadata', () => {
  it('preserves explicit auto-pause rollback metadata when clearing rollout version', async () => {
    const shortId = randomUUID().split('-')[0]
    const appId = `${APP_NAME}.rollout.trigger.${shortId}`
    await resetAndSeedAppData(appId)
    await resetAndSeedAppDataStats(appId)

    try {
      const stableVersion = await createAppVersions(`1.0.0-stable-${shortId}.1`, appId)
      const rolloutVersion = await createAppVersions(`1.0.0-rollout-${shortId}.1`, appId)

      // Bypass PostgREST/Kong for channel seed writes — under CF shard load Kong
      // returns "An invalid response was received from the upstream server".
      const channelRows = await executeSQL<{ id: number }>(
        `INSERT INTO public.channels (
           app_id, name, version, rollout_version, rollout_enabled,
           rollout_percentage_bps, created_by, owner_org
         ) VALUES (
           $1, $2, $3::bigint, $4::bigint, true, 5000, $5::uuid, $6::uuid
         )
         RETURNING id`,
        [appId, `production-${shortId}`, stableVersion.id, rolloutVersion.id, USER_ID, ORG_ID],
      )
      expect(channelRows[0]?.id).toBeTruthy()

      const triggeredAt = new Date().toISOString()
      const reason = `Auto-pause rollback test ${shortId}`
      await executeSQL(
        `UPDATE public.channels
         SET rollout_version = NULL,
             rollout_enabled = false,
             rollout_percentage_bps = 0,
             rollout_paused_at = NULL,
             rollout_pause_reason = $2,
             auto_pause_last_triggered_at = $3::timestamptz
         WHERE id = $1::bigint`,
        [channelRows[0]!.id, reason, triggeredAt],
      )

      const updatedRows = await executeSQL<{
        rollout_version: number | null
        rollout_paused_at: string | null
        rollout_pause_reason: string | null
        auto_pause_last_triggered_at: string | null
      }>(
        `SELECT rollout_version, rollout_paused_at, rollout_pause_reason, auto_pause_last_triggered_at
         FROM public.channels
         WHERE id = $1::bigint`,
        [channelRows[0]!.id],
      )
      const updatedChannel = updatedRows[0]

      expect(updatedChannel?.rollout_version).toBeNull()
      expect(updatedChannel?.rollout_paused_at).toBeNull()
      expect(updatedChannel?.rollout_pause_reason).toBe(reason)
      expect(new Date(updatedChannel!.auto_pause_last_triggered_at!).toISOString()).toBe(triggeredAt)
    }
    finally {
      await resetAppData(appId)
      await resetAppDataStats(appId)
    }
  })
})
