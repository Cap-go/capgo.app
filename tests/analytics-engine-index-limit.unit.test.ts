import type { Context } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import {
  analyticsEngineIndexByteLength,
  buildAnalyticsEngineAppIdLookup,
  isAnalyticsEngineIndexValid,
  MAX_ANALYTICS_ENGINE_INDEX_BYTES,
  resolveAnalyticsEngineAppIdIndex,
  restoreAnalyticsEngineAppId,
  toAnalyticsEngineIndex,
  writeAnalyticsDataPoint,
  writeAnalyticsDataPointRetryOnce,
} from '../supabase/functions/_backend/plugin_runtime/utils/analyticsEngineWrite.ts'
import * as logging from '../supabase/functions/_backend/plugin_runtime/utils/logging.ts'
import { safeParseSchema } from '../supabase/functions/_backend/utils/schema_validation.ts'
import { statsRequestSchema, updateRequestSchema } from '../supabase/functions/_backend/plugin_runtime/utils/plugin_validation.ts'
import { trackBandwidthUsageCF } from '../supabase/functions/_backend/utils/cloudflare.ts'
import { isValidAppId } from '../supabase/functions/_backend/utils/utils.ts'
import { oversizeReverseDomainAppId } from './test-utils/oversize-app-id.ts'

const byteLength = (value: string) => new TextEncoder().encode(value).length

/** Reference FNV-1a 64 with BigInt, to check the two-halves implementation. */
function fnv1a64Reference(value: string): string {
  let hash = 0xCBF29CE484222325n
  for (const byte of new TextEncoder().encode(value)) {
    hash ^= BigInt(byte)
    hash = (hash * 0x100000001B3n) & 0xFFFFFFFFFFFFFFFFn
  }
  return hash.toString(16).padStart(16, '0')
}

describe('toAnalyticsEngineIndex', () => {
  it('returns values that fit 96 bytes unchanged', () => {
    expect(toAnalyticsEngineIndex('com.example.app')).toBe('com.example.app')
    const atLimit = 'a'.repeat(MAX_ANALYTICS_ENGINE_INDEX_BYTES)
    expect(toAnalyticsEngineIndex(atLimit)).toBe(atLimit)
    const multibyteAtLimit = 'é'.repeat(48)
    expect(byteLength(multibyteAtLimit)).toBe(96)
    expect(toAnalyticsEngineIndex(multibyteAtLimit)).toBe(multibyteAtLimit)
  })

  it('maps longer values to a prefix plus a 64-bit hash within 96 bytes', () => {
    const appId = oversizeReverseDomainAppId()
    const index = toAnalyticsEngineIndex(appId)
    expect(byteLength(index)).toBeLessThanOrEqual(MAX_ANALYTICS_ENGINE_INDEX_BYTES)
    expect(index).toBe(`${appId.slice(0, 79)}~${fnv1a64Reference(appId)}`)
    expect(isAnalyticsEngineIndexValid(index)).toBe(true)
  })

  it('matches the FNV-1a 64 reference for ASCII and multibyte input', () => {
    for (const value of ['a'.repeat(97), `com.${'z'.repeat(200)}.app`, `${'日本語'.repeat(20)}.app`, '😀'.repeat(40)])
      expect(toAnalyticsEngineIndex(value).split('~').at(-1)).toBe(fnv1a64Reference(value))
    // Published FNV-1a 64 test vector, so the reference itself is right.
    expect(fnv1a64Reference('a')).toBe('af63dc4c8601ec8c')
  })

  it('is deterministic and idempotent', () => {
    const appId = oversizeReverseDomainAppId()
    const index = toAnalyticsEngineIndex(appId)
    expect(toAnalyticsEngineIndex(appId)).toBe(index)
    expect(toAnalyticsEngineIndex(index)).toBe(index)
  })

  it('maps two long ids that share a long prefix to different values', () => {
    const shared = `com.${'a'.repeat(120)}`
    const first = toAnalyticsEngineIndex(`${shared}.one`)
    const second = toAnalyticsEngineIndex(`${shared}.two`)
    expect(first).not.toBe(second)
    expect(first.slice(0, 79)).toBe(second.slice(0, 79))
  })

  it('never splits a multibyte character in the kept prefix', () => {
    for (const value of [`${'é'.repeat(60)}`, `a${'日'.repeat(40)}`, `ab${'😀'.repeat(30)}`, `abc${'😀'.repeat(30)}`]) {
      const index = toAnalyticsEngineIndex(value)
      expect(byteLength(index)).toBeLessThanOrEqual(MAX_ANALYTICS_ENGINE_INDEX_BYTES)
      const prefix = index.slice(0, index.lastIndexOf('~'))
      expect(value.startsWith(prefix)).toBe(true)
      // A split surrogate pair would not survive a UTF-8 round trip.
      expect(new TextDecoder('utf-8', { fatal: true }).decode(new TextEncoder().encode(index))).toBe(index)
    }
  })

  it('restores real app ids on rows read with index1 AS app_id', () => {
    const longId = oversizeReverseDomainAppId()
    const rows = [{ app_id: toAnalyticsEngineIndex(longId), n: 1 }]
    expect(restoreAnalyticsEngineAppId(rows, longId)).toEqual([{ app_id: longId, n: 1 }])
    const shortRows = [{ app_id: 'com.example.app', n: 1 }]
    expect(restoreAnalyticsEngineAppId(shortRows, 'com.example.app')).toBe(shortRows)
    const lookup = buildAnalyticsEngineAppIdLookup(['com.example.app', longId])
    expect([...lookup]).toEqual([[toAnalyticsEngineIndex(longId), longId]])
    const index = toAnalyticsEngineIndex(longId)
    expect(resolveAnalyticsEngineAppIdIndex(index, lookup)).toBe(longId)
    expect(resolveAnalyticsEngineAppIdIndex(index, lookup, longId)).toBe(longId)
    expect(resolveAnalyticsEngineAppIdIndex('com.example.app', lookup)).toBe('com.example.app')
  })
})

