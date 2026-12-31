import { Buffer } from 'node:buffer'
import { resolve } from 'node:path'
import * as esbuild from 'esbuild'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bytesToBase64, strictBase64ToBytes } from '../backend/functions/_backend/utils/base64.ts'
import { COMPATIBILITY_DATE } from '../cloudflare_workers/shared/cloudflare-config.ts'

function referenceBytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCodePoint(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}

function referenceStrictBase64ToBytes(value: string): Uint8Array {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0))
}

function allByteValues(): Uint8Array {
  const bytes = new Uint8Array(256)
  for (let i = 0; i < 256; i++)
    bytes[i] = i
  return bytes
}

function patternBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++)
    bytes[i] = (i * 37 + 13) & 0xFF
  return bytes
}

const INVALID_BASE64_INPUTS = [
  'not!valid@base64===',
  'abcde',
  'a',
  'AA=A',
  'A===',
  '====',
  'AA==AA==',
  'héllo',
  '😊',
]

describe('backend image base64 fast path', () => {
  it('matches reference btoa across 0-byte, small, odd-length, full 0x00-0xFF, and multi-chunk payloads', () => {
    const cases: Uint8Array[] = [
      new Uint8Array(0),
      Uint8Array.from([0]),
      Uint8Array.from([0xFF]),
      Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
      patternBytes(1),
      patternBytes(2),
      patternBytes(3),
      patternBytes(4),
      patternBytes(5),
      patternBytes(7),
      patternBytes(15),
      patternBytes(31),
      patternBytes(63),
      patternBytes(65),
      allByteValues(),
      patternBytes(0x8000 - 1),
      patternBytes(0x8000),
      patternBytes(0x8000 + 1),
      patternBytes(100_000),
    ]

    for (const bytes of cases) {
      const expected = referenceBytesToBase64(bytes)
      expect(bytesToBase64(bytes)).toBe(expected)
      const copyBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      expect(bytesToBase64(copyBuffer)).toBe(expected)
    }
  })

  it('encodes non-zero byteOffset subarray views without leaking surrounding backing bytes', () => {
    const backing = new Uint8Array(300)
    backing.fill(0xAA)
    backing.set(allByteValues(), 17)

    const sliceFull = backing.subarray(17, 17 + 256)
    const sliceOdd = backing.subarray(20, 20 + 13)
    const sliceEmpty = backing.subarray(42, 42)

    expect(sliceFull.byteOffset).toBe(17)
    expect(bytesToBase64(sliceFull)).toBe(referenceBytesToBase64(allByteValues()))
    expect(bytesToBase64(sliceOdd)).toBe(referenceBytesToBase64(allByteValues().subarray(3, 16)))
    expect(bytesToBase64(sliceEmpty)).toBe('')
  })

  it('decodes base64 with byte-for-byte parity to atob + charCodeAt and returns a plain Uint8Array', () => {
    const samples = [
      new Uint8Array(0),
      patternBytes(1),
      patternBytes(2),
      patternBytes(3),
      patternBytes(19),
      allByteValues(),
      patternBytes(70_000),
    ]

    for (const sample of samples) {
      const encoded = referenceBytesToBase64(sample)
      const decoded = strictBase64ToBytes(encoded)
      expect(decoded).toBeInstanceOf(Uint8Array)
      expect(decoded.constructor).toBe(Uint8Array)
      expect(Buffer.isBuffer(decoded)).toBe(false)
      expect(decoded).toEqual(referenceStrictBase64ToBytes(encoded))
    }

    // WHATWG atob ignores ASCII whitespace (\t, \n, \f, \r, space)
    const wrapped = `  ${referenceBytesToBase64(allByteValues()).slice(0, 40)}\r\n\t ${referenceBytesToBase64(allByteValues()).slice(40)} \f`
    expect(strictBase64ToBytes(wrapped)).toEqual(referenceStrictBase64ToBytes(wrapped))
  })

  it('rejects every invalid base64 input identically to atob', () => {
    for (const invalid of INVALID_BASE64_INPUTS) {
      expect(() => referenceStrictBase64ToBytes(invalid)).toThrow()
      expect(() => strictBase64ToBytes(invalid)).toThrow()
    }
  })

  describe('real workerd (Miniflare) parity', () => {
    let mf: Miniflare

    beforeAll(async () => {
      const base64Path = resolve(import.meta.dirname, '../backend/functions/_backend/utils/base64.ts')
      const bundled = await esbuild.build({
        stdin: {
          contents: `
            import { Buffer } from 'node:buffer'
            import { bytesToBase64, strictBase64ToBytes } from ${JSON.stringify(base64Path)}

            function refEncode(bytes) {
              let binary = ''
              for (let i = 0; i < bytes.length; i += 0x8000)
                binary += String.fromCodePoint(...bytes.subarray(i, i + 0x8000))
              return btoa(binary)
            }

            function refDecode(value) {
              return Uint8Array.from(atob(value), c => c.charCodeAt(0))
            }

            export default {
              async fetch() {
                const backing = new Uint8Array(300)
                backing.fill(0x55)
                for (let i = 0; i < 256; i++) backing[19 + i] = i
                const view = backing.subarray(19, 19 + 256)
                const oddView = backing.subarray(22, 22 + 13)
                const emptyView = backing.subarray(50, 50)
                const large = new Uint8Array(100_000)
                for (let i = 0; i < large.length; i++) large[i] = (i * 31) & 0xFF

                const cases = [
                  bytesToBase64(new Uint8Array(0)) === '',
                  bytesToBase64(new ArrayBuffer(0)) === '',
                  bytesToBase64(emptyView) === '',
                  bytesToBase64(view) === refEncode(view),
                  bytesToBase64(oddView) === refEncode(oddView),
                  bytesToBase64(large) === refEncode(large),
                  bytesToBase64(large.buffer) === refEncode(large),
                ]

                const encodedAll = bytesToBase64(view)
                const decodedAll = strictBase64ToBytes(encodedAll)
                const expectedAll = refDecode(encodedAll)
                const decodeMatches = decodedAll.length === expectedAll.length
                  && decodedAll.every((byte, idx) => byte === expectedAll[idx])
                const isPlainUint8Array = decodedAll instanceof Uint8Array
                  && decodedAll.constructor === Uint8Array
                  && !Buffer.isBuffer(decodedAll)

                const invalidInputs = ${JSON.stringify(INVALID_BASE64_INPUTS)}
                const rejectedAllInvalid = invalidInputs.every((bad) => {
                  try {
                    strictBase64ToBytes(bad)
                    return false
                  }
                  catch {
                    return true
                  }
                })

                return Response.json({
                  allEncodeMatches: cases.every(Boolean),
                  decodeMatches,
                  isPlainUint8Array,
                  rejectedAllInvalid,
                })
              },
            }
          `,
          resolveDir: resolve(import.meta.dirname, '..'),
          loader: 'ts',
        },
        bundle: true,
        format: 'esm',
        platform: 'neutral',
        external: ['node:buffer'],
        write: false,
      })

      const workerCode = bundled.outputFiles[0]?.text ?? ''
      mf = new Miniflare({
        workers: [{
          config: {
            name: 'base64-fast-path',
            compatibilityDate: COMPATIBILITY_DATE,
            compatibilityFlags: ['nodejs_compat'],
            manifest: {
              mainModule: 'worker.mjs',
              modules: {
                'worker.mjs': { type: 'esm', contents: workerCode },
              },
            },
          },
        }],
      })
      await mf.ready
    })

    afterAll(async () => {
      await mf?.dispose()
    })

    it('runs bytesToBase64 and strictBase64ToBytes identically inside workerd with nodejs_compat', async () => {
      const response = await mf.dispatchFetch('http://localhost/')
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({
        allEncodeMatches: true,
        decodeMatches: true,
        isPlainUint8Array: true,
        rejectedAllInvalid: true,
      })
    })
  })
})
