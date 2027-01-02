import type { OptionsUpload } from '../../src/bundle/upload_interface'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { describe, expect, it } from 'bun:test'
import { prepareManifestUploadEntries } from '../../src/bundle/partial'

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
})
