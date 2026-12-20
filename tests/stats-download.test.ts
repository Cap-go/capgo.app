import type { Database } from '../src/types/database.types.ts'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAppVersions, fetchTestRequest, getBaseData, getSupabaseClient, getVersionFromAction, headers, PLUGIN_BASE_URL, resetAndSeedAppData, resetAndSeedAppDataStats, resetAppData, resetAppDataStats } from './test-utils.ts'

const id = randomUUID().substring(0, 8)
const APP_NAME_DOWNLOAD_STATS = `com.download.${id}`

interface StatsRes {
  error?: string
  message?: string
  status?: string
}

type StatsAction = Database['public']['Enums']['stats_action']

interface StatsPayload extends ReturnType<typeof getBaseData> {
  action: StatsAction
}

async function postStats(data: object) {
  const response = await fetchTestRequest(`${PLUGIN_BASE_URL}/stats`, {
    method: 'POST',
    headers,
    body: JSON.stringify(data),
  })
  return response
}

async function expectNoPrimaryDownloadStatsRows(deviceId: string) {
  const { count: deviceCount, error: deviceError } = await getSupabaseClient()
    .from('devices')
    .select('*', { count: 'exact', head: true })
    .eq('app_id', APP_NAME_DOWNLOAD_STATS)
    .eq('device_id', deviceId)
  expect(deviceError).toBeNull()
  expect(deviceCount).toBe(0)

  const { count: statsCount, error: statsError } = await getSupabaseClient()
    .from('stats')
    .select('*', { count: 'exact', head: true })
    .eq('app_id', APP_NAME_DOWNLOAD_STATS)
    .eq('device_id', deviceId)
  expect(statsError).toBeNull()
  expect(statsCount).toBe(0)
}

describe('download Stats Actions Cloudflare write guard', () => {
  it('accepts composite download stats without primary device or stats writes', async () => {
    const uuid = randomUUID().toLowerCase()
    const baseData = getBaseData(APP_NAME_DOWNLOAD_STATS) as StatsPayload
    baseData.device_id = uuid
    baseData.action = 'download_manifest_file_fail'
    baseData.version_build = getVersionFromAction('download_manifest_file_fail')
    const version = await createAppVersions(baseData.version_build, APP_NAME_DOWNLOAD_STATS)
    baseData.version_name = `${version.name}:main.js`

    const response = await postStats(baseData)
    expect(response.status).toBe(200)
    expect(await response.json<StatsRes>()).toEqual({ status: 'ok' })
    await expectNoPrimaryDownloadStatsRows(uuid)
  })
})

beforeAll(async () => {
  await resetAndSeedAppData(APP_NAME_DOWNLOAD_STATS)
  await resetAndSeedAppDataStats(APP_NAME_DOWNLOAD_STATS)
})

afterAll(async () => {
  await resetAppData(APP_NAME_DOWNLOAD_STATS)
  await resetAppDataStats(APP_NAME_DOWNLOAD_STATS)
})
