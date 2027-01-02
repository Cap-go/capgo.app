import { describe, expect, it } from 'bun:test'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import * as zlib from 'node:zlib'
import { crc32Fallback, getChecksum } from '../../src/checksum'

const HEX_CRC32_RE = /^[0-9a-f]{8}$/

describe('CLI CRC32 checksum (native zlib.crc32 + JS fallback)', () => {
  it('matches known IEEE 802.3 CRC32 vectors and zero-pads to 8 lowercase hex chars', async () => {
    const vectors: Array<[Buffer | string, string]> = [
      [Buffer.alloc(0), '00000000'],
      ['', '00000000'],
      ['123456789', 'cbf43926'],
      [Buffer.from('123456789', 'utf8'), 'cbf43926'],
      ['hello', '3610a686'],
      // Produces a CRC32 < 0x01000000 to verify leading-zero padding.
      ['62', '0012d20a'],
      [Buffer.from('62', 'utf8'), '0012d20a'],
    ]

    for (const [input, expected] of vectors) {
      const buf = Buffer.isBuffer(input) ? input : Buffer.from(input)
      const actual = await getChecksum(input, 'crc32')
      const fallback = crc32Fallback(buf)

      expect(actual).toBe(expected)
      expect(fallback).toBe(expected)
      expect(actual).toMatch(HEX_CRC32_RE)
    }
  })

  it('preserves default sha256 checksum behavior for Buffer and string inputs', async () => {
    const payload = Buffer.from('capgo sha256 check 🚀', 'utf8')
    const expected = createHash('sha256').update(payload).digest('hex')

    expect(await getChecksum(payload)).toBe(expected)
    expect(await getChecksum(payload, 'sha256')).toBe(expected)
    expect(await getChecksum('capgo sha256 check 🚀', 'sha256')).toBe(expected)
  })
})
