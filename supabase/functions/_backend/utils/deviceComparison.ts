export type {
  DeviceComparable,
  DeviceExistingRowLike,
  DeviceInfoWriteCachePayload,
} from '../plugin_runtime/utils/deviceComparison.ts'
export {
  buildNormalizedDeviceForWrite,
  canSkipDeviceInfoWrite,
  COUNTRY_CODE_ONLY_REFRESH_TTL_SECONDS,
  DEVICE_INFO_REFRESH_TTL_SECONDS,
  hasComparableDeviceChanged,
  normalizeDeviceCountryCode,
  nullableString,
  toComparableDevice,
  toComparableExisting,
} from '../plugin_runtime/utils/deviceComparison.ts'
