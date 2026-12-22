// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countryCodeToFlagEmoji } from '../src/services/i18n'
import { parseBundleRemovals } from '../src/utils/bundleRemovalsParser'
import { addDays, addHours, addMinutes, addMonths, endOfLocalDay, startOfLocalDay } from '../src/utils/dateMath'
import { downloadBlob } from '../src/utils/downloadBlob'
import { getImageExtension, getImageMimeType } from '../src/utils/imageMime'
import { parseServingRegionsStatus } from '../src/utils/servingRegionsStatus'

describe('frontend trimmed utility replacements', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('maps image extensions and MIME types accurately', () => {
    expect(getImageMimeType('jpg')).toBe('image/jpeg')
    expect(getImageMimeType('.PNG')).toBe('image/png')
    expect(getImageMimeType('dir/icon.webp')).toBe('image/webp')
    expect(getImageMimeType('svg')).toBe('image/svg+xml')
    expect(getImageMimeType('unknown')).toBeNull()
    expect(getImageExtension('image/png')).toBe('png')
    expect(getImageExtension('image/jpeg; charset=utf-8')).toBe('jpeg')
    expect(getImageExtension('image/svg+xml')).toBe('svg')
    expect(getImageExtension('application/octet-stream')).toBeNull()
  })

  it('matches local-time date arithmetic including month clamping', () => {
    const start = startOfLocalDay(new Date(2026, 0, 15, 14, 30, 5))
    expect([start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds()]).toEqual([0, 0, 0, 0])
    const end = endOfLocalDay(new Date(2026, 0, 15, 14, 30, 5))
    expect([end.getHours(), end.getMinutes(), end.getSeconds(), end.getMilliseconds()]).toEqual([23, 59, 59, 999])
    expect(addDays(new Date(2026, 5, 10, 8, 0), -30)).toEqual(new Date(2026, 4, 11, 8, 0))
    expect(addMonths(new Date(2026, 0, 31, 12, 0), 1)).toEqual(new Date(2026, 1, 28, 12, 0))
    expect(addMonths(new Date(2028, 0, 31, 12, 0), 1)).toEqual(new Date(2028, 1, 29, 12, 0))
    expect(addHours(new Date('2026-06-01T10:00:00.000Z'), 1).toISOString()).toBe('2026-06-01T11:00:00.000Z')
    expect(addMinutes(new Date('2026-06-01T10:00:00.000Z'), 5).toISOString()).toBe('2026-06-01T10:05:00.000Z')

    // Date-only strings must parse in local time (matches dayjs behavior west of UTC).
    const previousTz = process.env.TZ
    process.env.TZ = 'America/Los_Angeles'
    try {
      expect(new Date('2026-01-15').getDate()).toBe(14)
      const dateStart = startOfLocalDay('2026-01-15')
      const dateEnd = endOfLocalDay('2026-01-15')
      expect([dateStart.getFullYear(), dateStart.getMonth(), dateStart.getDate(), dateStart.getHours(), dateStart.getMinutes(), dateStart.getSeconds(), dateStart.getMilliseconds()]).toEqual([2026, 0, 15, 0, 0, 0, 0])
      expect([dateEnd.getFullYear(), dateEnd.getMonth(), dateEnd.getDate(), dateEnd.getHours(), dateEnd.getMinutes(), dateEnd.getSeconds(), dateEnd.getMilliseconds()]).toEqual([2026, 0, 15, 23, 59, 59, 999])
    }
    finally {
      if (previousTz === undefined)
        delete process.env.TZ
      else
        process.env.TZ = previousTz
    }
  })

  it('converts country and language codes to flag emoji', () => {
    expect(countryCodeToFlagEmoji('US')).toBe('🇺🇸')
    expect(countryCodeToFlagEmoji('en-US')).toBe('🇺🇸')
    expect(countryCodeToFlagEmoji('fr')).toBe('🇫🇷')
    expect(countryCodeToFlagEmoji('GB-SCT')).toBe('🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}')
    expect(() => countryCodeToFlagEmoji('')).toThrow()
  })

  it('validates serving regions status payloads strictly', () => {
    expect(parseServingRegionsStatus({ app_id: 'com.example.app', active: false })).toEqual({ app_id: 'com.example.app', active: false })
    expect(parseServingRegionsStatus({
      app_id: 'com.example.app',
      active: true,
      policy: { regions: ['EU', 'NA'], mode: 'route' },
    })).toEqual({
      app_id: 'com.example.app',
      active: true,
      policy: { regions: ['EU', 'NA'], mode: 'route' },
    })
    expect(() => parseServingRegionsStatus(null)).toThrow()
    expect(() => parseServingRegionsStatus({ app_id: 'com.example.app', active: true, policy: { regions: [123], mode: 'route' } })).toThrow()
    expect(() => parseServingRegionsStatus({ app_id: 'com.example.app', active: true, policy: { regions: ['EU'], mode: 'invalid' } })).toThrow()
  })

  it('validates bundle removals payloads strictly', () => {
    const valid = {
      data: [{ id: 1, record_id: 'r1', user_id: null, created_at: '2026-01-01T00:00:00Z' }],
      count: 1,
    }
    expect(parseBundleRemovals(valid)).toEqual({ success: true, data: valid })
    expect(parseBundleRemovals({ data: [], count: -1 }).success).toBe(false)
    expect(parseBundleRemovals({ data: [], count: 1.5 }).success).toBe(false)
    expect(parseBundleRemovals({ data: [{ id: '1', record_id: 'r1', user_id: null, created_at: 'x' }], count: 1 }).success).toBe(false)
    expect(parseBundleRemovals(null).success).toBe(false)
  })

  it('downloads blobs via an anchor and revokes the object URL later', () => {
    vi.useFakeTimers()
    const createObjectURL = vi.fn(() => 'blob:mock-url')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true })
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    downloadBlob(new Blob(['pdf'], { type: 'application/pdf' }), 'invoice.pdf')
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(clickSpy).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).not.toHaveBeenCalled()
    vi.advanceTimersByTime(40_000)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url')
  })
})
