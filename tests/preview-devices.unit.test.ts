import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PREVIEW_SELECTION,
  getOrientedSize,
  getPreviewDevice,
  getPreviewDevicesByGroup,
  loadPreviewSelection,
  previewSelectionStorageKey,
  PREVIEW_DEVICES,
  savePreviewSelection,
  toggleOrientation,
} from '../src/services/previewDevices'

function stubStorage(store: Record<string, string>) {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => {
      store[key] = value
    },
  })
}

describe('preview device catalog', () => {
  it('offers phone and tablet groups with the expected tablet sizes', () => {
    expect(getPreviewDevicesByGroup('phone').map(device => device.id)).toEqual(['iphone', 'pixel'])
    expect(getPreviewDevicesByGroup('tablet').map(device => [device.id, device.width, device.height])).toEqual([
      ['ipad', 820, 1180],
      ['ipad-pro-11', 834, 1194],
      ['ipad-pro-13', 1032, 1376],
      ['android-tablet', 800, 1280],
    ])
    expect(new Set(PREVIEW_DEVICES.map(device => device.id)).size).toBe(PREVIEW_DEVICES.length)
  })

  it('swaps width and height in landscape only', () => {
    const ipad = getPreviewDevice('ipad')
    expect(getOrientedSize(ipad, 'portrait')).toEqual({ width: 820, height: 1180 })
    expect(getOrientedSize(ipad, 'landscape')).toEqual({ width: 1180, height: 820 })
  })

  it('toggles orientation back and forth', () => {
    expect(toggleOrientation('portrait')).toBe('landscape')
    expect(toggleOrientation('landscape')).toBe('portrait')
  })
})

describe('preview selection persistence', () => {
  let store: Record<string, string>

  beforeEach(() => {
    store = {}
    stubStorage(store)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('remembers the device and orientation per app', () => {
    savePreviewSelection('com.example.one', { device: 'ipad-pro-11', orientation: 'landscape' })
    savePreviewSelection('com.example.two', { device: 'pixel', orientation: 'portrait' })

    expect(loadPreviewSelection('com.example.one')).toEqual({ device: 'ipad-pro-11', orientation: 'landscape' })
    expect(loadPreviewSelection('com.example.two')).toEqual({ device: 'pixel', orientation: 'portrait' })
    expect(loadPreviewSelection('com.example.unknown')).toEqual(DEFAULT_PREVIEW_SELECTION)
    expect(Object.keys(store).sort()).toEqual([
      previewSelectionStorageKey('com.example.one'),
      previewSelectionStorageKey('com.example.two'),
    ])
  })

  it.each([
    'not json',
    'null',
    '42',
    JSON.stringify({ device: 'nokia-3310', orientation: 'landscape' }),
  ])('falls back to the default for invalid stored value %s', (raw) => {
    store[previewSelectionStorageKey('com.example.app')] = raw
    expect(loadPreviewSelection('com.example.app')).toEqual(DEFAULT_PREVIEW_SELECTION)
  })

  it('keeps a valid device and falls back to portrait for an unknown orientation', () => {
    store[previewSelectionStorageKey('com.example.app')] = JSON.stringify({ device: 'ipad', orientation: 'diagonal' })
    expect(loadPreviewSelection('com.example.app')).toEqual({ device: 'ipad', orientation: 'portrait' })
  })

  it('does not throw when storage is missing, blocked or full', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(loadPreviewSelection('com.example.app')).toEqual(DEFAULT_PREVIEW_SELECTION)
    expect(() => savePreviewSelection('com.example.app', { device: 'ipad', orientation: 'landscape' })).not.toThrow()

    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('quota')
      },
    })
    expect(loadPreviewSelection('com.example.app')).toEqual(DEFAULT_PREVIEW_SELECTION)
    expect(() => savePreviewSelection('com.example.app', { device: 'ipad', orientation: 'landscape' })).not.toThrow()
  })
})
