import type { SemVer } from '@std/semver'
import { greaterOrEqual, parse } from '@std/semver'
import { isDeprecatedPluginVersion } from '../utils'

/**
 * How the bundle checksum is signed with the RSA private key.
 * - v2: SHA-256 bytes read as base64 (updaters before 5.30.0, 6.30.0 and 7.30.0).
 * - v3: SHA-256 of the decrypted bundle, hex.
 * - v4: SHA-256 of the decrypted bundle followed by SHA-256 of the encrypted bytes, hex.
 *   The updater checks the encrypted bytes before any AES decryption
 *   (@capgo/capacitor-updater 9.0.0+, and 5.55.0+, 6.55.0+, 7.55.0+, 8.55.0+ on the LTS lines).
 */
export type ChecksumSignatureFormat = 'v2' | 'v3' | 'v4'

/** First @capgo/capacitor-updater major where every release verifies V4 signed checksums. */
export const CHECKSUM_V4_MIN_UPDATER_MAJOR = 9

/** Oldest @capgo/capacitor-updater major whose LTS line received the V4 backport. */
const CHECKSUM_V4_MIN_LTS_MAJOR = 5

/**
 * First minor.patch that verifies V4 on the LTS lines (5 to 8).
 * The LTS backports reuse the main line's minor.patch, so the V4 backport ships as 5.55.0, 6.55.0, 7.55.0 and 8.55.0.
 */
const CHECKSUM_V4_MIN_LTS_MINOR_PATCH = '55.0'

const HEX_CHECKSUM_MIN_VERSION_V5 = '5.30.0'
const HEX_CHECKSUM_MIN_VERSION_V6 = '6.30.0'
const HEX_CHECKSUM_MIN_VERSION_V7 = '7.30.0'

/** Whether this @capgo/capacitor-updater version verifies V4 signed checksums. */
function updaterSupportsChecksumV4(updaterVersion: SemVer): boolean {
  if (updaterVersion.major >= CHECKSUM_V4_MIN_UPDATER_MAJOR)
    return true
  if (updaterVersion.major < CHECKSUM_V4_MIN_LTS_MAJOR)
    return false
  return greaterOrEqual(updaterVersion, parse(`${updaterVersion.major}.${CHECKSUM_V4_MIN_LTS_MINOR_PATCH}`))
}

/**
 * Pick the checksum signature the installed updater verifies.
 * V4 applies only to @capgo/capacitor-updater; other updater packages keep V3/V2.
 */
export function resolveChecksumSignatureFormat(
  updaterVersion: SemVer | undefined,
  updaterPackageName: string = '@capgo/capacitor-updater',
): ChecksumSignatureFormat {
  if (!updaterVersion)
    return 'v2'
  if (updaterPackageName === '@capgo/capacitor-updater' && updaterSupportsChecksumV4(updaterVersion))
    return 'v4'
  return isDeprecatedPluginVersion(updaterVersion, HEX_CHECKSUM_MIN_VERSION_V5, HEX_CHECKSUM_MIN_VERSION_V6, HEX_CHECKSUM_MIN_VERSION_V7)
    ? 'v2'
    : 'v3'
}
