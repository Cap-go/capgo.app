import type { Context } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import {
  analyticsEngineIndexByteLength,
  isAnalyticsEngineIndexValid,
  isValidAppIdByteLength,
  MAX_ANALYTICS_ENGINE_INDEX_BYTES,
  MAX_APP_ID_BYTES,
  writeAnalyticsDataPoint,
  writeAnalyticsDataPointRetryOnce,
} from '../supabase/functions/_backend/plugin_runtime/utils/analyticsEngineWrite.ts'
import * as logging from '../supabase/functions/_backend/plugin_runtime/utils/logging.ts'
import { getNotificationIndex } from '../supabase/functions/_backend/utils/nativeNotifications.ts'
import { safeParseSchema } from '../supabase/functions/_backend/utils/schema_validation.ts'
import { statsRequestSchema, updateRequestSchema } from '../supabase/functions/_backend/plugin_runtime/utils/plugin_validation.ts'
import { trackBandwidthUsageCF } from '../supabase/functions/_backend/utils/cloudflare.ts'
import { isValidAppId } from '../supabase/functions/_backend/utils/utils.ts'
import { oversizeReverseDomainAppId } from './test-utils/oversize-app-id.ts'

describe('analytics engine index limits', () => {
  it('isAnalyticsEngineIndexValid rejects oversize indexes without affecting isValidAppId', () => {
    const overIndex = `com.${'a'.repeat(89)}.app`
    expect(new TextEncoder().encode(overIndex).length).toBe(97)
    expect(isAnalyticsEngineIndexValid(overIndex)).toBe(false)
    expect(isValidAppId(overIndex)).toBe(true)
    expect(isValidAppId('not-a-reverse-domain')).toBe(false)
  })

  it('accepts legacy reverse-domain app ids above the analytics index limit for isValidAppId', () => {
    const legacyLong = oversizeReverseDomainAppId()
    expect(isValidAppId(legacyLong)).toBe(true)
    expect(isValidAppId('com.example.app')).toBe(true)
    const nearLimitAppId = `com.${'a'.repeat(86)}.app`
    expect(nearLimitAppId.length).toBe(94)
    expect(isValidAppId(nearLimitAppId)).toBe(true)
  })

  it('accepts legacy oversize app_id on plugin endpoints but skips Analytics Engine writes', () => {
    const legacyLong = oversizeReverseDomainAppId()
    const statsBody = {
      app_id: legacyLong,
      device_id: '9929AFAD-ECF1-4D7F-B0C1-A8CE463C6684',
      version_name: '1.0.0',
      version_build: '1.0.1',
      version_os: '16.0',
      platform: 'ios',
      plugin_version: '5.2.18',
      is_prod: false,
      is_emulator: true,
    }
    expect(safeParseSchema(statsRequestSchema, statsBody).success).toBe(true)
    expect(safeParseSchema(updateRequestSchema, { ...statsBody, is_emulator: true, is_prod: false, version_name: '1.0.0' }).success).toBe(true)
    const writeDataPoint = vi.fn()
    expect(writeAnalyticsDataPoint({ writeDataPoint }, {
      blobs: ['device-1', '1.0.0', 'get', '', ''],
      indexes: [legacyLong],
    })).toBe(false)
    expect(writeDataPoint).not.toHaveBeenCalled()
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

  it('accepts a 96-byte ASCII index and rejects 97 bytes', () => {
    const atLimit = 'a'.repeat(MAX_ANALYTICS_ENGINE_INDEX_BYTES)
    const overLimit = 'a'.repeat(MAX_ANALYTICS_ENGINE_INDEX_BYTES + 1)
    expect(analyticsEngineIndexByteLength(atLimit)).toBe(96)
    expect(analyticsEngineIndexByteLength(overLimit)).toBe(97)
    expect(isAnalyticsEngineIndexValid(atLimit)).toBe(true)
    expect(isAnalyticsEngineIndexValid(overLimit)).toBe(false)
  })

  it('caps app_id at 93 bytes for notification registry index suffix', () => {
    const atLimit = 'a'.repeat(MAX_APP_ID_BYTES)
    const overLimit = 'a'.repeat(MAX_APP_ID_BYTES + 1)
    expect(isValidAppIdByteLength(atLimit)).toBe(true)
    expect(isValidAppIdByteLength(overLimit)).toBe(false)
    expect(isAnalyticsEngineIndexValid(getNotificationIndex(atLimit, '00'))).toBe(true)
    expect(analyticsEngineIndexByteLength(getNotificationIndex(atLimit, '00'))).toBe(96)
    expect(isAnalyticsEngineIndexValid(getNotificationIndex(overLimit, '00'))).toBe(false)
  })

  it('retries DEVICE_USAGE writes once when the first valid-index attempt fails', () => {
    let calls = 0
    const writeDataPoint = vi.fn(() => {
      calls += 1
      if (calls === 1)
        throw new TypeError('writeDataPoint(): transient')
    })
    expect(writeAnalyticsDataPointRetryOnce({ writeDataPoint }, {
      blobs: ['device-1'],
      doubles: [1],
      indexes: ['com.example.app'],
    })).toBe(true)
    expect(writeDataPoint).toHaveBeenCalledTimes(2)
  })

  it('logs analytics_engine_index_too_large once per request id', () => {
    const errSpy = vi.spyOn(logging, 'cloudlogErr').mockImplementation(() => undefined)
    const dataset = { writeDataPoint: vi.fn() }
    const point = { blobs: ['x'], indexes: [oversizeReverseDomainAppId()] }
    const requestId = 'req-dedupe-once'
    expect(writeAnalyticsDataPoint(dataset, point, { requestId, source: 'DEVICE_INFO' })).toBe(false)
    expect(writeAnalyticsDataPoint(dataset, point, { requestId, source: 'DEVICE_USAGE' })).toBe(false)
    expect(errSpy).toHaveBeenCalledTimes(1)
    errSpy.mockRestore()
  })

  it('does not retry DEVICE_USAGE writes for oversize indexes', () => {
    const writeDataPoint = vi.fn(() => {
      throw new TypeError('writeDataPoint(): Size of indexes[0] exceeds 96 bytes).')
    })
    expect(writeAnalyticsDataPointRetryOnce({ writeDataPoint }, {
      blobs: ['device-1'],
      doubles: [1],
      indexes: [oversizeReverseDomainAppId()],
    })).toBe(false)
    expect(writeDataPoint).not.toHaveBeenCalled()
  })
})