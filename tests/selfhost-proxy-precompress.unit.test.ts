import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import {
  isCompressibleAsset,
  MIN_COMPRESS_BYTES,
  precompressAssetsDir,
} from '../selfhost/capgo-proxy/precompress-assets.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'capgo-proxy-precompress-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('selfhost/capgo-proxy precompressed assets', () => {
  it('classifies compressible and already-compressed extensions accurately', () => {
    for (const file of ['app.js', 'chunk.mjs', 'main.CSS', 'icon.svg', 'data.json', 'mod.wasm', 'page.html', 'robots.txt', 'feed.xml', 'site.webmanifest'])
      expect(isCompressibleAsset(file), file).toBe(true)

    for (const file of ['logo.png', 'hero.jpg', 'photo.webp', 'banner.avif', 'font.woff2', 'app.js.gz', 'app.js.zst', 'archive.zip'])
      expect(isCompressibleAsset(file), file).toBe(false)
  })

  it('precompresses compressible assets >= 1 KB into byte-identical .gz and .zst sidecars', () => {
    const dir = makeTempDir()
    const nested = path.join(dir, 'nested')
    mkdirSync(nested)

    const jsPayload = Buffer.from('export function bundle(x) { return x * 2; }\n'.repeat(80))
    const cssPayload = Buffer.from('.capgo-card { display: flex; gap: 1rem; }\n'.repeat(80))
    const svgPayload = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${'<rect width="10" height="10"/>'.repeat(60)}</svg>`)
    const tinyJs = Buffer.from('export const ok = 1;\n')
    const pngPayload = Buffer.alloc(4096, 0x89)
    const woff2Payload = Buffer.alloc(4096, 0x77)

    writeFileSync(path.join(dir, 'app-abc123.js'), jsPayload)
    writeFileSync(path.join(dir, 'style-def456.css'), cssPayload)
    writeFileSync(path.join(nested, 'icon-789.svg'), svgPayload)
    writeFileSync(path.join(dir, 'tiny-000.js'), tinyJs)
    writeFileSync(path.join(dir, 'logo-111.png'), pngPayload)
    writeFileSync(path.join(dir, 'font-222.woff2'), woff2Payload)
    symlinkSync(path.join(dir, 'app-abc123.js'), path.join(dir, 'link.js'))

    expect(tinyJs.byteLength).toBeLessThan(MIN_COMPRESS_BYTES)

    const summary = precompressAssetsDir(dir)
    expect(summary.scanned).toBe(6)
    expect(summary.eligible).toBe(3)
    expect(summary.gzWritten).toBe(3)
    expect(summary.zstWritten).toBe(3)
    expect(summary.gzBytes).toBeLessThan(summary.rawBytes)
    expect(summary.zstBytes).toBeLessThan(summary.rawBytes)

    for (const [rel, expected] of [
      ['app-abc123.js', jsPayload],
      ['style-def456.css', cssPayload],
      ['nested/icon-789.svg', svgPayload],
    ] as const) {
      const gzBuf = readFileSync(path.join(dir, `${rel}.gz`))
      const zstBuf = readFileSync(path.join(dir, `${rel}.zst`))
      expect(gzBuf.byteLength).toBeLessThan(expected.byteLength)
      expect(zstBuf.byteLength).toBeLessThan(expected.byteLength)
      expect(zlib.gunzipSync(gzBuf).equals(expected)).toBe(true)
      expect(zlib.zstdDecompressSync(zstBuf).equals(expected)).toBe(true)
    }

    for (const skipped of ['tiny-000.js', 'logo-111.png', 'font-222.woff2', 'link.js']) {
      expect(existsSync(path.join(dir, `${skipped}.gz`)), `${skipped}.gz`).toBe(false)
      expect(existsSync(path.join(dir, `${skipped}.zst`)), `${skipped}.zst`).toBe(false)
    }

    // Re-running is idempotent and does not compress existing .gz/.zst sidecars.
    const rerun = precompressAssetsDir(dir)
    expect(rerun.eligible).toBe(3)
    expect(existsSync(path.join(dir, 'app-abc123.js.gz.gz'))).toBe(false)
    expect(existsSync(path.join(dir, 'app-abc123.js.zst.zst'))).toBe(false)
  })

  it('omits sidecars when compressed output is not strictly smaller and removes stale sidecars', () => {
    const dir = makeTempDir()
    const randomJs = path.join(dir, 'incompressible.js')
    writeFileSync(randomJs, randomBytes(2048))
    writeFileSync(`${randomJs}.gz`, 'stale')
    writeFileSync(`${randomJs}.zst`, 'stale')

    const summary = precompressAssetsDir(dir)
    expect(summary.eligible).toBe(1)
    expect(summary.gzWritten).toBe(0)
    expect(summary.zstWritten).toBe(0)
    expect(existsSync(`${randomJs}.gz`)).toBe(false)
    expect(existsSync(`${randomJs}.zst`)).toBe(false)
  })

  it('throws when the target assets directory does not exist', () => {
    const missingDir = path.join(os.tmpdir(), 'capgo-proxy-missing-assets-dir-does-not-exist')
    expect(() => precompressAssetsDir(missingDir)).toThrow(/does not exist/)
  })

  it('enables precompressed zstd gzip on /assets/* in Caddyfile while keeping encode intact', () => {
    const caddyfile = readFileSync(new URL('../selfhost/capgo-proxy/Caddyfile', import.meta.url), 'utf8')
    expect(caddyfile).toContain('encode zstd gzip')
    expect(caddyfile).toMatch(/handle \/assets\/\* \{[\s\S]*?header Cache-Control "public, max-age=31536000, immutable"[\s\S]*?file_server \{\s*precompressed zstd gzip\s*\}/)
  })
})
