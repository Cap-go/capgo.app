import type { OptionsUpload } from '../../src/bundle/upload_interface'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { describe, expect, it } from 'bun:test'
import {
  compileNoBrotliMatcher,
  DELTA_BROTLI_QUALITY,
  parseNoBrotliPatterns,
  PRECOMPRESSED_BROTLI_EXTENSIONS,
  prepareManifestUploadEntries,
  shouldExcludeFromBrotli,
  shouldUseBrotli,
} from '../../src/bundle/partial'

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

async function writeFixture(root: string, relPath: string, content: Buffer): Promise<string> {
  const absPath = join(root, relPath)
  await mkdir(dirname(absPath), { recursive: true })
  await writeFile(absPath, content)
  return absPath
}

describe('delta upload Brotli selection and compression', () => {
  it('uses Brotli quality 6 for delta uploads', () => {
    expect(DELTA_BROTLI_QUALITY).toBe(6)
  })

  it('compresses >= 8 KB text, JS, JSON, CSS, SVG, and WASM files with valid Brotli that round-trips identically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'capgo-brotli-compressible-'))
    try {
      const files: Array<{ name: string, bytes: Buffer }> = [
        { name: 'assets/readme.txt', bytes: Buffer.from('capgo delta text payload line\n'.repeat(600)) },
        { name: 'assets/app.js', bytes: Buffer.from('export function render(x){return x+1;}\n'.repeat(500)) },
        { name: 'assets/data.json', bytes: Buffer.from(JSON.stringify({ items: Array.from({ length: 400 }, (_, i) => ({ id: i, name: `item-${i}` })) })) },
        { name: 'assets/main.css', bytes: Buffer.from('.card{display:flex;padding:12px;margin:4px;}\n'.repeat(400)) },
        { name: 'assets/icon.svg', bytes: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${'<rect width="10" height="10"/>'.repeat(500)}</svg>`) },
        { name: 'assets/font.ttf', bytes: Buffer.from('TTF-FONT-PAYLOAD-'.repeat(700)) },
        { name: 'assets/font.otf', bytes: Buffer.from('OTF-FONT-PAYLOAD-'.repeat(700)) },
        { name: 'assets/raw.bmp', bytes: Buffer.from('BMP-PIXEL-DATA-'.repeat(700)) },
        { name: 'assets/audio.wav', bytes: Buffer.from('RIFF-WAVE-PCM-'.repeat(700)) },
        { name: 'assets/splash.png', bytes: Buffer.from('PNG-FLAT-UI-DATA-'.repeat(700)) },
        { name: 'assets/hero.webp', bytes: Buffer.from('WEBP-FLAT-UI-DATA-'.repeat(700)) },
        // WASM magic header + compressible repeated bytecode sections (>= 8 KB)
        { name: 'assets/engine.wasm', bytes: Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]), Buffer.from('\x01\x02\x03\x04\x05\x06\x07\x08'.repeat(2_000))]) },
      ]

      const manifest = []
      for (const file of files) {
        expect(file.bytes.byteLength).toBeGreaterThanOrEqual(8192)
        await writeFixture(dir, file.name, file.bytes)
        manifest.push({ file: file.name, hash: sha256(file.bytes) })
      }

      const payloads = new Map<number, Buffer>()
      const entries = await prepareManifestUploadEntries(
        manifest,
        dir,
        undefined,
        {} as OptionsUpload,
        (entry, bytes) => {
          payloads.set(entry.id, Buffer.from(bytes))
        },
      )

      expect(entries).toHaveLength(files.length)
      for (let i = 0; i < files.length; i++) {
        const file = files[i]!
        const entry = entries[i]!
        const uploadedBytes = payloads.get(i)!
        expect(entry.compression).toBe('brotli')
        expect(entry.file_name).toBe(`${file.name}.br`)
        expect(uploadedBytes.byteLength).toBe(entry.uploaded_bytes_size)
        expect(uploadedBytes.byteLength).toBeLessThan(file.bytes.byteLength - 10)
        expect(sha256(uploadedBytes)).toBe(entry.uploaded_bytes_sha256)
        expect(brotliDecompressSync(uploadedBytes).equals(file.bytes)).toBe(true)
      }
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('skips already-compressed binary extensions (case-insensitive) without invoking compression', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'capgo-brotli-skip-bin-'))
    try {
      // Deliberately highly compressible bytes so invoking Brotli would definitely compress them.
      const highlyCompressible = Buffer.from('A'.repeat(20_000))
      const expectedSkippedExtensions = [
        '.jpg',
        '.jpeg',
        '.avif',
        '.gif',
        '.woff2',
        '.mp4',
        '.m4v',
        '.webm',
        '.mov',
        '.mp3',
        '.aac',
        '.ogg',
        '.m4a',
        '.flac',
        '.zip',
        '.gz',
        '.tgz',
        '.br',
        '.bz2',
        '.xz',
        '.7z',
        '.rar',
      ]

      expect([...PRECOMPRESSED_BROTLI_EXTENSIONS].sort()).toEqual([...expectedSkippedExtensions].sort())

      // Verify both lowercase and uppercase extensions never invoke the compressor.
      const filenames = [
        ...expectedSkippedExtensions.map((ext, idx) => `media/file-${idx}${ext}`),
        'media/HERO.AVIF',
        'media/PHOTO.JPG',
        'fonts/Inter.WOFF2',
        'video/Intro.MP4',
        'archive/Bundle.ZIP',
        'precompressed/App.JS.BR',
      ]

      let compressCalls = 0
      const spyCompress = async (_buf: Buffer, _size: number): Promise<Buffer> => {
        compressCalls++
        return Buffer.from('should-never-run')
      }

      const manifest = []
      for (const relPath of filenames) {
        const absPath = await writeFixture(dir, relPath, highlyCompressible)
        const result = await shouldUseBrotli(absPath, relPath, {} as OptionsUpload, null, spyCompress)
        expect(result.useBrotli).toBe(false)
        expect(result.buffer.equals(highlyCompressible)).toBe(true)
        manifest.push({ file: relPath, hash: sha256(highlyCompressible) })
      }
      expect(compressCalls).toBe(0)

      // Also verify end-to-end through prepareManifestUploadEntries.
      const entries = await prepareManifestUploadEntries(manifest, dir, undefined, {} as OptionsUpload)
      for (let i = 0; i < filenames.length; i++) {
        expect(entries[i]!.compression).toBe('none')
        expect(entries[i]!.file_name).toBe(filenames[i])
        expect(entries[i]!.uploaded_bytes_size).toBe(highlyCompressible.byteLength)
      }
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('skips empty files and files smaller than BROTLI_MIN_SIZE (8192 bytes) without invoking compression', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'capgo-brotli-sizes-'))
    try {
      const emptyBytes = Buffer.alloc(0)
      const belowMinBytes = Buffer.from('a'.repeat(8191))
      const atMinBytes = Buffer.from('a'.repeat(8192))

      const emptyPath = await writeFixture(dir, 'empty.js', emptyBytes)
      const belowPath = await writeFixture(dir, 'below.js', belowMinBytes)
      const atMinPath = await writeFixture(dir, 'exact.js', atMinBytes)

      let compressCalls = 0
      const spyCompress = async (_buf: Buffer, _size: number): Promise<Buffer> => {
        compressCalls++
        return Buffer.from('compressed')
      }

      const emptyRes = await shouldUseBrotli(emptyPath, 'empty.js', {} as OptionsUpload, null, spyCompress)
      expect(emptyRes.useBrotli).toBe(false)
      expect(emptyRes.buffer.byteLength).toBe(0)

      const belowRes = await shouldUseBrotli(belowPath, 'below.js', {} as OptionsUpload, null, spyCompress)
      expect(belowRes.useBrotli).toBe(false)
      expect(belowRes.buffer.equals(belowMinBytes)).toBe(true)
      expect(compressCalls).toBe(0)

      // Exact 8192 bytes SHOULD invoke compression and succeed.
      const atMinRes = await shouldUseBrotli(atMinPath, 'exact.js', {} as OptionsUpload)
      expect(atMinRes.useBrotli).toBe(true)
      expect(brotliDecompressSync(atMinRes.buffer).equals(atMinBytes)).toBe(true)
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('handles noBrotliPatterns consistently across raw string, pre-parsed string[], and pre-compiled matcher', async () => {
    const rawPatterns = ' *.map , vendor/** , , assets/skip-*.js '
    const parsed = parseNoBrotliPatterns(rawPatterns)
    expect(parsed).toEqual(['*.map', 'vendor/**', 'assets/skip-*.js'])

    const compiled = compileNoBrotliMatcher(rawPatterns)
    expect(compiled).not.toBeNull()

    const cases: Array<[string, boolean]> = [
      ['app.js.map', true],
      ['vendor/lib/chunk.js', true],
      ['assets/skip-analytics.js', true],
      ['assets/main.js', false],
      ['index.html', false],
    ]

    for (const [filePath, expected] of cases) {
      expect(shouldExcludeFromBrotli(filePath, rawPatterns)).toBe(expected)
      expect(shouldExcludeFromBrotli(filePath, parsed)).toBe(expected)
      expect(shouldExcludeFromBrotli(filePath, compiled!)).toBe(expected)
    }

    expect(parseNoBrotliPatterns('')).toEqual([])
    expect(parseNoBrotliPatterns(' ,  , ')).toEqual([])
    expect(compileNoBrotliMatcher(' , ')).toBeNull()
    expect(shouldExcludeFromBrotli('app.js', undefined)).toBe(false)
    expect(shouldExcludeFromBrotli('app.js', [])).toBe(false)

    // Verify end-to-end with prepareManifestUploadEntries and spy compressor.
    const dir = await mkdtemp(join(tmpdir(), 'capgo-brotli-patterns-'))
    try {
      const payload = Buffer.from('compressible content '.repeat(1_000))
      const excludedPath = await writeFixture(dir, 'vendor/lib.js', payload)
      await writeFixture(dir, 'assets/app.js', payload)

      let compressCalls = 0
      const spyCompress = async (_buf: Buffer, _size: number): Promise<Buffer> => {
        compressCalls++
        return Buffer.from('compressed')
      }
      const excludedRes = await shouldUseBrotli(excludedPath, 'vendor/lib.js', { noBrotliPatterns: rawPatterns } as OptionsUpload, compiled, spyCompress)
      expect(excludedRes.useBrotli).toBe(false)
      expect(excludedRes.buffer.equals(payload)).toBe(true)
      expect(compressCalls).toBe(0)

      const manifest = [
        { file: 'vendor/lib.js', hash: sha256(payload) },
        { file: 'assets/app.js', hash: sha256(payload) },
      ]
      const entries = await prepareManifestUploadEntries(
        manifest,
        dir,
        undefined,
        { noBrotliPatterns: rawPatterns } as OptionsUpload,
      )
      expect(entries[0]).toMatchObject({ file_name: 'vendor/lib.js', compression: 'none', uploaded_bytes_size: payload.byteLength })
      expect(entries[1]).toMatchObject({ file_name: 'assets/app.js.br', compression: 'brotli' })
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
