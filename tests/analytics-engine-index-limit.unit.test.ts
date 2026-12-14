import type { Context } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import {
  isAnalyticsEngineIndexValid,
  MAX_ANALYTICS_ENGINE_INDEX_BYTES,
  writeAnalyticsDataPoint,
} from '../supabase/functions/_backend/plugin_runtime/utils/analyticsEngineWrite.ts'
import { safeParseSchema } from '../supabase/functions/_backend/utils/schema_validation.ts'
import { statsRequestSchema } from '../supabase/functions/_backend/plugin_runtime/utils/plugin_validation.ts'
import { trackBandwidthUsageCF } from '../supabase/functions/_backend/utils/cloudflare.ts'
import { isValidAppId, INVALID_STRING_APP_ID_TOO_LONG } from '../supabase/functions/_backend/utils/utils.ts'

/** Reverse-domain shaped app id longer than the Analytics Engine index byte limit. */
export function oversizeReverseDomainAppId(): string {
  const segment = 'a'.repeat(90)
  const appId = `com.${segment}.app`
  expect(new TextEncoder().encode(appId).length).toBeGreaterThan(MAX_ANALYTICS_ENGINE_INDEX_BYTES)
  expect(/^[a-z0-9]+(\.[\w-]+)+$/i.test(appId)).toBe(true)
  return appId
}

describe('analytics engine index limits', () => {
  it('rejects oversize reverse-domain app ids for isValidAppId', () => {
    expect(isValidAppId(oversizeReverseDomainAppId())).toBe(false)
    expect(isValidAppId('com.example.app')).toBe(true)
  })

  it('rejects oversize app_id in /stats schema validation', () => {
    const result = safeParseSchema(statsRequestSchema, {
      app_id: oversizeReverseDomainAppId(),
      device_id: '9929AFAD-ECF1-4D7F-B0C1-A8CE463C6684',
      version_name: '1.0.0',
      version_build: '1.0.1',
      version_os: '16.0',
      platform: 'ios',
      plugin_version: '5.2.18',
      is_prod: false,
      is_emulator: true,
    })
    expect(result.success).toBe(false)
    const issues = (result as { error: { issues: { message: string }[] } }).error.issues
    expect(issues.some(issue => issue.message.includes(INVALID_STRING_APP_ID_TOO_LONG))).toBe(true)
  })

  it('does not throw when trackBandwidthUsageCF gets an oversize app_id', () => {
    const writeDataPoint = vi.fn(() => {
      throw new TypeError('writeDataPoint(): Size of indexes[0] exceeds 96 bytes).')
    })
    const c = { env: { BANDWIDTH_USAGE: { writeDataPoint } }, get: () => undefined } as unknown as Context
    expect(() => trackBandwidthUsageCF(c, 'device-1', oversizeReverseDomainAppId(), 42)).not.toThrow()
    expect(writeDataPoint).not.toHaveBeenCalled()
  })

  it('writeAnalyticsDataPoint swallows writeDataPoint throws for valid indexes', () => {
    const writeDataPoint = vi.fn(() => {
      throw new TypeError('writeDataPoint(): unexpected')
    })
    expect(writeAnalyticsDataPoint({ writeDataPoint }, {
      blobs: ['device-1'],
      doubles: [1],
      indexes: ['com.example.app'],
    })).toBe(false)
    expect(writeDataPoint).toHaveBeenCalledOnce()
  })

  it('flags indexes at the byte limit as valid', () => {
    const index = `com.${'b'.repeat(MAX_ANALYTICS_ENGINE_INDEX_BYTES - 5)}`
    expect(isAnalyticsEngineIndexValid(index)).toBe(new TextEncoder().encode(index).length <= MAX_ANALYTICS_ENGINE_INDEX_BYTES)
  })
})