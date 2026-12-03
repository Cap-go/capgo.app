import type { SemVer } from '@std/semver'
import { isDeprecatedPluginVersion } from '../utils'

/**
 * How the bundle checksum is signed with the RSA private key.
 * - v2: SHA-256 bytes read as base64 (updaters before 5.30.0, 6.30.0 and 7.30.0).
 * - v3: SHA-256 of the decrypted bundle, hex.
 * - v4: SHA-256 of the decrypted bundle followed by SHA-256 of the encrypted bytes, hex.
 *   The updater checks the encrypted bytes before any AES decryption (@capgo/capacitor-updater 9.0.0+).
 */
export type ChecksumSignatureFormat = 'v2' | 'v3' | 'v4'

/** First @capgo/capacitor-updater major that requires V4 signed checksums for encrypted bundles. */
export const CHECKSUM_V4_MIN_UPDATER_MAJOR = 9

const HEX_CHECKSUM_MIN_VERSION_V5 = '5.30.0'
const HEX_CHECKSUM_MIN_VERSION_V6 = '6.30.0'
const HEX_CHECKSUM_MIN_VERSION_V7 = '7.30.0'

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
  if (updaterPackageName === '@capgo/capacitor-updater' && updaterVersion.major >= CHECKSUM_V4_MIN_UPDATER_MAJOR)
    return 'v4'
  return isDeprecatedPluginVersion(updaterVersion, HEX_CHECKSUM_MIN_VERSION_V5, HEX_CHECKSUM_MIN_VERSION_V6, HEX_CHECKSUM_MIN_VERSION_V7)
    ? 'v2'
    : 'v3'
}
