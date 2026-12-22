import { describe, expect, it } from 'vitest'
import {
  buildAnalyticsEngineAppIdLookup,
  toAnalyticsEngineIndex,
} from '../supabase/functions/_backend/plugin_runtime/utils/analyticsEngineWrite.ts'
import { legacyDownloadFailKey } from '../supabase/functions/_backend/utils/legacyDownloadFail.ts'
import { groupLegacyDownloadFailRowsByApp } from '../scripts/backfill_legacy_download_fail_daily_version.ts'
import { oversizeReverseDomainAppId } from './test-utils/oversize-app-id.ts'

describe('backfill legacy download_fail daily_version app id mapping', () => {
  it('maps Analytics Engine index1 keys back to Postgres app_id for unscoped runs', () => {
    const longAppId = oversizeReverseDomainAppId()
    const aeIndex = toAnalyticsEngineIndex(longAppId)
    const lookup = buildAnalyticsEngineAppIdLookup([longAppId])
    const grouped = groupLegacyDownloadFailRowsByApp([{
      app_id: aeIndex,
      bucket: '2024-06-01',
      version_name: '1.0.0',
      plugin_version: '6.0.0',
      count: 3,
    }], null, lookup)

    expect(grouped.has(longAppId)).toBe(true)
    expect(grouped.has(aeIndex)).toBe(false)
    const key = legacyDownloadFailKey('2024-06-01', '1.0.0')
    expect(grouped.get(longAppId)?.get(key)).toBe(3)
  })

  it('uses the scoped app id even when Analytics Engine returns the mapped index', () => {
    const longAppId = oversizeReverseDomainAppId()
    const aeIndex = toAnalyticsEngineIndex(longAppId)
    const grouped = groupLegacyDownloadFailRowsByApp([{
      app_id: aeIndex,
      bucket: '2024-06-01',
      version_name: '2.0.0',
      plugin_version: '6.52.9',
      count: 1,
    }], longAppId, new Map())

    expect(grouped.has(longAppId)).toBe(true)
    expect(grouped.has(aeIndex)).toBe(false)
  })

  it('would use the wrong map key without lookup or scoped app id', () => {
    const longAppId = oversizeReverseDomainAppId()
    const aeIndex = toAnalyticsEngineIndex(longAppId)
    const broken = groupLegacyDownloadFailRowsByApp([{
      app_id: aeIndex,
      bucket: '2024-06-01',
      version_name: '1.0.0',
      plugin_version: '6.0.0',
      count: 1,
    }], null, new Map())

    expect(broken.has(longAppId)).toBe(false)
    expect(broken.has(aeIndex)).toBe(true)
  })
})