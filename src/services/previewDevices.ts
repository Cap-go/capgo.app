export type PreviewDeviceGroup = 'phone' | 'tablet'
export type PreviewOrientation = 'portrait' | 'landscape'

export interface PreviewDevice {
  id: string
  group: PreviewDeviceGroup
  /** i18n key for the device label */
  labelKey: string
  /** Portrait CSS pixel size of the screen */
  width: number
  height: number
  frameClass: string
  screenClass: string
  notch?: boolean
}

export const PREVIEW_DEVICES = [
  { id: 'iphone', group: 'phone', labelKey: 'device-iphone', width: 375, height: 812, frameClass: 'rounded-[40px]', screenClass: 'rounded-[28px] [clip-path:inset(0_round_28px)]', notch: true },
  { id: 'pixel', group: 'phone', labelKey: 'device-pixel', width: 412, height: 915, frameClass: 'rounded-[30px]', screenClass: 'rounded-[18px] [clip-path:inset(0_round_18px)]' },
  { id: 'ipad', group: 'tablet', labelKey: 'device-ipad', width: 820, height: 1180, frameClass: 'rounded-[28px]', screenClass: 'rounded-[16px] [clip-path:inset(0_round_16px)]' },
  { id: 'ipad-pro-11', group: 'tablet', labelKey: 'device-ipad-pro-11', width: 834, height: 1194, frameClass: 'rounded-[28px]', screenClass: 'rounded-[16px] [clip-path:inset(0_round_16px)]' },
  { id: 'ipad-pro-13', group: 'tablet', labelKey: 'device-ipad-pro-13', width: 1032, height: 1376, frameClass: 'rounded-[28px]', screenClass: 'rounded-[16px] [clip-path:inset(0_round_16px)]' },
  { id: 'android-tablet', group: 'tablet', labelKey: 'device-android-tablet', width: 800, height: 1280, frameClass: 'rounded-[22px]', screenClass: 'rounded-[10px] [clip-path:inset(0_round_10px)]' },
] as const satisfies readonly PreviewDevice[]

export type PreviewDeviceId = (typeof PREVIEW_DEVICES)[number]['id']

export interface PreviewSelection {
  device: PreviewDeviceId
  orientation: PreviewOrientation
}

export const DEFAULT_PREVIEW_SELECTION: PreviewSelection = { device: 'iphone', orientation: 'portrait' }

const STORAGE_PREFIX = 'capgo-bundle-preview-device:'

export function getPreviewDevice(id: PreviewDeviceId): PreviewDevice {
  return PREVIEW_DEVICES.find(device => device.id === id) ?? PREVIEW_DEVICES[0]
}

export function getPreviewDevicesByGroup(group: PreviewDeviceGroup) {
  return PREVIEW_DEVICES.filter(device => device.group === group)
}

/** Screen size for a device, swapped when rotated to landscape. */
export function getOrientedSize(device: Pick<PreviewDevice, 'width' | 'height'>, orientation: PreviewOrientation) {
  return orientation === 'landscape'
    ? { width: device.height, height: device.width }
    : { width: device.width, height: device.height }
}

export function toggleOrientation(orientation: PreviewOrientation): PreviewOrientation {
  return orientation === 'portrait' ? 'landscape' : 'portrait'
}

export function previewSelectionStorageKey(appId: string) {
  return `${STORAGE_PREFIX}${appId}`
}

function getStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  }
  catch {
    return null
  }
}

/** Read the saved selection for an app, falling back to the default on any problem. */
export function loadPreviewSelection(appId: string): PreviewSelection {
  const storage = getStorage()
  if (!storage || !appId)
    return { ...DEFAULT_PREVIEW_SELECTION }

  try {
    const parsed = JSON.parse(storage.getItem(previewSelectionStorageKey(appId)) ?? 'null') as Partial<PreviewSelection> | null
    const device = PREVIEW_DEVICES.find(candidate => candidate.id === parsed?.device)
    if (!device)
      return { ...DEFAULT_PREVIEW_SELECTION }
    return {
      device: device.id,
      orientation: parsed?.orientation === 'landscape' ? 'landscape' : 'portrait',
    }
  }
  catch {
    return { ...DEFAULT_PREVIEW_SELECTION }
  }
}

export function savePreviewSelection(appId: string, selection: PreviewSelection) {
  const storage = getStorage()
  if (!storage || !appId)
    return

  try {
    storage.setItem(previewSelectionStorageKey(appId), JSON.stringify(selection))
  }
  catch {
    // Storage can be full or blocked; the preview still works without persistence.
  }
}
