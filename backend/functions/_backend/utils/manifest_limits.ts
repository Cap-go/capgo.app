// Keep request-time and persistence-time validation aligned for delta manifests.
export const MAX_MANIFEST_ENTRIES = 10_000
export const MAX_FILE_NAME_LENGTH = 2048
export const MAX_S3_PATH_LENGTH = 2048
export const MAX_FILE_HASH_LENGTH = 512

// ML-DSA-65 signatures are 3309 bytes, exactly 4412 base64 characters.
const signatureLength = 4412
const legacyLimit = 2048

export function validManifestChecksum(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 'mldsa65::'.length + legacyLimit + signatureLength)
    return false
  let legacy = value
  if (value.startsWith('mldsa65:')) {
    const parts = value.split(':')
    if (parts.length !== 3 || !/^[A-Za-z0-9+/]{4412}$/.test(parts[2]))
      return false
    legacy = parts[1]
  }
  return legacy.length <= legacyLimit && /^(?:[a-f0-9]{64}|[A-Za-z0-9+/]{128,}={0,2})$/.test(legacy)
}
