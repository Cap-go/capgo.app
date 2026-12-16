import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import * as zlib from 'node:zlib'

let crc32Table: Uint32Array | undefined

function getCrc32Table(): Uint32Array {
  if (!crc32Table) {
    const table = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let j = 0; j < 8; j++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
      }
      table[i] = c
    }
    crc32Table = table
  }
  return crc32Table
}

/**
 * Pure-JS CRC32 fallback for Node < 20.15.0 and 22.0–22.1 where `zlib.crc32` is unavailable.
 * Exported for parity testing against the native `zlib.crc32` path.
 */
export function crc32Fallback(buffer: Buffer): string {
  const table = getCrc32Table()
  let crc = 0xFFFFFFFF

  for (let i = 0; i < buffer.length; i++) {
    crc = table[(crc ^ buffer[i]) & 0xFF] ^ (crc >>> 8)
  }

  return ((crc ^ 0xFFFFFFFF) >>> 0).toString(16).padStart(8, '0')
}

// Node >= 20.15.0 / >= 22.2.0 and Bun expose hardware-accelerated `zlib.crc32`.
// Namespace import avoids an ESM link-time SyntaxError on Node 20.0–20.14 and 22.0–22.1.
const nativeCrc32: ((data: Buffer) => number) | undefined = typeof zlib.crc32 === 'function'
  ? zlib.crc32
  : undefined

/**
 * Calculate CRC32 checksum as an 8-character lowercase hex string.
 */
function crc32(buffer: Buffer): string {
  if (nativeCrc32) {
    return (nativeCrc32(buffer) >>> 0).toString(16).padStart(8, '0')
  }
  return crc32Fallback(buffer)
}

/**
 * Calculate checksum using the specified algorithm
 * @param data - Buffer or file path to calculate checksum for
 * @param algorithm - Hash algorithm to use ('sha256' or 'crc32')
 * @returns Hexadecimal checksum string
 */
export async function getChecksum(
  data: Buffer | string,
  algorithm: 'sha256' | 'crc32' = 'sha256',
): Promise<string> {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data)

  if (algorithm === 'crc32') {
    return crc32(buffer)
  }

  // Use Node.js crypto for SHA256
  const hash = createHash(algorithm)
  hash.update(buffer)
  return hash.digest('hex')
}
