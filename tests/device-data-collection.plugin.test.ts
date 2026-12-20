import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { parseSchema } from '../supabase/functions/_backend/utils/schema_validation.ts'
import type { DeviceDataCollection } from '../supabase/functions/_backend/utils/deviceDataCollection.ts'
import {
  drainUpdatesEdgeCachePurge,
  executeSQL,
  getBaseData,
  getSupabaseClient,
  headers,
  PLUGIN_BASE_URL,
  postUpdate,
  resetAndSeedAppData,
  resetAndSeedAppDataStats,
  resetAppData,
  resetAppDataStats,
  warmEdgeEndpoint,
} from './test-utils.ts'

const APP_ID = `com.test.ddc.${randomUUID().split('-')[0]}`

const ALL_COLLECTION_DISABLED: DeviceDataCollection = {
  country: false,
  platform: false,
  os_version: false,
  plugin_version: false,
  version_build: false,
  is_emulator: false,
  is_prod: false,
  install_source: false,
}

const updateNewScheme = z.object({
  url: z.string(),
  version: z.string(),
})

async function setDeviceDataCollection(appId: string, collection: DeviceDataCollection) {
  const { error } = await getSupabaseClient()
    .from('apps')
    .update({ device_data_collection: collection })
    .eq('app_id', appId)
  expect(error).toBeNull()

  const rows = await executeSQL<{ device_data_collection: DeviceDataCollection }>(
    'SELECT device_data_collection FROM public.apps WHERE app_id = $1',
    [appId],
  )
  expect(rows[0]?.device_data_collection).toEqual(collection)

  await drainUpdatesEdgeCachePurge()
}

describe('device_data_collection plugin integration', () => {
  beforeAll(async () => {
    await resetAndSeedAppData(APP_ID)
    await resetAndSeedAppDataStats(APP_ID)
    await setDeviceDataCollection(APP_ID, ALL_COLLECTION_DISABLED)

    await warmEdgeEndpoint(`${PLUGIN_BASE_URL}/stats`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...getBaseData(APP_ID),
        action: 'get',
        device_id: randomUUID().toLowerCase(),
      }),
    })
  })

  afterAll(async () => {
    await resetAppData(APP_ID)
    await resetAppDataStats(APP_ID)
  })

  it('POST /updates still routes on live request values when collection flags are off', async () => {
    const baseData = getBaseData(APP_ID)
    baseData.device_id = randomUUID().toLowerCase()
    baseData.version_name = '1.1.0'
    baseData.platform = 'ios'
    baseData.version_os = '18.0'
    baseData.plugin_version = '7.0.0'

    const response = await postUpdate(baseData)
    expect(response.status).toBe(200)

    const json = await response.json<{ error?: string, version?: string }>()
    expect(json.error).toBeUndefined()
    expect(() => parseSchema(updateNewScheme, json)).not.toThrow()
    expect(json.version).toBeTruthy()
    expect(json.version).not.toBe(baseData.version_name)

    const secondDevice = randomUUID().toLowerCase()
    const followUp = { ...baseData, device_id: secondDevice, version_name: '9.9.9' }
    const response2 = await postUpdate(followUp)
    expect(response2.status).toBe(200)
    const json2 = await response2.json<{ version?: string }>()
    expect(json2.version).toBe(json.version)
  })

})
