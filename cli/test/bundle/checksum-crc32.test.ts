import { describe, expect, it } from 'bun:test'
import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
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

  it('produces bit-identical results between getChecksum and crc32Fallback for ASCII and UTF-8 strings', async () => {
    const samples = [
      '',
      'a',
      'hello world',
      'The quick brown fox jumps over the lazy dog',
      'café naïve résumé — über',
      'こんにちは世界 🚀🔥✨',
      'emoji surrogate pairs: 👨‍👩‍👧‍👦 🇺🇸 𝕳𝖊𝖑𝖑𝖔',
      'capgo-benchmark-payload'.repeat(500),
    ]

    for (const text of samples) {
      const fromString = await getChecksum(text, 'crc32')
      const fromBuffer = await getChecksum(Buffer.from(text, 'utf8'), 'crc32')
      const fallback = crc32Fallback(Buffer.from(text, 'utf8'))

      expect(fromString).toMatch(HEX_CRC32_RE)
      expect(fromString).toBe(fromBuffer)
      expect(fromString).toBe(fallback)
    }
  })

  it('produces bit-identical results across single bytes, unaligned sizes, slices, and large random binary buffers', async () => {
    // Confirm the test runtime actually exercises native zlib.crc32 alongside crc32Fallback.
    expect(typeof zlib.crc32).toBe('function')

    const sizes = [0, 1, 2, 3, 4, 7, 8, 15, 16, 31, 32, 63, 64, 255, 256, 1023, 4097, 128 * 1024]
    for (const size of sizes) {
      const payload = randomBytes(size)
      const nativeResult = await getChecksum(payload, 'crc32')
      const fallbackResult = crc32Fallback(payload)

      expect(nativeResult).toMatch(HEX_CRC32_RE)
      expect(nativeResult).toBe(fallbackResult)
    }

    // Verify every single-byte value 0x00..0xff
    for (let byte = 0; byte < 256; byte++) {
      const buf = Buffer.from([byte])
      expect(await getChecksum(buf, 'crc32')).toBe(crc32Fallback(buf))
    }

    // Verify sliced Buffer with non-zero byteOffset
    const parent = randomBytes(4096)
    const slice = parent.subarray(137, 2500)
    expect(await getChecksum(slice, 'crc32')).toBe(crc32Fallback(slice))
  })

  it('preserves default sha256 checksum behavior for Buffer and string inputs', async () => {
    const payload = Buffer.from('capgo sha256 check 🚀', 'utf8')
    const expected = createHash('sha256').update(payload).digest('hex')

    expect(await getChecksum(payload)).toBe(expected)
    expect(await getChecksum(payload, 'sha256')).toBe(expected)
    expect(await getChecksum('capgo sha256 check 🚀', 'sha256')).toBe(expected)
  })
})