describe('analytics engine index limits', () => {
  it('isAnalyticsEngineIndexValid rejects oversize indexes without affecting isValidAppId', () => {
    const overIndex = `com.${'a'.repeat(89)}.app`
    expect(byteLength(overIndex)).toBe(97)
    expect(isAnalyticsEngineIndexValid(overIndex)).toBe(false)
    expect(isValidAppId(overIndex)).toBe(true)
    expect(isValidAppId('not-a-reverse-domain')).toBe(false)
  })

  it('accepts legacy oversize app_id on plugin endpoints and writes the mapped index', () => {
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
    const point = { blobs: ['device-1', '1.0.0', 'get', '', ''], indexes: [legacyLong] }
    expect(writeAnalyticsDataPoint({ writeDataPoint }, point)).toBe(true)
    expect(writeDataPoint).toHaveBeenCalledWith({ blobs: point.blobs, indexes: [toAnalyticsEngineIndex(legacyLong)] })
    // The caller's point is not mutated.
    expect(point.indexes).toEqual([legacyLong])
  })

  it('passes short indexes through untouched', () => {
    const writeDataPoint = vi.fn()
    const point = { blobs: ['device-1'], indexes: ['com.example.app'] }
    expect(writeAnalyticsDataPoint({ writeDataPoint }, point)).toBe(true)
    expect(writeDataPoint).toHaveBeenCalledWith(point)
  })

  it('trackBandwidthUsageCF writes oversize app ids with the mapped index', () => {
    const writeDataPoint = vi.fn()
    const c = { env: { BANDWIDTH_USAGE: { writeDataPoint } }, get: () => undefined } as unknown as Context
    const appId = oversizeReverseDomainAppId()
    expect(() => trackBandwidthUsageCF(c, 'device-1', appId, 42)).not.toThrow()
    expect(writeDataPoint).toHaveBeenCalledWith({ blobs: ['device-1'], doubles: [42], indexes: [toAnalyticsEngineIndex(appId)] })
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

  it('retries DEVICE_USAGE writes once when the first attempt fails', () => {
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

  it('retries oversize-index writes with the mapped index and never logs index_too_large', () => {
    const errSpy = vi.spyOn(logging, 'cloudlogErr').mockImplementation(() => undefined)
    const appId = oversizeReverseDomainAppId()
    let calls = 0
    const writeDataPoint = vi.fn(() => {
      calls += 1
      if (calls === 1)
        throw new TypeError('writeDataPoint(): transient')
    })
    expect(writeAnalyticsDataPointRetryOnce({ writeDataPoint }, {
      blobs: ['device-1'],
      doubles: [1],
      indexes: [appId],
    }, { requestId: 'req-long', source: 'DEVICE_USAGE' })).toBe(true)
    expect(writeDataPoint).toHaveBeenCalledTimes(2)
    for (const call of writeDataPoint.mock.calls as unknown as Array<[{ indexes: string[] }]>)
      expect(call[0].indexes).toEqual([toAnalyticsEngineIndex(appId)])
    expect(errSpy.mock.calls.some(([entry]) => (entry as { message?: string }).message === 'analytics_engine_index_too_large')).toBe(false)
    errSpy.mockRestore()
  })
})
